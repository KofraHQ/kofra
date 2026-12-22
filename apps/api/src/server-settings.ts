import { chmodSync, existsSync, mkdirSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { randomBytes } from "node:crypto";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { type LdapConfig, certInfo, ldapFromSettings, readLayers, resolveBase, splitCerts } from "./config.js";
import { ldapProbe } from "./ldap.js";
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
  { id: "saml", title: "Single sign-on (SAML 2.0)", blurb: "Let people sign in with ADFS, Shibboleth, Okta, Entra ID, PingFederate and other SAML providers. Give your provider this store's metadata: the public address followed by /api/v1/auth/saml/metadata." },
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
  F("server", "KOFRA_DESKTOP_UPDATES", "Update Kofra Desktop through this store", "bool", "Kofra Desktop asks this store for new versions and downloads them through it, so people's computers don't need to reach GitHub. Each update is signed and checked by the app before it installs.", { default: "true" }),
  F("server", "KOFRA_DESKTOP_UPDATE_URL", "Kofra Desktop update mirror", "url", "Only if this server can't reach GitHub: a folder holding latest.json and the update files from a Kofra release.", { placeholder: "https://files.example.com/kofra-desktop/" }),
  F("database", "KOFRA_DATA_DIR", "Data folder", "text", "The built-in database, uploads and keys. Set where Kofra is installed; shown here for reference.", { readOnly: true }),
  F("database", "DATABASE_URL", "PostgreSQL address", "secret", "Leave empty to use the built-in database. Otherwise postgres://user:password@host:5432/kofra. Use Test connection first: a wrong address means Kofra can't start.", { placeholder: "postgres://user:password@host:5432/kofra" }),
  F("storage", "KOFRA_FILES_DIR", "Uploads folder (disk storage)", "text", "Where release files go when no S3 bucket is set. Defaults to a folder inside the data folder.", { placeholder: "/mnt/bigdisk/kofra-files" }),
  F("storage", "KOFRA_IMPORT_DIRS", "Folders to import from", "text", "Folders on this server, such as a mounted NAS share, that admins may import installers from under Console → Import from a folder. Separate several with commas. Kofra only reads them. Empty turns folder import off.", { placeholder: "/mnt/nas/installers" }),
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
  F("saml", "KOFRA_SAML_ENTRY_POINT", "Sign-in address", "url", "The provider's single sign-on address for the HTTP-Redirect binding, from its metadata.", { placeholder: "https://idp.example.com/adfs/ls/" }),
  F("saml", "KOFRA_SAML_IDP_CERT", "Signing certificate", "text", "The provider's token-signing certificate as one line of base64 (the X509Certificate value in its metadata). Separate two with a comma while a certificate is being replaced.", {}),
  F("saml", "KOFRA_SAML_IDP_ISSUER", "Provider entity ID", "text", "Optional. When set, answers from any other provider are refused.", { placeholder: "http://adfs.example.com/adfs/services/trust" }),
  F("saml", "KOFRA_SAML_ENTITY_ID", "This store's entity ID", "text", "Optional. Defaults to the metadata address.", {}),
  F("saml", "KOFRA_SAML_LABEL", "Button label", "text", "Follows \"Sign in with\" on the sign-in page, for example \"Acme ADFS\".", { default: "your company account" }),
  F("saml", "KOFRA_SAML_EMAIL_ATTRIBUTE", "Email attribute", "text", "Optional. Common names, and the name ID, are tried when this is empty.", {}),
  F("saml", "KOFRA_SAML_GROUPS_ATTRIBUTE", "Groups attribute", "text", "The attribute that lists the person's groups.", { default: "groups" }),
  F("saml", "KOFRA_SAML_ADMIN_GROUP", "Admin group", "text", "Members of this group become admins. Optional.", {}),
  F("saml", "KOFRA_SAML_PUBLISHER_GROUP", "Publisher group", "text", "Members of this group can publish. Optional.", {}),
  F("saml", "KOFRA_SAML_ALLOWED_DOMAINS", "Allowed email domains", "text", "Comma separated, for example acme.com,acme.org. Empty allows any.", {}),
  F("ldap", "KOFRA_LDAP_URL", "Server address", "text", "ldap://dc.example.com (389), ldaps://dc.example.com:636, or an Active Directory Global Catalog on 3268 (ldap) or 3269 (ldaps), which can find people in every domain of the forest.", { placeholder: "ldaps://dc.example.com" }),
  F("ldap", "KOFRA_LDAP_MODE", "How passwords are checked", "select", "search: a service account (or an anonymous search) finds the person, then their password is checked. direct: Kofra signs in as the person straight away, so no service account is needed; usual for Active Directory.", { options: ["search", "direct"], default: "search" }),
  F("ldap", "KOFRA_LDAP_BIND_TEMPLATE", "Sign-in name format (direct)", "text", "How what people type becomes the name the directory checks. {{username}} is the bare name (jdoe, from jdoe, jdoe@corp.example.com or CORP\\jdoe); {{upn}} is jdoe@ plus the typed or default domain. Examples: {{upn}}, {{username}}@corp.example.com, CORP\\{{username}}, uid={{username}},ou=people,dc=example,dc=com. Needed in direct mode.", { placeholder: "{{username}}@corp.example.com" }),
  F("ldap", "KOFRA_LDAP_DEFAULT_DOMAIN", "Default domain", "text", "Added when someone types just their name, to make {{upn}}. Usually the company's email domain.", { placeholder: "corp.example.com" }),
  F("ldap", "KOFRA_LDAP_BIND_DN", "Service account (search)", "text", "The account Kofra uses to look people up in search mode. Optional if the directory allows anonymous searches; not used in direct mode.", {}),
  F("ldap", "KOFRA_LDAP_BIND_PASSWORD", "Service account password", "secret", "", {}),
  F("ldap", "KOFRA_LDAP_BASE_DN", "Search base", "text", "Where to look for people, for example OU=Staff,DC=example,DC=com. Leave empty to use the directory's own default (its defaultNamingContext).", {}),
  F("ldap", "KOFRA_LDAP_USER_FILTER", "User filter", "text", "Finds the person's entry. {{username}} and {{upn}} are filled in. Leave empty for the default of the chosen mode.", { placeholder: "(|(userPrincipalName={{upn}})(sAMAccountName={{username}})(mail={{upn}}))" }),
  F("ldap", "KOFRA_LDAP_ADMIN_GROUP", "Admin group (DN)", "text", "Optional.", {}),
  F("ldap", "KOFRA_LDAP_PUBLISHER_GROUP", "Publisher group (DN)", "text", "Optional.", {}),
  F("ldap", "KOFRA_LDAP_LABEL", "Button label", "text", "", { default: "Company account" }),
  F("ldap", "KOFRA_LDAP_STARTTLS", "Encrypt ldap:// with StartTLS", "bool", "Upgrades an ldap:// connection before any password is sent. Not used with ldaps://, which is encrypted already.", { default: "false" }),
  F("ldap", "KOFRA_LDAP_CA_FILE", "Company CA certificate", "text", "Path to a PEM file on this server, for directories whose certificate comes from your own certificate authority.", { placeholder: "/etc/kofra/company-ca.pem" }),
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
  url("KOFRA_SAML_ENTRY_POINT", ["http:", "https:"], "an address starting with https://");
  if (v("KOFRA_SAML_IDP_CERT")) {
    const bad = splitCerts(v("KOFRA_SAML_IDP_CERT")).find((c) => !certInfo(c));
    if (bad !== undefined) err.KOFRA_SAML_IDP_CERT = "That isn't a certificate. Paste the base64 text between BEGIN CERTIFICATE and END CERTIFICATE, on one line.";
  }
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
  if (v("KOFRA_LDAP_URL")) {
    const m = /^ldaps?:\/\/(\[[^\]]+\]|[^\s/:]+)(?::(\d+))?\/?$/i.exec(v("KOFRA_LDAP_URL"));
    if (!m) err.KOFRA_LDAP_URL = "Use an address like ldap://dc.example.com or ldaps://dc.example.com:636.";
    else if (m[2] !== undefined && !(Number(m[2]) >= 1 && Number(m[2]) <= 65535)) err.KOFRA_LDAP_URL = "The port must be between 1 and 65535.";
  }
  const mode = v("KOFRA_LDAP_MODE") || "search";
  if (!["search", "direct"].includes(mode)) err.KOFRA_LDAP_MODE = "Choose search or direct.";
  if (v("KOFRA_LDAP_BIND_TEMPLATE") && !/\{\{(username|upn)\}\}/.test(v("KOFRA_LDAP_BIND_TEMPLATE"))) err.KOFRA_LDAP_BIND_TEMPLATE = "Include {{username}} or {{upn}}, for example {{username}}@corp.example.com.";
  if (v("KOFRA_LDAP_USER_FILTER") && !/^\(.*\)$/.test(v("KOFRA_LDAP_USER_FILTER"))) err.KOFRA_LDAP_USER_FILTER = "A filter is wrapped in parentheses, for example (sAMAccountName={{username}}).";
  if (v("KOFRA_LDAP_DEFAULT_DOMAIN") && !/^@?[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*$/i.test(v("KOFRA_LDAP_DEFAULT_DOMAIN"))) err.KOFRA_LDAP_DEFAULT_DOMAIN = "Enter a domain such as corp.example.com.";
  if (/^(1|true|yes|on)$/i.test(v("KOFRA_LDAP_STARTTLS")) && /^ldaps:/i.test(v("KOFRA_LDAP_URL"))) err.KOFRA_LDAP_STARTTLS = "ldaps:// is encrypted already; turn this off, or use an ldap:// address.";
  if (v("KOFRA_LDAP_CA_FILE") && !existsSync(v("KOFRA_LDAP_CA_FILE"))) err.KOFRA_LDAP_CA_FILE = "There's no file at that path on this server.";
  for (const k of KEYS) {
    if (BY_KEY.get(k)?.kind === "bool" && v(k) && !/^(1|true|yes|on|0|false|no|off)$/i.test(v(k))) err[k] = "Choose on or off.";
    if (/[\r\n\0]/.test(values[k] ?? "")) err[k] = "This can't contain line breaks.";
  }
  // Settings that only work together.
  const s3 = ["KOFRA_S3_BUCKET", "KOFRA_S3_ACCESS_KEY", "KOFRA_S3_SECRET_KEY"];
  if (s3.some((k) => v(k))) for (const k of s3) if (!v(k) && !err[k]) err[k] = "Needed for S3 storage: set the bucket and both keys, or clear them all.";
  const oidc = ["KOFRA_OIDC_ISSUER", "KOFRA_OIDC_CLIENT_ID", "KOFRA_OIDC_CLIENT_SECRET"];
  if (oidc.some((k) => v(k))) for (const k of oidc) if (!v(k) && !err[k]) err[k] = "Needed for single sign-on: set the issuer, client ID and secret, or clear them all.";
  const saml = ["KOFRA_SAML_ENTRY_POINT", "KOFRA_SAML_IDP_CERT"];
  if (saml.some((k) => v(k))) for (const k of saml) if (!v(k) && !err[k]) err[k] = "Needed for SAML sign-in: set the sign-in address and the signing certificate, or clear them both.";
  if (v("KOFRA_LDAP_URL") && mode === "direct" && !v("KOFRA_LDAP_BIND_TEMPLATE") && !err.KOFRA_LDAP_BIND_TEMPLATE) err.KOFRA_LDAP_BIND_TEMPLATE = "Needed in direct mode, for example {{username}}@corp.example.com.";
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
  /** With a test name and password, a real sign-in that creates no account. Never log or keep the password. */
  ldap(cfg: LdapConfig, test?: { username?: string; password?: string }): Promise<string>;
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
  async ldap(cfg, test) {
    try {
      return await ldapProbe(cfg, test);
    } catch (err) {
      const e = err as Error & { cause?: unknown };
      if (e.name === "LdapConfigError" || (e.cause === undefined && !(e as { code?: unknown }).code)) throw e;
      throw friendlyNetworkError(e.cause ?? e, "the directory");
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
const TestBody = z.object({
  values: z.record(z.string(), z.string().max(2048)).default({}),
  /** Directory test only: try a real sign-in. The password is used once and never saved or logged. */
  testUsername: z.string().max(256).optional(),
  testPassword: z.string().max(1024).optional(),
});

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
    // Every name the form sends is swapped for the setting's own key, so only known settings are written.
    const known = (k: string) => {
      const f = BY_KEY.get(k);
      if (!f || f.readOnly) throw new HttpError(422, "Unknown setting", k);
      return f;
    };
    const changes = Object.entries(body.values).map(([k, raw]) => [known(k), raw] as const);
    const resets = (body.reset ?? []).map((k) => known(k).key);
    const clears = (body.clear ?? []).map((k) => known(k).key);
    const locked = (k: string) => env[k] !== undefined;
    const lockedHit: string[] = [];
    for (const [f, raw] of changes) {
      const k = f.key;
      if (f.kind === "secret" && raw === "") continue; // keep the saved secret
      const val = raw.trim();
      if (locked(k)) { if (val !== (env[k] ?? "")) lockedHit.push(k); continue; }
      if (val === (layers.fromFile[k] ?? f.default ?? "") && next[k] === undefined) continue; // unchanged: don't pin it
      next[k] = val; effective[k] = val;
    }
    for (const k of resets) { if (locked(k)) { lockedHit.push(k); continue; } delete next[k]; effective[k] = layers.fromFile[k] ?? BY_KEY.get(k)!.default ?? ""; }
    for (const k of clears) { if (locked(k)) { lockedHit.push(k); continue; } next[k] = ""; effective[k] = ""; }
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
    const body = TestBody.parse(req.body);
    const { effective, retype } = merged({ values: body.values });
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
      case "saml": {
        const bad = validate(effective);
        const firstBad = ["KOFRA_SAML_ENTRY_POINT", "KOFRA_SAML_IDP_CERT"].map((k) => bad[k]).find(Boolean);
        if (firstBad) return { ok: false, message: firstBad };
        if (!v("KOFRA_SAML_ENTRY_POINT") || !v("KOFRA_SAML_IDP_CERT")) return { ok: false, message: "Enter the sign-in address and the signing certificate first." };
        const certs = splitCerts(v("KOFRA_SAML_IDP_CERT")).map((c) => certInfo(c)!);
        const now = Date.now();
        if (certs.every((c) => c.validTo < now)) return { ok: false, message: `The signing certificate expired on ${new Date(certs[0]!.validTo).toISOString().slice(0, 10)}. Copy the current one from the provider.` };
        if (!effective.KOFRA_PUBLIC_URL?.trim()) return { ok: false, message: "Set the public address first: the provider sends people back to it." };
        const soon = certs.filter((c) => c.validTo >= now).sort((a, b) => b.validTo - a.validTo)[0]!;
        const left = Math.floor((soon.validTo - now) / 86_400_000);
        return { ok: true, message: `Certificate for ${soon.subject} is valid for ${left} more days. Give the provider ${effective.KOFRA_PUBLIC_URL.trim().replace(/\/+$/, "")}/api/v1/auth/saml/metadata, then try signing in.` };
      }
      case "ldap": {
        const bad = validate(effective);
        const firstBad = FIELDS.filter((f) => f.group === "ldap").map((f) => bad[f.key] && `${f.label}: ${bad[f.key]}`).find(Boolean);
        if (firstBad) return { ok: false, message: firstBad };
        if (!v("KOFRA_LDAP_URL")) return { ok: false, message: "Enter the directory server's address first." };
        if ((v("KOFRA_LDAP_MODE") || "search") === "search") {
          const ldapRetype = needs("KOFRA_LDAP_BIND_PASSWORD");
          if (ldapRetype) return ldapRetype;
        }
        if (!!body.testUsername !== !!body.testPassword) return { ok: false, message: "Enter both a test username and its password, or neither." };
        let cfg: LdapConfig;
        try { cfg = ldapFromSettings((k) => v(k) || undefined)!; } catch (e) { return { ok: false, message: (e as Error).message }; }
        // In direct mode the service account isn't used; don't send its saved password anywhere.
        if (cfg.mode === "direct") { cfg.bindDn = undefined; cfg.bindPassword = undefined; }
        return run(() => probes.ldap(cfg, body.testUsername ? { username: body.testUsername, password: body.testPassword } : undefined));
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
