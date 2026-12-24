import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../src/app.js";
import { type Config, loadConfig } from "../src/config.js";
import { type Db, migrate, openDb } from "../src/db.js";
import { mailIdle } from "../src/mail.js";
import { sbomsIdle } from "../src/sbom.js";
import { secret } from "./secrets.js";

export const TOKEN = "test-setup-token";
export const ORIGIN = "http://localhost:80";
const MIGRATIONS = fileURLToPath(new URL("../../../db/migrations/", import.meta.url));

let shared: Db | undefined;
const TABLES = "saml_cache, device_codes, publisher_requests, announcement_reads, announcements, telemetry_events, issues, downloads, likes, reviews, screenshots, sessions, api_tokens, audit_events, check_results, trusted_publishers, artifacts, releases, listings, apps, memberships, organizations, identities, passkeys, users, stores";

/** One embedded database per test file, wiped between tests. */
export async function freshApp(overrides: Partial<Config> = {}, extra: { fetch?: typeof fetch; s3Fetch?: typeof fetch; mailTransport?: import("../src/mail.js").TransportFactory; settingsEnv?: NodeJS.ProcessEnv; settingsProbes?: import("../src/server-settings.js").Probes; restart?: () => void } = {}) {
  if (!shared) {
    shared = await openDb({ dataDir: "memory://" });
    await migrate(shared, MIGRATIONS);
  }
  await shared.exec(`TRUNCATE ${TABLES} CASCADE`);
  const dataDir = mkdtempSync(join(tmpdir(), "kofra-test-"));
  const config: Config = { ...loadConfig({}), dataDir, filesDir: join(dataDir, "files"), setupToken: TOKEN, ...overrides };
  const { app, ctx } = buildApp({ db: shared, config, fetch: extra.fetch, s3Fetch: extra.s3Fetch, mailTransport: extra.mailTransport, settingsEnv: { KOFRA_DATA_DIR: dataDir, ...extra.settingsEnv }, settingsProbes: extra.settingsProbes, restart: extra.restart });
  await app.ready();
  return { app, ctx, db: shared };
}

export class Agent {
  cookie = "";
  constructor(private app: FastifyInstance) {}
  async req(method: string, url: string, body?: unknown, headers: Record<string, string> = {}) {
    // Background work (email, network checks) settles first, as it would in the time a person takes between clicks.
    await mailIdle();
    await sbomsIdle();
    const isForm = body instanceof FormData;
    let payload: string | Buffer | undefined;
    const h: Record<string, string> = { origin: ORIGIN, host: "localhost:80", ...headers };
    if (this.cookie) h.cookie = this.cookie;
    if (isForm) {
      const r = new Request("http://x/", { method: "POST", body });
      payload = Buffer.from(await r.arrayBuffer());
      h["content-type"] = r.headers.get("content-type")!;
    } else if (body !== undefined) {
      payload = JSON.stringify(body);
      h["content-type"] = "application/json";
    }
    const res = await this.app.inject({ method: method as "GET", url, payload, headers: h });
    const set = res.headers["set-cookie"];
    const c = (Array.isArray(set) ? set : set ? [set] : []).find((x) => x.startsWith("kofra_session="));
    if (c) {
      const pair = c.split(";")[0]!;
      this.cookie = pair.endsWith("=") ? "" : pair;
    }
    return res;
  }
  get = (u: string, h?: Record<string, string>) => this.req("GET", u, undefined, h);
  post = (u: string, b?: unknown, h?: Record<string, string>) => this.req("POST", u, b ?? {}, h);
  put = (u: string, b?: unknown) => this.req("PUT", u, b ?? {});
  patch = (u: string, b?: unknown) => this.req("PATCH", u, b ?? {});
  del = (u: string) => this.req("DELETE", u);
}

export const SETUP = {
  admin: { email: "admin@example.com", password: secret("admin"), name: "Ada Admin" },
  store: { name: "Acme Tools" },
};

/** Sets up the store and returns an agent signed in as the admin. */
export async function setupStore(app: FastifyInstance, policy?: Record<string, unknown>) {
  const admin = new Agent(app);
  const res = await admin.post("/api/v1/setup", { ...SETUP, policy }, { "x-setup-token": TOKEN });
  if (res.statusCode !== 201) throw new Error(res.body);
  return admin;
}

export async function userAgent(app: FastifyInstance, admin: Agent, email: string, role: "admin" | "publisher" | "member") {
  const password = secret("user");
  const r = await admin.post("/api/v1/users", { email, password, role });
  if (r.statusCode !== 201) throw new Error(r.body);
  const a = new Agent(app);
  const login = await a.post("/api/v1/auth/login", { username: email, password });
  if (login.statusCode !== 200) throw new Error(login.body);
  return a;
}

export function releaseForm(version: string, files: Record<string, string>, extra: Record<string, string> = {}) {
  const fd = new FormData();
  fd.append("version", version);
  for (const [k, v] of Object.entries(extra)) fd.append(k, v);
  for (const [name, content] of Object.entries(files)) fd.append("files", new Blob([content]), name);
  return fd;
}

export const PNG = Buffer.from("89504e470d0a1a0a0000000d4948445200000001000000010806000000" + "1f15c4890000000d49444154789c6360000002000001e221bc330000000049454e44ae426082", "hex");
