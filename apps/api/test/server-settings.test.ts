import { closeSync, existsSync, fstatSync, mkdtempSync, openSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { type LdapConfig, loadConfig, parseEnvFile } from "../src/config.js";
import { type Probes, validate } from "../src/server-settings.js";
import { Agent, freshApp, setupStore, TOKEN, userAgent } from "./helpers.js";
import { blank, secret } from "./secrets.js";

const probes = (over: Partial<Probes> = {}): Probes => ({
  database: async () => "Connected. PostgreSQL 16.2",
  s3: async () => "Connected to the bucket.",
  oidc: async () => "The provider answered.",
  ldap: async () => "Connected.",
  ...over,
});
const field = (snap: { fields: Array<{ key: string; [k: string]: unknown }> }, key: string) => snap.fields.find((f) => f.key === key)!;
const URL_ = "/api/v1/server-settings";

describe("settings console: access", () => {
  it("before setup only the setup token opens it", async () => {
    const { app } = await freshApp();
    const a = new Agent(app);
    expect((await a.get(URL_)).statusCode).toBe(401);
    expect((await a.get(URL_, { "x-setup-token": "wrong" })).statusCode).toBe(401);
    const ok = await a.get(URL_, { "x-setup-token": TOKEN });
    expect(ok.statusCode).toBe(200);
    expect(ok.json().setupRequired).toBe(true);
  });

  it("after setup the token no longer works and only a signed-in admin does", async () => {
    const { app } = await freshApp();
    const admin = await setupStore(app);
    expect((await new Agent(app).get(URL_, { "x-setup-token": TOKEN })).statusCode).toBe(401);
    const member = await userAgent(app, admin, "m@example.com", "member");
    expect((await member.get(URL_)).statusCode).toBe(403);
    expect((await member.put(URL_, { values: { KOFRA_PORT: "9000" } })).statusCode).toBe(403);
    expect((await member.post(`${URL_}/restart`)).statusCode).toBe(403);
    expect((await admin.get(URL_)).statusCode).toBe(200);
  });
});

describe("settings console: saving", () => {
  it("saves to console.env, readable by the loader, with owner-only permissions", async () => {
    const { app, ctx } = await freshApp();
    const t = { "x-setup-token": TOKEN };
    const res = await new Agent(app).req("PUT", URL_, { values: { KOFRA_PUBLIC_URL: "https://apps.example.com", KOFRA_PORT: "9090", KOFRA_LOG_LEVEL: "debug" } }, t);
    expect(res.statusCode).toBe(200);
    expect(res.json().pendingRestart).toBe(true);
    const file = join(ctx.config.dataDir, "console.env");
    const fd = openSync(file, "r");
    let saved: string;
    try {
      expect(fstatSync(fd).mode & 0o777).toBe(0o600);
      saved = readFileSync(fd, "utf8");
    } finally {
      closeSync(fd);
    }
    expect(parseEnvFile(saved)).toMatchObject({ KOFRA_PUBLIC_URL: "https://apps.example.com", KOFRA_PORT: "9090", KOFRA_LOG_LEVEL: "debug" });
    // the next start picks it up
    const cfg = loadConfig({ KOFRA_DATA_DIR: ctx.config.dataDir });
    expect(cfg.port).toBe(9090);
    expect(cfg.publicUrl).toBe("https://apps.example.com");
    expect(cfg.logLevel).toBe("debug");
  });

  it("the settings file is the base, and what is saved here overrides it", async () => {
    const dir = mkdtempSync(join(tmpdir(), "kofra-cfg-"));
    const kofraEnv = join(dir, "kofra.env");
    writeFileSync(kofraEnv, "KOFRA_PORT=8081\nKOFRA_LOG_LEVEL=warn\n");
    const { app, ctx } = await freshApp({}, { settingsEnv: { KOFRA_CONFIG: kofraEnv } });
    const t = { "x-setup-token": TOKEN };
    const before = (await new Agent(app).get(URL_, { ...t })).json();
    expect(field(before, "KOFRA_PORT")).toMatchObject({ value: "8081", source: "file", locked: false });
    await new Agent(app).req("PUT", URL_, { values: { KOFRA_PORT: "9091" } }, t);
    const after = (await new Agent(app).get(URL_, t)).json();
    expect(field(after, "KOFRA_PORT")).toMatchObject({ value: "9091", source: "console" });
    expect(field(after, "KOFRA_LOG_LEVEL")).toMatchObject({ value: "warn", source: "file" });
    expect(loadConfig({ KOFRA_CONFIG: kofraEnv, KOFRA_DATA_DIR: ctx.config.dataDir }).port).toBe(9091);
    // reset goes back to the settings file
    await new Agent(app).req("PUT", URL_, { reset: ["KOFRA_PORT"] }, t);
    expect(field((await new Agent(app).get(URL_, t)).json(), "KOFRA_PORT")).toMatchObject({ value: "8081", source: "file" });
    // the settings file itself was never written
    expect(readFileSync(kofraEnv, "utf8")).toBe("KOFRA_PORT=8081\nKOFRA_LOG_LEVEL=warn\n");
  });

  it("settings from real environment variables are locked", async () => {
    const { app } = await freshApp({}, { settingsEnv: { KOFRA_PORT: "7000" } });
    const t = { "x-setup-token": TOKEN };
    expect(field((await new Agent(app).get(URL_, t)).json(), "KOFRA_PORT")).toMatchObject({ value: "7000", source: "env", locked: true });
    const res = await new Agent(app).req("PUT", URL_, { values: { KOFRA_PORT: "7001" } }, t);
    expect(res.statusCode).toBe(409);
    expect(res.json().detail.fields.KOFRA_PORT).toMatch(/environment variable/);
    // sending the same value back (an untouched form) is fine
    expect((await new Agent(app).req("PUT", URL_, { values: { KOFRA_PORT: "7000" } }, t)).statusCode).toBe(200);
  });

  it("accepts a path, and refuses one Kofra uses itself", async () => {
    const { app } = await freshApp();
    const t = { "x-setup-token": TOKEN };
    expect((await new Agent(app).req("PUT", URL_, { values: { KOFRA_PUBLIC_URL: "https://example.com/store" } }, t)).statusCode).toBe(200);
    const bad = await new Agent(app).req("PUT", URL_, { values: { KOFRA_PUBLIC_URL: "https://example.com", KOFRA_BASE_PATH: "/apps" } }, t);
    expect(bad.statusCode).toBe(422);
    expect(JSON.stringify(bad.json())).toContain("KOFRA_BASE_PATH");
  });

  it("rejects bad values with a message per field and writes nothing", async () => {
    const { app, ctx } = await freshApp();
    const t = { "x-setup-token": TOKEN };
    const res = await new Agent(app).req("PUT", URL_, { values: {
      KOFRA_PUBLIC_URL: "apps.example.com", KOFRA_PORT: "70000", KOFRA_SESSION_DAYS: "0", KOFRA_LOG_LEVEL: "loud", DATABASE_URL: "mysql://x", KOFRA_LDAP_URL: "http://dc", KOFRA_LDAP_MODE: "direct",
    } }, t);
    expect(res.statusCode).toBe(422);
    const f = res.json().detail.fields;
    expect(Object.keys(f).sort()).toEqual(["DATABASE_URL", "KOFRA_LDAP_BIND_TEMPLATE", "KOFRA_LDAP_URL", "KOFRA_LOG_LEVEL", "KOFRA_PORT", "KOFRA_PUBLIC_URL", "KOFRA_SESSION_DAYS"]);
    expect(existsSync(join(ctx.config.dataDir, "console.env"))).toBe(false);
  });

  it("settings that need each other must come together", async () => {
    const { app } = await freshApp();
    const t = { "x-setup-token": TOKEN };
    const s3 = await new Agent(app).req("PUT", URL_, { values: { KOFRA_S3_BUCKET: "files" } }, t);
    expect(s3.statusCode).toBe(422);
    expect(Object.keys(s3.json().detail.fields).sort()).toEqual(["KOFRA_S3_ACCESS_KEY", "KOFRA_S3_SECRET_KEY"]);
    const oidc = await new Agent(app).req("PUT", URL_, { values: { KOFRA_OIDC_ISSUER: "https://id.example.com" } }, t);
    expect(Object.keys(oidc.json().detail.fields).sort()).toEqual(["KOFRA_OIDC_CLIENT_ID", "KOFRA_OIDC_CLIENT_SECRET"]);
    const ok = await new Agent(app).req("PUT", URL_, { values: { KOFRA_S3_BUCKET: "files", KOFRA_S3_ACCESS_KEY: "AK", KOFRA_S3_SECRET_KEY: "SK" } }, t);
    expect(ok.statusCode).toBe(200);
  });

  it("only known settings can be written, so the file can't be used to change anything else", async () => {
    const { app } = await freshApp();
    const t = { "x-setup-token": TOKEN };
    for (const key of ["KOFRA_WEB_ROOT", "KOFRA_CONFIG", "KOFRA_SETUP_TOKEN", "NODE_OPTIONS", "KOFRA_DATA_DIR"]) {
      expect((await new Agent(app).req("PUT", URL_, { values: { [key]: "/tmp/x" } }, t)).statusCode, key).toBe(422);
    }
  });

  it("a value can't contain line breaks, so a setting can't smuggle in another", async () => {
    const { app, ctx } = await freshApp();
    const res = await new Agent(app).req("PUT", URL_, { values: { KOFRA_LDAP_LABEL: "Staff\nKOFRA_WEB_ROOT=/etc" } }, { "x-setup-token": TOKEN });
    expect(res.statusCode).toBe(422);
    expect(existsSync(join(ctx.config.dataDir, "console.env"))).toBe(false);
  });
});

describe("settings console: secrets", () => {
  it("never sends a secret back, keeps it when the field is left empty, and can clear it", async () => {
    const { app, ctx } = await freshApp();
    const t = { "x-setup-token": TOKEN };
    await new Agent(app).req("PUT", URL_, { values: { KOFRA_S3_BUCKET: "b", KOFRA_S3_ACCESS_KEY: "AK", KOFRA_S3_SECRET_KEY: secret("s3") } }, t);
    const snap = (await new Agent(app).get(URL_, t));
    expect(snap.body).not.toContain(secret("s3"));
    expect(field(snap.json(), "KOFRA_S3_SECRET_KEY")).toMatchObject({ value: "", isSet: true });
    // saving another setting with the secret field left empty keeps the secret
    await new Agent(app).req("PUT", URL_, { values: { KOFRA_S3_SECRET_KEY: blank(), KOFRA_S3_REGION: "eu-west-1" } }, t);
    expect(parseEnvFile(readFileSync(join(ctx.config.dataDir, "console.env"), "utf8")).KOFRA_S3_SECRET_KEY).toBe(secret("s3"));
    // clearing everything that S3 needs turns it off
    const res = await new Agent(app).req("PUT", URL_, { clear: ["KOFRA_S3_BUCKET", "KOFRA_S3_ACCESS_KEY", "KOFRA_S3_SECRET_KEY"] }, t);
    expect(res.statusCode).toBe(200);
    expect(res.body).not.toContain(secret("s3"));
    expect(loadConfig({ KOFRA_DATA_DIR: ctx.config.dataDir }).s3).toBeUndefined();
  });

  it("a database address with a password is treated as a secret", async () => {
    const { app } = await freshApp();
    const t = { "x-setup-token": TOKEN };
    await new Agent(app).req("PUT", URL_, { values: { DATABASE_URL: `postgres://kofra:${secret("db")}@db:5432/kofra` } }, t);
    const res = await new Agent(app).get(URL_, t);
    expect(res.body).not.toContain(secret("db"));
    expect(field(res.json(), "DATABASE_URL")).toMatchObject({ isSet: true, value: "" });
  });
});

describe("settings console: connection tests", () => {
  it("tests the database with the form's value", async () => {
    let seen = "";
    const { app } = await freshApp({}, { settingsProbes: probes({ database: async (u) => { seen = u; return "Connected. PostgreSQL 16.2"; } }) });
    const t = { "x-setup-token": TOKEN };
    const res = await new Agent(app).req("POST", `${URL_}/test/database`, { values: { DATABASE_URL: `postgres://u:${secret("db")}@h:5432/k` } }, t);
    expect(res.json()).toEqual({ ok: true, message: "Connected. PostgreSQL 16.2" });
    expect(seen).toBe(`postgres://u:${secret("db")}@h:5432/k`);
    expect((await new Agent(app).req("POST", `${URL_}/test/database`, { values: { DATABASE_URL: "mysql://x" } }, t)).json().ok).toBe(false);
    expect((await new Agent(app).req("POST", `${URL_}/test/database`, { values: {} }, t)).json().message).toMatch(/built-in/);
  });

  it("a saved secret is used by the test when the field is left empty", async () => {
    let cfg: { secretKey?: string; bucket?: string } = {};
    const { app } = await freshApp({}, { settingsProbes: probes({ s3: async (c) => { cfg = c; return "ok"; } }) });
    const t = { "x-setup-token": TOKEN };
    await new Agent(app).req("PUT", URL_, { values: { KOFRA_S3_BUCKET: "b", KOFRA_S3_ACCESS_KEY: "AK", KOFRA_S3_SECRET_KEY: secret("s3-saved") } }, t);
    const res = await new Agent(app).req("POST", `${URL_}/test/s3`, { values: { KOFRA_S3_SECRET_KEY: blank(), KOFRA_S3_BUCKET: "b2" } }, t);
    expect(res.json().ok).toBe(true);
    expect(cfg).toMatchObject({ secretKey: secret("s3-saved"), bucket: "b2" });
  });

  it("a saved secret is never sent to a new address unless it is typed again", async () => {
    let bound: { url?: string; bindPassword?: string } | undefined;
    const { app } = await freshApp({}, { settingsProbes: probes({ ldap: async (c) => { bound = c; return "ok"; } }) });
    const t = { "x-setup-token": TOKEN };
    const base = { KOFRA_LDAP_URL: "ldaps://dc.corp", KOFRA_LDAP_BASE_DN: "DC=corp", KOFRA_LDAP_BIND_DN: "CN=svc", KOFRA_LDAP_BIND_PASSWORD: secret("bind") };
    expect((await new Agent(app).req("PUT", URL_, { values: base }, t)).statusCode).toBe(200);
    // Same server: the saved password is used.
    await new Agent(app).req("POST", `${URL_}/test/ldap`, { values: { ...base, KOFRA_LDAP_BIND_PASSWORD: blank() } }, t);
    expect(bound?.bindPassword).toBe(secret("bind"));
    // Another server: refused without contacting it, both for a test and for saving.
    bound = undefined;
    const test = await new Agent(app).req("POST", `${URL_}/test/ldap`, { values: { ...base, KOFRA_LDAP_URL: "ldap://evil.example", KOFRA_LDAP_BIND_PASSWORD: blank() } }, t);
    expect(test.json()).toMatchObject({ ok: false });
    expect(test.json().message).toMatch(/Enter this again/);
    expect(bound).toBeUndefined();
    const save = await new Agent(app).req("PUT", URL_, { values: { ...base, KOFRA_LDAP_URL: "ldap://evil.example", KOFRA_LDAP_BIND_PASSWORD: blank() } }, t);
    expect(save.statusCode).toBe(422);
    expect(JSON.stringify(save.json())).toContain("KOFRA_LDAP_BIND_PASSWORD");
    // Typed again, it's fine.
    expect((await new Agent(app).req("PUT", URL_, { values: { ...base, KOFRA_LDAP_URL: "ldaps://dc2.corp" } }, t)).statusCode).toBe(200);
  });

  it("the directory test takes a test sign-in, never saves it, and keeps the service password out of direct mode", async () => {
    const seen: Array<{ cfg: LdapConfig; test?: { username?: string; password?: string } }> = [];
    const { app } = await freshApp({}, { settingsProbes: probes({ ldap: async (cfg, test) => { seen.push({ cfg, test }); return "ok"; } }) });
    const t = { "x-setup-token": TOKEN };
    const values = { KOFRA_LDAP_URL: "ldap://dc.corp.example.com:3268", KOFRA_LDAP_MODE: "direct", KOFRA_LDAP_BIND_TEMPLATE: "{{username}}@corp.example.com", KOFRA_LDAP_BIND_DN: "CN=svc", KOFRA_LDAP_BIND_PASSWORD: secret("bind") };
    expect((await new Agent(app).req("PUT", URL_, { values }, t)).statusCode).toBe(200);
    const res = await new Agent(app).req("POST", `${URL_}/test/ldap`, { values: { ...values, KOFRA_LDAP_BIND_PASSWORD: blank() }, testUsername: "jdoe", testPassword: secret("test") }, t);
    expect(res.json()).toEqual({ ok: true, message: "ok" });
    expect(seen[0]!.test).toEqual({ username: "jdoe", password: secret("test") });
    expect(seen[0]!.cfg).toMatchObject({ mode: "direct", bindTemplate: "{{username}}@corp.example.com", baseDn: "" });
    expect(seen[0]!.cfg.bindPassword).toBeUndefined();
    const snap = (await new Agent(app).req("GET", URL_, undefined, t)).json();
    expect(JSON.stringify(snap)).not.toContain(secret("test"));
    // Half a test sign-in is refused without contacting the directory.
    const half = await new Agent(app).req("POST", `${URL_}/test/ldap`, { values, testUsername: "jdoe" }, t);
    expect(half.json().ok).toBe(false);
    expect(seen).toHaveLength(1);
  });

  it("checks the directory settings that only work together", () => {
    expect(validate({ KOFRA_LDAP_URL: "ldap://dc", KOFRA_LDAP_MODE: "direct" }).KOFRA_LDAP_BIND_TEMPLATE).toMatch(/Needed/);
    expect(validate({ KOFRA_LDAP_URL: "ldap://dc", KOFRA_LDAP_MODE: "direct", KOFRA_LDAP_BIND_TEMPLATE: "jdoe@corp" }).KOFRA_LDAP_BIND_TEMPLATE).toMatch(/Include/);
    expect(validate({ KOFRA_LDAP_URL: "ldap://dc", KOFRA_LDAP_MODE: "sideways" }).KOFRA_LDAP_MODE).toBeTruthy();
    expect(validate({ KOFRA_LDAP_URL: "ldaps://dc:3269", KOFRA_LDAP_STARTTLS: "true" }).KOFRA_LDAP_STARTTLS).toBeTruthy();
    expect(validate({ KOFRA_LDAP_URL: "ldap://dc:70000" }).KOFRA_LDAP_URL).toBeTruthy();
    expect(validate({ KOFRA_LDAP_URL: "ldap://dc", KOFRA_LDAP_CA_FILE: "/no/such/ca.pem" }).KOFRA_LDAP_CA_FILE).toBeTruthy();
    // No base DN is fine now: it is read from the directory.
    expect(validate({ KOFRA_LDAP_URL: "ldap://dc.corp.example.com:3268", KOFRA_LDAP_MODE: "direct", KOFRA_LDAP_BIND_TEMPLATE: "{{upn}}", KOFRA_LDAP_DEFAULT_DOMAIN: "corp.example.com" })).toEqual({});
  });

  it("reports a failure in plain words instead of an error page", async () => {
    const { app } = await freshApp({}, { settingsProbes: probes({ oidc: async () => { throw new Error("The provider answered 404."); }, ldap: async () => { throw new Error("connect ECONNREFUSED"); } }) });
    const t = { "x-setup-token": TOKEN };
    expect((await new Agent(app).req("POST", `${URL_}/test/oidc`, { values: { KOFRA_OIDC_ISSUER: "https://id.example.com" } }, t)).json()).toEqual({ ok: false, message: "The provider answered 404." });
    const ldap = await new Agent(app).req("POST", `${URL_}/test/ldap`, { values: { KOFRA_LDAP_URL: "ldap://dc", KOFRA_LDAP_BASE_DN: "DC=x" } }, t);
    expect(ldap.statusCode).toBe(200);
    expect(ldap.json()).toEqual({ ok: false, message: "connect ECONNREFUSED" });
    const noTemplate = (await new Agent(app).req("POST", `${URL_}/test/ldap`, { values: { KOFRA_LDAP_URL: "ldap://dc", KOFRA_LDAP_MODE: "direct" } }, t)).json();
    expect(noTemplate).toMatchObject({ ok: false, message: expect.stringMatching(/Needed in direct mode/) });
    expect((await new Agent(app).req("POST", `${URL_}/test/nothing`, { values: {} }, t)).statusCode).toBe(404);
  });

  it("the real OIDC check reads the provider's configuration", async () => {
    const doc = { issuer: "https://id.example.com", authorization_endpoint: "https://id.example.com/a", token_endpoint: "https://id.example.com/t", jwks_uri: "https://id.example.com/k" };
    const calls: string[] = [];
    const fetchFake = (async (u: string) => { calls.push(String(u)); return String(u).startsWith("https://id.example.com/") ? new Response(JSON.stringify(doc)) : new Response("no", { status: 404 }); }) as typeof fetch;
    const { app } = await freshApp({}, { fetch: fetchFake });
    const t = { "x-setup-token": TOKEN };
    const ok = await new Agent(app).req("POST", `${URL_}/test/oidc`, { values: { KOFRA_OIDC_ISSUER: "https://id.example.com/" } }, t);
    expect(ok.json().ok).toBe(true);
    expect(calls).toEqual(["https://id.example.com/.well-known/openid-configuration"]);
    const wrong = await new Agent(app).req("POST", `${URL_}/test/oidc`, { values: { KOFRA_OIDC_ISSUER: "https://other.example.com" } }, t);
    expect(wrong.json()).toMatchObject({ ok: false });
    expect(wrong.json().message).toMatch(/404/);
  });

  it("the real database check fails clearly when nothing is listening", async () => {
    const { app } = await freshApp();
    const res = await new Agent(app).req("POST", `${URL_}/test/database`, { values: { DATABASE_URL: `postgres://u:${secret("db")}@127.0.0.1:1/k` } }, { "x-setup-token": TOKEN });
    expect(res.json().ok).toBe(false);
    expect(res.json().message).toMatch(/nothing is listening/);
  });
});

describe("settings console: restart", () => {
  it("won't restart an install that has no service manager", async () => {
    const { app } = await freshApp({ installMethod: "manual" });
    const res = await new Agent(app).req("POST", `${URL_}/restart`, {}, { "x-setup-token": TOKEN });
    expect(res.statusCode).toBe(409);
    expect(res.json().detail).toMatch(/systemctl/);
  });

  it("restarts a service install after answering", async () => {
    let restarted = false;
    const { app } = await freshApp({ installMethod: "deb" }, { restart: () => { restarted = true; } });
    const res = await new Agent(app).req("POST", `${URL_}/restart`, {}, { "x-setup-token": TOKEN });
    expect(res.statusCode).toBe(202);
    expect(restarted).toBe(false);
    await new Promise((r) => setTimeout(r, 900));
    expect(restarted).toBe(true);
  });
});

describe("web files", () => {
  it("are re-sent only when they changed", async () => {
    const { app } = await freshApp();
    const first = await app.inject({ method: "GET", url: "/assets/ui.js" });
    expect(first.statusCode).toBe(200);
    expect(first.headers["cache-control"]).toBe("no-cache");
    const etag = first.headers.etag as string;
    expect(etag).toBeTruthy();
    const again = await app.inject({ method: "GET", url: "/assets/ui.js", headers: { "if-none-match": etag } });
    expect(again.statusCode).toBe(304);
    expect(again.body).toBe("");
    expect((await app.inject({ method: "GET", url: "/assets/ui.js", headers: { "if-none-match": 'W/"nope"' } })).statusCode).toBe(200);
  });
});
