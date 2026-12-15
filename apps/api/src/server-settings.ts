import { chmodSync, existsSync, mkdirSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { randomBytes } from "node:crypto";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { Client as LdapClient } from "ldapts";
import { z } from "zod";
import { readLayers, resolveBase } from "./config.js";
import { type Ctx, HttpError, requireUser } from "./http.js";
import { safeEqual } from "./passwords.js";
import { S3Storage } from "./s3.js";

/*
 * The settings console: the important server settings (the ones that are normally environment
 * variables) in one readable screen, for the first run and later for admins.
 *
 * Where values live, strongest first: real environment variables (shown as locked), what an admin
 * saves here (`console.env` in the data folder, the one place the server may write), then the
 * settings file (`kofra.env`, read-only to the server). Changes need a restart. Secrets are never
 * sent back to the browser: the screen only learns whether one is set.
 */

type Kind = "text" | "number" | "bool" | "select" | "secret" | "url";
export interface Field {
  key: string;
  label: string;
  help: string;
  kind: Kind;
  group: string;
  placeholder?: string;
  options?: string[];
  /** Shown but can't be changed here (it decides where the other settings are kept). */
  readOnly?: boolean;
  default?: string;
}

export const GROUPS: Array<{ id: string; title: string; blurb: string }> = [
  { id: "server", title: "Server", blurb: "The address people use and how the server runs." },
  { id: "database", title: "Database", blurb: "Built-in database, or your own PostgreSQL for larger teams." },
  { id: "storage", title: "File storage", blurb: "Where release files are kept: this server's disk, or an S3-compatible bucket." },
  { id: "oidc", title: "Single sign-on (OpenID Connect)", blurb: "Let people sign in with Microsoft Entra ID, Google, Okta, Keycloak and similar." },
  { id: "ldap", title: "Directory sign-in (LDAP / Active Directory)", blurb: "Let people sign in with their company directory account." },
];

const F = (group: string, key: string, label: string, kind: Kind, help: string, extra: Partial<Field> = {}): Field => ({ key, label, kind, help, group, ...extra });

export const FIELDS: Field[] = [
  F("server", "KOFRA_PUBLIC_URL", "Public address", "url", "The address people type, such as https://apps.example.com (or https://example.com/store). Needed for sign-in links, password reset emails and secure cookies.", { placeholder: "https://apps.example.com" }),
  F("server", "KOFRA_BASE_PATH", "Serve under a path", "text", "Only if the store shares an address with another site, for example /store gives https://example.com/store. Leave empty to serve at the root or on its own subdomain.", { placeholder: "/store" }),
  F("server", "KOFRA_PORT", "Port", "number", "The port the server listens on.", { default: "8080" }),
  F("server", "KOFRA_HOST", "Listen on", "text", "0.0.0.0 accepts connections from the network. Use 127.0.0.1 behind a reverse proxy on the same machine.", { default: "0.0.0.0" }),
  F("server", "KOFRA_TRUST_PROXY", "Trusted proxies", "text", "Which reverse proxies may pass on the visitor's real address. The default trusts this machine and private networks. Use \"all\" only if a proxy on a public address sits in front of Kofra, or \"none\" if nothing does.", { placeholder: "loopback,linklocal,uniquelocal" }),
  F("server", "KOFRA_LOG_LEVEL", "Log level", "select", "How much the server writes to its log.", { options: ["debug", "info", "warn", "error"], default: "info" }),
  F("server", "KOFRA_SESSION_DAYS", "Stay signed in for (days)", "number", "How long people stay signed in.", { default: "14" }),
  F("server", "KOFRA_UPDATE_CHECK", "Check for new Kofra versions", "bool", "Looks on GitHub for newer releases and tells admins.", { default: "true" }),
  F("database", "KOFRA_DATA_DIR", "Data folder", "text", "The built-in database, uploads and keys. Set where Kofra is installed; shown here for reference.", { readOnly: true }),
  F("database", "DATABASE_URL", "PostgreSQL address", "secret", "Leave empty to use the built-in database. Otherwise postgres://user:password@host:5432/kofra. Use Test connection first: a wrong address means Kofra can't start.", { placeholder: "postgres://user:password@host:5432/kofra" }),
  F("storage", "KOFRA_FILES_DIR", "Uploads folder (disk storage)", "text", "Where release files go when no S3 bucket is set. Defaults to a folder inside the data folder.", { placeholder: "/mnt/bigdisk/kofra-files" }),
  F("storage", "KOFRA_S3_BUCKET", "S3 bucket", "text", "Set the bucket, region and both keys to keep release files in S3, MinIO, Cloudflare R2, Backblaze B2 or similar.", { placeholder: "my-kofra-files" }),
  F("storage", "KOFRA_S3_REGION", "Region", "text", "For services without regions, use us-east-1.", { default: "us-east-1" }),
  F("storage", "KOFRA_S3_ENDPOINT", "Endpoint", "url", "Only for services other than Amazon S3, for example https://minio.internal:9000.", { placeholder: "https://minio.internal:9000" }),
  F("storage", "KOFRA_S3_ACCESS_KEY", "Access key", "text", "", {}),
  F("storage", "KOFRA_S3_SECRET_KEY", "Secret key", "secret", "", {}),
  F("storage", "KOFRA_S3_PREFIX", "Folder in the bucket", "text", "Optional.", { placeholder: "kofra/" }),
  F("storage", "KOFRA_S3_PATH_STYLE", "Path-style addresses", "bool", "Needed by most non-Amazon services. On by default when an endpoint is set.", {}),
  F("oidc", "KOFRA_OIDC_ISSUER", "Issuer address", "url", "From your provider, for example https://login.microsoftonline.com/<tenant>/v2.0.", { placeholder: "https://accounts.example.com" }),
  F("oidc", "KOFRA_OIDC_CLIENT_ID", "Client ID", "text", "", {}),
  F("oidc", "KOFRA_OIDC_CLIENT_SECRET", "Client secret", "secret", "", {}),
  F("oidc", "KOFRA_OIDC_LABEL", "Button label", "text", "Shown on the sign-in page.", { default: "Single sign-on" }),
  F("oidc", "KOFRA_OIDC_ADMIN_GROUP", "Admin group", "text", "Members of this group become admins. Optional.", {}),
  F("oidc", "KOFRA_OIDC_PUBLISHER_GROUP", "Publisher group", "text", "Members of this group can publish. Optional.", {}),
  F("oidc", "KOFRA_OIDC_ALLOWED_DOMAINS", "Allowed email domains", "text", "Comma separated, for example acme.com,acme.org. Empty allows any.", {}),
  F("ldap", "KOFRA_LDAP_URL", "Server address", "text", "ldap://dc.example.com or ldaps://dc.example.com:636.", { placeholder: "ldaps://dc.example.com" }),
  F("ldap", "KOFRA_LDAP_BIND_DN", "Service account", "text", "The account Kofra uses to look people up. Optional if the directory allows it.", {}),
  F("ldap", "KOFRA_LDAP_BIND_PASSWORD", "Service account password", "secret", "", {}),
  F("ldap", "KOFRA_LDAP_BASE_DN", "Search base", "text", "Where to look for people, for example OU=Staff,DC=example,DC=com.", {}),
  F("ldap", "KOFRA_LDAP_ADMIN_GROUP", "Admin group (DN)", "text", "Optional.", {}),
  F("ldap", "KOFRA_LDAP_PUBLISHER_GROUP", "Publisher group (DN)", "text", "Optional.", {}),
  F("ldap", "KOFRA_LDAP_LABEL", "Button label", "text", "", { default: "Company account" }),
  F("ldap", "KOFRA_LDAP_TLS_VERIFY", "Check the directory's certificate", "bool", "Turn off only for a test server with a self-signed certificate.", { default: "true" }),
];
const BY_KEY = new Map(FIELDS.map((f) => [f.key, f]));
const KEYS = FIELDS.filter((f) => !f.readOnly).map((f) => f.key);

type Source = "env" | "console" | "file" | "default";

/** The value of every setting right now, and which layer it comes from. */
export function resolveAll(env: NodeJS.ProcessEnv) {
  const layers = readLayers(env);
  const out: Record<string, { value: string; source: Source }> = {};
  for (const f of FIELDS) {
    const pick = (): { value: string; source: Source } => {
      if (f.key === "KOFRA_DATA_DIR") return { value: layers.dataDir, source: env[f.key] !== undefined ? "env" : layers.fromFile[f.key] !== undefined ? "file" : "default" };
      if (env[f.key] !== undefined) return { value: env[f.key]!, source: "env" };
      if (layers.fromConsole[f.key] !== undefined) return { value: layers.fromConsole[f.key]!, source: "console" };
      if (layers.fromFile[f.key] !== undefined) return { value: layers.fromFile[f.key]!, source: "file" };
      return { value: f.default ?? "", source: "default" };
    };
    out[f.key] = pick();
  }
  return { values: out, layers };
}

/** What each setting's problem is, or nothing. */
export function validate(values: Record<string, string>): Record<string, string> {
  const err: Record<string, string> = {};
  const v = (k: string) => (values[k] ?? "").trim();
  const url = (k: string, protocols: string[], what: string) => {
    if (!v(k)) return;
    try {
      const u = new URL(v(k));
      if (!protocols.includes(u.protocol)) throw new Error();
    } catch { err[k] = `Enter ${what}.`; }
  };
  url("KOFRA_PUBLIC_URL", ["http:", "https:"], "an address starting with http:// or https://");
  url("KOFRA_S3_ENDPOINT", ["http:", "https:"], "an address starting with http:// or https://");
  url("KOFRA_OIDC_ISSUER", ["http:", "https:"], "an address starting with https://");
  if (!err.KOFRA_PUBLIC_URL) {
    try { resolveBase(v("KOFRA_PUBLIC_URL") || undefined, v("KOFRA_BASE_PATH") || undefined); }
    catch (e) { err[v("KOFRA_BASE_PATH") ? "KOFRA_BASE_PATH" : "KOFRA_PUBLIC_URL"] = (e as Error).message.replace(/^KOFRA_(BASE_PATH|PUBLIC_URL)/, "The path"); }
  }
  if (v("KOFRA_TRUST_PROXY") && !/^(all|any|none|true|false|[A-Za-z0-9.:/,\s]+)$/i.test(v("KOFRA_TRUST_PROXY"))) err.KOFRA_TRUST_PROXY = "Use all, none, or addresses and ranges such as 10.0.0.0/8, separated by commas.";
  const port = Number(v("KOFRA_PORT"));
  if (v("KOFRA_PORT") && !(Number.isInteger(port) && port >= 1 && port <= 65535)) err.KOFRA_PORT = "Enter a port between 1 and 65535.";
  const days = Number(v("KOFRA_SESSION_DAYS"));
  if (v("KOFRA_SESSION_DAYS") && !(Number.isInteger(days) && days >= 1 && days <= 365)) err.KOFRA_SESSION_DAYS = "Enter a number of days between 1 and 365.";
  if (v("KOFRA_LOG_LEVEL") && !["debug", "info", "warn", "error"].includes(v("KOFRA_LOG_LEVEL"))) err.KOFRA_LOG_LEVEL = "Choose debug, info, warn or error.";
  if (v("KOFRA_HOST") && !/^[A-Za-z0-9.:\-\[\]]+$/.test(v("KOFRA_HOST"))) err.KOFRA_HOST = "Enter an address like 0.0.0.0 or 127.0.0.1.";
  if (v("DATABASE_URL") && !/^postgres(ql)?:\/\/\S+$/.test(v("DATABASE_URL"))) err.DATABASE_URL = "Use an address like postgres://user:password@host:5432/kofra, or leave it empty.";
  if (v("KOFRA_LDAP_URL") && !/^ldaps?:\/\/\S+$/.test(v("KOFRA_LDAP_URL"))) err.KOFRA_LDAP_URL = "Use an address starting with ldap:// or ldaps://.";
  for (const k of KEYS) {
    if (BY_KEY.get(k)?.kind === "bool" && v(k) && !/^(1|true|yes|on|0|false|no|off)$/i.test(v(k))) err[k] = "Choose on or off.";
    if (/[\r\n\0]/.test(values[k] ?? "")) err[k] = "This can't contain line breaks.";
  }
  // Settings that only work together.
  const s3 = ["KOFRA_S3_BUCKET", "KOFRA_S3_ACCESS_KEY", "KOFRA_S3_SECRET_KEY"];
  if (s3.some((k) => v(k))) for (const k of s3) if (!v(k) && !err[k]) err[k] = "Needed for S3 storage: set the bucket and both keys, or clear them all.";
  const oidc = ["KOFRA_OIDC_ISSUER", "KOFRA_OIDC_CLIENT_ID", "KOFRA_OIDC_CLIENT_SECRET"];
  if (oidc.some((k) => v(k))) for (const k of oidc) if (!v(k) && !err[k]) err[k] = "Needed for single sign-on: set the issuer, client ID and secret, or clear them all.";
  if (v("KOFRA_LDAP_URL") && !v("KOFRA_LDAP_BASE_DN")) err.KOFRA_LDAP_BASE_DN = "Needed for directory sign-in.";
  if (!v("KOFRA_LDAP_URL") && (v("KOFRA_LDAP_BASE_DN") || v("KOFRA_LDAP_BIND_DN"))) err.KOFRA_LDAP_URL = "Enter the directory server's address, or clear the other directory settings.";
  return err;
}

/** `console.env`: one `KEY="value"` per line. Values are always quoted, which the reader strips. */
export function renderConsoleFile(values: Record<string, string>): string {
  const lines = Object.keys(values).sort().map((k) => `${k}="${values[k]}"`);
  return `# Saved from the Kofra settings console. Real environment variables override these, and these override kofra.env.\n${lines.join("\n")}\n`;
}

function writeAtomic(path: string, text: string) {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${randomBytes(4).toString("hex")}.tmp`;
  writeFileSync(tmp, text, { mode: 0o600 });
  chmodSync(tmp, 0o600);
  renameSync(tmp, path);
}

export interface Probes {
  database(url: string): Promise<string>;
  s3(cfg: ConstructorParameters<typeof S3Storage>[0], fetchImpl?: typeof fetch): Promise<string>;
  oidc(issuer: string, fetchImpl: typeof fetch): Promise<string>;
  ldap(o: { url: string; bindDn?: string; bindPassword?: string; baseDn: string; tlsVerify: boolean }): Promise<string>;
}

const withTimeout = <T>(p: Promise<T>, ms: number, what: string) =>
  Promise.race([p, new Promise<T>((_, rej) => setTimeout(() => rej(new Error(`${what} didn't answer within ${ms / 1000} seconds.`)), ms))]);

/** Turns a low-level network error into something a person can act on. */
export function friendlyNetworkError(err: unknown, what: string): Error {
  const e = err as { code?: string; message?: string; address?: string; port?: number };
  const where = e.address ? ` at ${e.address}${e.port ? `:${e.port}` : ""}` : "";
  switch (e.code) {
    case "ECONNREFUSED": return new Error(`Couldn't connect to ${what}${where}: nothing is listening there. Check the address and port.`);
    case "ENOTFOUND": return new Error(`Couldn't find ${what}: the name doesn't resolve. Check the address for typos.`);
    case "ETIMEDOUT": case "EHOSTUNREACH": return new Error(`${what[0]!.toUpperCase()}${what.slice(1)}${where} didn't answer. Check the address and any firewall.`);
    case "28P01": return new Error(`${what[0]!.toUpperCase()}${what.slice(1)} refused the user name or password.`);
    case "3D000": return new Error(`${what[0]!.toUpperCase()}${what.slice(1)} is there, but that database doesn't exist. Create it first.`);
    default: return err instanceof Error ? err : new Error(String(err));
  }
}

export const realProbes: Probes = {
  async database(url) {
    const pg = await import("pg");
    const client = new pg.default.Client({ connectionString: url, connectionTimeoutMillis: 6000 });
    try {
      await withTimeout(client.connect(), 8000, "The database");
      const r = await client.query("SELECT version() AS v");
      return `Connected. ${String((r.rows[0] as { v?: string })?.v ?? "").split(" on ")[0]}`;
    } catch (err) {
      throw friendlyNetworkError(err, "the database");
    } finally {
      await client.end().catch(() => {});
    }
  },
  async s3(cfg, fetchImpl) {
    const store = new S3Storage(cfg, { tmpDir: join(process.env.TMPDIR ?? "/tmp", "kofra-s3-probe"), fetch: fetchImpl });
    try { await withTimeout(store.exists("kofra-connection-test"), 10000, "The storage service"); } catch (err) {
      const m = (err as Error).message;
      if (/\(403/.test(m)) throw new Error("The storage service refused the keys, or the keys can't read this bucket.");
      if (/\(404/.test(m) || /NoSuchBucket/.test(m)) throw new Error("The bucket doesn't exist. Check its name and region.");
      throw friendlyNetworkError((err as { cause?: unknown }).cause ?? err, "the storage service");
    }
    return `Connected to the bucket "${cfg.bucket}".`;
  },
  async oidc(issuer, fetchImpl) {
    const base = issuer.replace(/\/+$/, "");
    const res = await withTimeout(fetchImpl(`${base}/.well-known/openid-configuration`, { headers: { accept: "application/json" } }), 10000, "The provider");
    if (!res.ok) throw new Error(`The provider answered ${res.status} at ${base}/.well-known/openid-configuration. Check the issuer address.`);
    const doc = (await res.json()) as { issuer?: string; authorization_endpoint?: string; token_endpoint?: string; jwks_uri?: string };
    if (!doc.authorization_endpoint || !doc.token_endpoint || !doc.jwks_uri) throw new Error("The provider's configuration is incomplete.");
    if (doc.issuer && doc.issuer.replace(/\/+$/, "") !== base) throw new Error(`The provider says its issuer is ${doc.issuer}, which differs from what you entered.`);
    return "The provider answered and its configuration looks right. The client ID and secret are checked the first time someone signs in.";
  },
  async ldap(o) {
    const tls = o.url.startsWith("ldaps://") ? { tlsOptions: { rejectUnauthorized: o.tlsVerify } } : {};
    const client = new LdapClient({ url: o.url, timeout: 8000, connectTimeout: 8000, ...tls });
    try {
      try {
      if (o.bindDn) await client.bind(o.bindDn, o.bindPassword ?? "");
      const { searchEntries } = await client.search(o.baseDn, { scope: "base", filter: "(objectClass=*)", attributes: ["dn"] });
      return o.bindDn ? `Signed in as the service account and found the search base${searchEntries.length ? "" : " (it is empty)"}.` : "Connected and found the search base.";
      } catch (err) {
        if ((err as Error).name === "InvalidCredentialsError") throw new Error("The directory refused the service account's name or password.");
        if ((err as Error).name === "NoSuchObjectError") throw new Error("Connected, but the search base doesn't exist. Check the Search base.");
        throw friendlyNetworkError(err, "the directory");
      }
    } finally {
      await client.unbind().catch(() => {});
    }
  },
};

export interface ServerSettingsOptions {
  setupToken: string;
  env?: NodeJS.ProcessEnv;
  probes?: Probes;
  /** Ends the process so the service manager starts it again. Tests replace it. */
  restart?: () => void;
}

/**
 * Each saved secret and the addresses it is sent to. When one of those addresses changes, the secret must be
 * typed again: otherwise someone could point it at their own server and have Kofra hand the saved secret over.
 */
const SECRET_TARGETS: Record<string, string[]> = {
  KOFRA_LDAP_BIND_PASSWORD: ["KOFRA_LDAP_URL"],
  KOFRA_OIDC_CLIENT_SECRET: ["KOFRA_OIDC_ISSUER"],
  KOFRA_S3_SECRET_KEY: ["KOFRA_S3_ENDPOINT"],
};
const RETYPE = "Enter this again: it would be sent to the new address.";

const PutBody = z.object({
  /** A string saves it. For secrets, an empty string keeps the saved one. */
  values: z.record(z.string(), z.string().max(2048)).default({}),
  /** Go back to what the settings file says (or the default). */
  reset: z.array(z.string()).default([]),
  /** Save an empty value, to switch off something the settings file turns on. */
  clear: z.array(z.string()).default([]),
});
const TestBody = z.object({ values: z.record(z.string(), z.string().max(2048)).default({}) });

export function serverSettingsRoutes(app: FastifyInstance, ctx: Ctx, opts: ServerSettingsOptions) {
  const env = opts.env ?? process.env;
  const probes = opts.probes ?? realProbes;
  const bootValues = Object.fromEntries(Object.entries(resolveAll(env).values).map(([k, r]) => [k, r.value]));

  /** Before the store exists only the setup token opens this; afterwards only a signed-in admin. */
  async function guard(req: FastifyRequest) {
    if (await ctx.store()) { requireUser(req, "admin"); return; }
    const token = req.headers["x-setup-token"];
    if (typeof token !== "string" || !safeEqual(token, opts.setupToken)) {
      throw new HttpError(401, "Missing or wrong setup token", "Use the link or token printed in the server log on first start.");
    }
  }

  function snapshot() {
    const { values, layers } = resolveAll(env);
    const canRestart = ctx.config.installMethod !== "manual";
    return {
      groups: GROUPS,
      fields: FIELDS.map((f) => {
        const r = values[f.key]!;
        const secret = f.kind === "secret";
        return {
          ...f,
          value: secret ? "" : r.value,
          isSet: r.value !== "",
          source: r.source,
          locked: r.source === "env" || f.readOnly === true,
          pending: !f.readOnly && r.value !== bootValues[f.key],
        };
      }),
      savedTo: layers.consolePath,
      settingsFile: layers.configPath ?? null,
      pendingRestart: FIELDS.some((f) => !f.readOnly && values[f.key]!.value !== bootValues[f.key]),
      canRestart,
      installMethod: ctx.config.installMethod,
      setupRequired: false as boolean,
    };
  }

  app.get("/api/v1/server-settings", async (req) => {
    await guard(req);
    return { ...snapshot(), setupRequired: !(await ctx.store()) };
  });

  /** The current values with the form's changes applied, as the console would save them. */
  function merged(body: z.infer<typeof PutBody> | { values: Record<string, string>; reset?: string[]; clear?: string[] }) {
    const { values, layers } = resolveAll(env);
    const next: Record<string, string> = { ...layers.fromConsole };
    const effective: Record<string, string> = Object.fromEntries(Object.entries(values).map(([k, r]) => [k, r.value]));
    for (const k of Object.keys(body.values)) if (!BY_KEY.has(k) || BY_KEY.get(k)!.readOnly) throw new HttpError(422, "Unknown setting", k);
    for (const k of [...(body.reset ?? []), ...(body.clear ?? [])]) if (!BY_KEY.has(k) || BY_KEY.get(k)!.readOnly) throw new HttpError(422, "Unknown setting", k);
    const locked = (k: string) => env[k] !== undefined;
    const lockedHit: string[] = [];
    for (const [k, raw] of Object.entries(body.values)) {
      const f = BY_KEY.get(k)!;
      if (f.kind === "secret" && raw === "") continue; // keep the saved secret
      const val = raw.trim();
      if (locked(k)) { if (val !== (env[k] ?? "")) lockedHit.push(k); continue; }
      if (val === (layers.fromFile[k] ?? f.default ?? "") && next[k] === undefined) continue; // unchanged: don't pin it
      next[k] = val; effective[k] = val;
    }
    for (const k of body.reset ?? []) { if (locked(k)) { lockedHit.push(k); continue; } delete next[k]; effective[k] = layers.fromFile[k] ?? BY_KEY.get(k)!.default ?? ""; }
    for (const k of body.clear ?? []) { if (locked(k)) { lockedHit.push(k); continue; } next[k] = ""; effective[k] = ""; }
    if (lockedHit.length) throw new HttpError(409, "Some settings come from environment variables", { fields: Object.fromEntries(lockedHit.map((k) => [k, "Set by an environment variable; change it where the server is started."])) });
    const retype: Record<string, string> = {};
    for (const [secret, targets] of Object.entries(SECRET_TARGETS)) {
      const typedNow = (body.values[secret] ?? "").trim() !== "";
      const moved = targets.some((t) => (effective[t] ?? "").trim() !== (values[t]?.value ?? "").trim());
      if (moved && !typedNow && (effective[secret] ?? "") !== "") retype[secret] = RETYPE;
    }
    return { next, effective, retype };
  }

  app.put("/api/v1/server-settings", async (req) => {
    await guard(req);
    const { next, effective, retype } = merged(PutBody.parse(req.body));
    const fields = { ...retype, ...validate(effective) };
    if (Object.keys(fields).length) throw new HttpError(422, "Some settings need attention", { fields });
    const { layers } = resolveAll(env);
    writeAtomic(layers.consolePath, renderConsoleFile(next));
    ctx.log?.warn({ keys: Object.keys(next) }, "settings console saved");
    return snapshot();
  });

  app.post<{ Params: { what: string } }>("/api/v1/server-settings/test/:what", async (req) => {
    await guard(req);
    const { effective, retype } = merged({ values: TestBody.parse(req.body).values });
    const needs = (k: string) => (retype[k] ? { ok: false, message: `${BY_KEY.get(k)!.label}: ${RETYPE}` } : null);
    const v = (k: string) => (effective[k] ?? "").trim();
    const run = async (fn: () => Promise<string>) => {
      try { return { ok: true, message: await fn() }; } catch (e) { return { ok: false, message: (e as Error).message }; }
    };
    switch (req.params.what) {
      case "database": {
        if (!v("DATABASE_URL")) return { ok: true, message: "No PostgreSQL address is set, so the built-in database is used." };
        const bad = validate({ DATABASE_URL: v("DATABASE_URL") }).DATABASE_URL;
        if (bad) return { ok: false, message: bad };
        return run(() => probes.database(v("DATABASE_URL")));
      }
      case "s3": {
        const bad = validate(effective);
        const first = ["KOFRA_S3_BUCKET", "KOFRA_S3_ACCESS_KEY", "KOFRA_S3_SECRET_KEY", "KOFRA_S3_ENDPOINT"].map((k) => bad[k]).find(Boolean);
        if (first) return { ok: false, message: first };
        if (!v("KOFRA_S3_BUCKET")) return { ok: true, message: "No bucket is set, so release files stay on this server's disk." };
        const s3Retype = needs("KOFRA_S3_SECRET_KEY");
        if (s3Retype) return s3Retype;
        const flag = v("KOFRA_S3_PATH_STYLE");
        return run(() => probes.s3({
          bucket: v("KOFRA_S3_BUCKET"), region: v("KOFRA_S3_REGION") || "us-east-1", accessKey: v("KOFRA_S3_ACCESS_KEY"), secretKey: v("KOFRA_S3_SECRET_KEY"),
          endpoint: v("KOFRA_S3_ENDPOINT") || undefined, prefix: v("KOFRA_S3_PREFIX"), pathStyle: flag ? /^(1|true|yes|on)$/i.test(flag) : !!v("KOFRA_S3_ENDPOINT"),
        }, ctx.fetch));
      }
      case "oidc": {
        const bad = validate(effective).KOFRA_OIDC_ISSUER;
        if (bad) return { ok: false, message: bad };
        if (!v("KOFRA_OIDC_ISSUER")) return { ok: false, message: "Enter the issuer address first." };
        return run(() => probes.oidc(v("KOFRA_OIDC_ISSUER"), ctx.fetch ?? fetch));
      }
      case "ldap": {
        const bad = validate(effective);
        const first = ["KOFRA_LDAP_URL", "KOFRA_LDAP_BASE_DN"].map((k) => bad[k]).find(Boolean);
        if (first) return { ok: false, message: first };
        if (!v("KOFRA_LDAP_URL")) return { ok: false, message: "Enter the directory server's address first." };
        const ldapRetype = needs("KOFRA_LDAP_BIND_PASSWORD");
        if (ldapRetype) return ldapRetype;
        return run(() => probes.ldap({ url: v("KOFRA_LDAP_URL"), bindDn: v("KOFRA_LDAP_BIND_DN") || undefined, bindPassword: v("KOFRA_LDAP_BIND_PASSWORD") || undefined, baseDn: v("KOFRA_LDAP_BASE_DN"), tlsVerify: v("KOFRA_LDAP_TLS_VERIFY") ? /^(1|true|yes|on)$/i.test(v("KOFRA_LDAP_TLS_VERIFY")) : true }));
      }
      default:
        throw new HttpError(404, "Nothing to test there");
    }
  });

  app.post("/api/v1/server-settings/restart", async (req, reply) => {
    await guard(req);
    if (ctx.config.installMethod === "manual") {
      throw new HttpError(409, "Kofra can't restart itself here", "Restart it yourself, for example with `systemctl restart kofra`, or stop and start `kofra serve`. This install isn't run by a service manager that brings it back.");
    }
    reply.code(202).send({ restarting: true });
    // The service manager (systemd, the Windows service, Docker's restart policy) starts it again after a non-zero exit.
    setTimeout(() => (opts.restart ? opts.restart() : process.exit(75)), 600).unref();
  });
}

export const consoleFileExists = (dataDir: string) => existsSync(join(dataDir, "console.env"));
