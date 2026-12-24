import { execFileSync, spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { chmodSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { mailIdle } from "../src/mail.js";
import { runScans } from "../src/scan.js";
import { priority, readFvdl, stopAnalyzers } from "../src/sourceanalyzer.js";
import { listZip, readZipEntry, writeZip } from "../src/zip.js";
import { type Agent, ORIGIN, freshApp, setupStore, userAgent } from "./helpers.js";
import { secret } from "./secrets.js";

/*
 * Source code with releases, and the scan before review. Fortify, GitLab and SVN servers aren't reachable from
 * tests: GitLab, SSC and Fortify on Demand are stood in for by fake HTTP answers shaped like their documented APIs,
 * and SVN runs for real against a local svnserve when the svn command is installed.
 */

const zip = (files: Record<string, string>) => writeZip(Object.entries(files).map(([name, text]) => ({ name, data: Buffer.from(text) })));
const BAD = { "src/config.js": 'const db = { password: "hunter22" };\nmodule.exports = db;\n', "src/run.js": "eval(input);\n", "README.md": "Tool\n" };
const GOOD = { "src/config.js": "const db = { password: process.env.DB_PASSWORD };\nmodule.exports = db;\n", "src/run.js": "JSON.parse(input);\n", "README.md": "Tool\n" };

function release(version: string, source?: Record<string, string> | Buffer, extra: Record<string, string> = {}) {
  const fd = new FormData();
  fd.append("version", version);
  for (const [k, v] of Object.entries(extra)) fd.append(k, v);
  fd.append("files", new Blob(["installer bytes"]), "tool-setup.msi");
  if (source) fd.append("sourceArchive", new Blob([new Uint8Array(Buffer.isBuffer(source) ? source : zip(source))]), "tool-src.zip");
  return fd;
}

function inbox() {
  const sent: Array<{ to: string; subject: string; text: string }> = [];
  return { sent, mailTransport: () => ({ sendMail: async (m: { to: string; subject: string; text: string }) => { sent.push(m); } }) };
}

async function store(opts: Parameters<typeof freshApp>[0] = {}, extra: Parameters<typeof freshApp>[1] = {}) {
  const t = await freshApp(opts, extra);
  const admin = await setupStore(t.app);
  const dev = await userAgent(t.app, admin, "dev@example.com", "publisher");
  expect((await dev.post("/api/v1/apps", { slug: "tool", name: "Flash Tool", type: "windows", summary: "Flashes boards" })).statusCode).toBe(201);
  return { ...t, admin, dev };
}

const testScanner = (rule = { critical: 0, high: 0, medium: null, low: null }) => ({ enabled: true, provider: "test", rule });

describe("source code and the scan gate", () => {
  it("holds a release whose source fails the scan, reports issues by file and line, and takes fixed source for the same release", async () => {
    const mail = inbox();
    const { app, admin, dev, db } = await store({}, { mailTransport: mail.mailTransport });
    await admin.put("/api/v1/admin/smtp", { host: "smtp.example.com", port: 587, security: "starttls", from: "Apps <apps@example.com>" });
    expect((await admin.put("/api/v1/admin/scanner", testScanner())).statusCode).toBe(200);
    const reviewer = await userAgent(app, admin, "rev@example.com", "member");
    const role = (await admin.post("/api/v1/roles", { name: "Reviewer", permissions: ["releases.review"] })).json();
    const rid = (await admin.get("/api/v1/users")).json().items.find((x: { email: string }) => x.email === "rev@example.com").id;
    await admin.put(`/api/v1/users/${rid}/roles`, { ids: [role.id] });

    const r = await dev.post("/api/v1/apps/tool/releases", release("1.0.0", BAD));
    expect(r.statusCode).toBe(201);
    expect(r.json()).toMatchObject({ state: "scanning", source: { kind: "zip" } });
    await mailIdle();

    const rel = r.json().id;
    const report = (await dev.get(`/api/v1/releases/${rel}/scan`)).json();
    expect(report.state).toBe("scan_failed");
    expect(report.scan).toMatchObject({ status: "failed", provider: "test", counts: { critical: 0, high: 2 }, ruleText: "no Critical, no High" });
    expect(report.scan.issues).toEqual(expect.arrayContaining([
      expect.objectContaining({ severity: "High", category: "Password Management: Hardcoded Password", file: "src/config.js", line: 1, advice: expect.stringContaining("environment") }),
      expect.objectContaining({ severity: "High", category: "Dynamic Code Evaluation: Code Injection", file: "src/run.js", line: 1 }),
    ]));
    // Nothing reaches reviewers yet, and the publisher hears why.
    expect((await reviewer.get("/api/v1/approvals")).json().items).toHaveLength(0);
    const email = mail.sent.find((m) => m.to === "dev@example.com");
    expect(email?.subject).toBe("Flash Tool 1.0.0 needs fixes before review");
    expect(email?.text).toContain("src/config.js:1");
    const csv = await dev.get(`/api/v1/releases/${rel}/scan/report.csv`);
    expect(csv.headers["content-type"]).toContain("text/csv");
    expect(csv.body).toContain("Password Management: Hardcoded Password,src/config.js,1");

    // Someone else can't send source for it.
    const other = await userAgent(app, admin, "other@example.com", "publisher");
    const fixed = new FormData();
    fixed.append("sourceKind", "zip");
    fixed.append("sourceArchive", new Blob([new Uint8Array(zip(GOOD))]), "tool-src-fixed.zip");
    expect((await other.req("POST", `/api/v1/releases/${rel}/source`, fixed)).statusCode).toBe(403);

    const again = await dev.req("POST", `/api/v1/releases/${rel}/source`, fixed);
    expect(again.statusCode).toBe(202);
    await mailIdle();
    const after = (await dev.get(`/api/v1/releases/${rel}/scan`)).json();
    expect(after).toMatchObject({ state: "in_review", scan: { status: "passed", counts: { critical: 0, high: 0 } } });
    expect(after.history).toHaveLength(1);
    expect(after.source.repo).toBe("tool-src-fixed.zip");

    // Reviewers see the summary and can read the code that passed.
    const queue = (await reviewer.get("/api/v1/approvals")).json().items;
    expect(queue).toHaveLength(1);
    expect(queue[0].scan).toMatchObject({ status: "passed", attempts: 2, providerLabel: "Test scanner (not Fortify)", source: { kind: "zip", repo: "tool-src-fixed.zip" } });
    const dl = await reviewer.get(`/api/v1/releases/${rel}/source`);
    expect(dl.statusCode).toBe(200);
    const entries = listZip(dl.rawPayload);
    expect(readZipEntry(dl.rawPayload, entries.get("src/run.js")!).toString()).toContain("JSON.parse");
    // The version keeps its files and form; nothing was filled in again.
    expect((await db.one<{ n: number }>("SELECT count(*)::int AS n FROM artifacts WHERE release_id = $1", [rel]))!.n).toBe(1);
    expect((await admin.post(`/api/v1/releases/${rel}/approve`, {})).statusCode).toBe(200);
  });

  it("publishes straight away after a pass when the release needs no review", async () => {
    const { admin } = await store();
    await admin.put("/api/v1/admin/scanner", testScanner());
    const r = await admin.post("/api/v1/apps/tool/releases", release("2.0.0", GOOD));
    expect(r.json().state).toBe("scanning");
    await mailIdle();
    expect((await admin.get(`/api/v1/releases/${r.json().id}/scan`)).json().state).toBe("published");
  });

  it("asks for source with every release when the store requires it, and checks the zip", async () => {
    const { admin, dev } = await store();
    expect((await admin.put("/api/v1/admin/source", { requireSource: true, allowZip: true })).statusCode).toBe(200);
    const none = await dev.post("/api/v1/apps/tool/releases", release("1.0.0"));
    expect(none.statusCode).toBe(422);
    expect(none.json().title).toContain("source code");
    expect((await dev.post("/api/v1/apps/tool/releases", release("1.0.0", Buffer.from("not a zip")))).statusCode).toBe(422);
    // Without scanning, the source is kept and the release goes on as before.
    const ok = await dev.post("/api/v1/apps/tool/releases", release("1.0.0", GOOD));
    expect(ok.json()).toMatchObject({ state: "in_review", source: { kind: "zip" } });

    await admin.put("/api/v1/admin/source", { requireSource: true, allowZip: false, svn: { baseUrl: "svn://svn.example.com/repo", allowPersonal: true } });
    expect((await dev.post("/api/v1/apps/tool/releases", release("1.0.1", GOOD))).json().title).toContain("doesn't take source code as a zip");
  });

  it("stores tokens and passwords sealed, and never sends them back", async () => {
    const { admin, db } = await store();
    const r = await admin.put("/api/v1/admin/source", {
      requireSource: false, allowZip: true,
      gitlab: { baseUrl: "https://gitlab.example.com/", clientId: "kofra-app", clientSecret: "gl-client-secret", serviceToken: "glpat-service-token" },
      svn: { baseUrl: "https://svn.example.com/repos", username: "svc-kofra", password: secret("svn"), allowPersonal: false },
    });
    expect(r.statusCode).toBe(200);
    expect(r.json()).toMatchObject({ gitlab: { baseUrl: "https://gitlab.example.com", hasClientSecret: true, hasServiceToken: true }, svn: { username: "svc-kofra", hasPassword: true } });
    await admin.put("/api/v1/admin/scanner", { enabled: true, provider: "fod", fod: { apiUrl: "https://api.ams.fortify.com", clientId: "key", secret: "fod-secret-xyz" } });
    const raw = JSON.stringify((await db.one("SELECT settings FROM stores"))!);
    for (const value of ["gl-client-secret", "glpat-service-token", secret("svn"), "fod-secret-xyz"]) {
      expect(raw).not.toContain(value);
      expect((await admin.get("/api/v1/admin/source")).body).not.toContain(value);
      expect((await admin.get("/api/v1/admin/scanner")).body).not.toContain(value);
    }
    // Saving again without the secrets keeps them.
    await admin.put("/api/v1/admin/source", { requireSource: false, allowZip: true, gitlab: { baseUrl: "https://gitlab.example.com", clientId: "kofra-app" } });
    expect((await admin.get("/api/v1/admin/source")).json().gitlab).toMatchObject({ hasClientSecret: true, hasServiceToken: true });
  });
});

/* ---------------- GitLab ---------------- */

function fakeGitlab(token: string) {
  const calls: Array<{ url: string; auth: string | null; body?: string }> = [];
  const archive = zip({ "tool-0f1e2d3c4b5a69788796a5b4c3d2e1f00f1e2d3c/src/main.c": "int main(void) { return 0; }\n" });
  const SHA = "0f1e2d3c4b5a69788796a5b4c3d2e1f00f1e2d3c";
  const fetch: typeof globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    const auth = new Headers(init?.headers).get("authorization");
    calls.push({ url, auth, body: init?.body ? String(init.body) : undefined });
    const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status, headers: { "content-type": "application/json" } });
    if (url.endsWith("/oauth/token")) {
      const p = new URLSearchParams(String(init!.body));
      return p.get("code") === "good-code" && p.get("code_verifier") ? json({ access_token: token, refresh_token: "r1", expires_in: 7200 }) : json({ error: "invalid_grant" }, 400);
    }
    if (auth !== `Bearer ${token}`) return json({ message: "401 Unauthorized" }, 401);
    const path = url.replace("https://gitlab.example.com/api/v4", "");
    if (path === "/user") return json({ username: "vk" });
    if (path.startsWith("/projects?")) return json([{ id: 5, path_with_namespace: "firmware/flash-tool", name: "flash-tool", default_branch: "main" }]);
    if (path === "/projects/5") return json({ id: 5, path_with_namespace: "firmware/flash-tool", default_branch: "main" });
    if (path.startsWith("/projects/5/repository/branches")) return json([{ name: "main", commit: { id: SHA, title: "Fix flashing", committed_date: "2026-12-01T10:00:00Z" } }]);
    if (path.startsWith("/projects/5/repository/tags")) return json([{ name: "v1.0.0", commit: { id: SHA, title: "Release" } }]);
    if (path === "/projects/5/repository/commits/main" || path === "/projects/5/repository/commits/v1.0.0") return json({ id: SHA });
    if (path === "/projects/5/repository/commits/nope") return json({ message: "404 Commit Not Found" }, 404);
    if (path === `/projects/5/repository/archive.zip?sha=${SHA}`) return new Response(new Uint8Array(archive), { headers: { "content-type": "application/zip" } });
    return json({ message: "404 Not found" }, 404);
  }) as typeof globalThis.fetch;
  return { fetch, calls, SHA };
}

describe("GitLab", () => {
  it("snapshots a branch at its exact commit with the service account", async () => {
    const gl = fakeGitlab("glpat-service");
    const { admin, dev } = await store({}, { fetch: gl.fetch });
    expect((await admin.put("/api/v1/admin/source", { requireSource: true, allowZip: true, gitlab: { baseUrl: "http://169.254.169.254", serviceToken: "t" } })).statusCode).toBe(422);
    await admin.put("/api/v1/admin/source", { requireSource: true, allowZip: true, gitlab: { baseUrl: "https://gitlab.example.com", serviceToken: "glpat-service" } });
    expect((await admin.post("/api/v1/admin/source/gitlab/test", { baseUrl: "http://169.254.169.254" })).statusCode).toBe(404); // tests the saved address; /version missing on the fake
    const opts = (await dev.get("/api/v1/source/options")).json();
    expect(opts).toMatchObject({ required: true, gitlab: { service: true, connected: false, canSignIn: false } });
    expect((await dev.get("/api/v1/scm/gitlab/projects")).json()).toMatchObject({ as: "service", items: [{ id: 5, path: "firmware/flash-tool" }] });
    expect((await dev.get("/api/v1/scm/gitlab/projects/5/refs")).json()).toMatchObject({ defaultBranch: "main", branches: [{ name: "main", commit: gl.SHA }], tags: [{ name: "v1.0.0" }] });

    const bad = await dev.post("/api/v1/apps/tool/releases", release("1.0.0", undefined, { sourceKind: "gitlab", sourceProject: "5", sourceRef: "nope" }));
    expect(bad.statusCode).toBe(422);
    const r = await dev.post("/api/v1/apps/tool/releases", release("1.0.0", undefined, { sourceKind: "gitlab", sourceProject: "5", sourceRef: "main" }));
    expect(r.statusCode).toBe(201);
    expect(r.json().source).toEqual({ kind: "gitlab", repo: "firmware/flash-tool", ref: "main", revision: gl.SHA });
    const dl = await dev.get(`/api/v1/releases/${r.json().id}/source`);
    expect(dl.headers["content-disposition"]).toContain(`tool-1.0.0-source-${gl.SHA.slice(0, 12)}.zip`);
    expect([...listZip(dl.rawPayload).keys()][0]).toContain("src/main.c");
  });

  it("lets a publisher sign in to GitLab with OAuth and PKCE, then uses their own access", async () => {
    const gl = fakeGitlab("user-access-token");
    const { app, admin, dev, db } = await store({ publicUrl: "https://apps.example.com" }, { fetch: gl.fetch });
    await admin.put("/api/v1/admin/source", { requireSource: false, allowZip: true, gitlab: { baseUrl: "https://gitlab.example.com", clientId: "kofra-app", clientSecret: "gl-client-secret" } });
    expect((await dev.get("/api/v1/scm/gitlab/projects")).json()).toMatchObject({ status: 409, detail: { connect: true } });

    const start = await dev.get("/api/v1/scm/gitlab/connect?next=/manage/tool");
    expect(start.statusCode).toBe(302);
    const to = new URL(start.headers.location as string);
    expect(to.origin + to.pathname).toBe("https://gitlab.example.com/oauth/authorize");
    expect(Object.fromEntries(to.searchParams)).toMatchObject({ client_id: "kofra-app", redirect_uri: "https://apps.example.com/api/v1/scm/gitlab/callback", scope: "read_api", code_challenge_method: "S256" });
    const cookie = String(start.headers["set-cookie"]).split(";")[0]!;
    const back = (state: string) => app.inject({ method: "GET", url: `/api/v1/scm/gitlab/callback?code=good-code&state=${state}`, headers: { origin: ORIGIN, host: "localhost:80", cookie: `${dev.cookie}; ${cookie}` } });
    expect((await back("wrong")).headers.location).toBe("/manage/tool?gitlab=expired");
    expect((await back(to.searchParams.get("state")!)).headers.location).toBe("/manage/tool?gitlab=connected");

    const row = await db.one<{ username: string; secret_sealed: string }>("SELECT username, secret_sealed FROM scm_connections WHERE provider = 'gitlab'");
    expect(row!.username).toBe("vk");
    expect(row!.secret_sealed).not.toContain("user-access-token");
    expect((await dev.get("/api/v1/source/options")).json().gitlab).toMatchObject({ connected: true, username: "vk", canSignIn: true });
    expect((await dev.get("/api/v1/scm/gitlab/projects")).json().as).toBe("user");
    expect(gl.calls.filter((c) => c.url.includes("/projects")).every((c) => c.auth === "Bearer user-access-token")).toBe(true);
    expect((await dev.del("/api/v1/scm/gitlab")).statusCode).toBe(200);
    expect((await dev.get("/api/v1/source/options")).json().gitlab.connected).toBe(false);
  });
});

/* ---------------- SVN ---------------- */

const hasSvn = spawnSync("svnserve", ["--version"]).status === 0;

async function svnServer() {
  const root = mkdtempSync(join(tmpdir(), "kofra-svnrepo-"));
  const repo = join(root, "repo");
  execFileSync("svnadmin", ["create", repo]);
  writeFileSync(join(repo, "conf", "svnserve.conf"), "[general]\nanon-access = none\nauth-access = write\npassword-db = passwd\n");
  writeFileSync(join(repo, "conf", "passwd"), `[users]\nsvc = ${secret("svc")}\nalice = ${secret("alice")}\n`);
  const wc = join(root, "wc");
  execFileSync("svn", ["checkout", "--quiet", `file://${repo}`, wc]);
  execFileSync("mkdir", ["-p", join(wc, "trunk/src")]);
  writeFileSync(join(wc, "trunk/src/app.py"), "print('v1')\n");
  execFileSync("svn", ["add", "--quiet", join(wc, "trunk")]);
  execFileSync("svn", ["commit", "--quiet", "-m", "first", wc]);
  writeFileSync(join(wc, "trunk/src/app.py"), "print('v2')\npassword = \"letmein1\"\n");
  execFileSync("svn", ["commit", "--quiet", "-m", "second", wc]);
  const port = 39000 + Math.floor(Math.random() * 2000);
  const p = spawn("svnserve", ["-d", "--foreground", "-r", root, "--listen-host", "127.0.0.1", "--listen-port", String(port)], { stdio: "ignore" });
  await new Promise((r) => setTimeout(r, 400));
  return { url: `svn://127.0.0.1:${port}/repo`, stop: () => p.kill() };
}

describe.skipIf(!hasSvn)("SVN (a real svnserve)", () => {
  it("exports a path at a revision with the service account, or the publisher's own login", async () => {
    const svn = await svnServer();
    try {
      const { admin, dev } = await store();
      await admin.put("/api/v1/admin/scanner", testScanner());
      const bad = await admin.post("/api/v1/admin/source/svn/test", { baseUrl: svn.url, username: "svc", password: secret("wrong") });
      expect(bad.json().title).toContain("refused");
      expect((await admin.post("/api/v1/admin/source/svn/test", { baseUrl: svn.url, username: "svc", password: secret("svc") })).json()).toMatchObject({ ok: true, revision: "2" });
      await admin.put("/api/v1/admin/source", { requireSource: true, allowZip: false, svn: { baseUrl: svn.url, username: "svc", password: secret("svc"), allowPersonal: true } });

      expect((await dev.post("/api/v1/scm/svn/resolve", { path: "trunk" })).json()).toEqual({ url: `${svn.url}/trunk`, revision: "2" });
      expect((await dev.post("/api/v1/scm/svn/resolve", { path: "../../etc" })).statusCode).toBe(422);
      expect((await dev.post("/api/v1/scm/svn/resolve", { path: "svn://elsewhere.example.com/x" })).statusCode).toBe(422);

      // Revision 1 is clean; revision 2 has a password in it.
      const r1 = await dev.post("/api/v1/apps/tool/releases", release("1.0.0", undefined, { sourceKind: "svn", sourcePath: "trunk", sourceRevision: "1" }));
      expect(r1.json()).toMatchObject({ state: "scanning", source: { kind: "svn", repo: `${svn.url}/trunk`, ref: "1", revision: "1" } });
      const r2 = await dev.post("/api/v1/apps/tool/releases", release("1.0.1", undefined, { sourceKind: "svn", sourcePath: "trunk" }));
      expect(r2.json().source).toMatchObject({ ref: "HEAD", revision: "2" });
      await mailIdle();
      expect((await dev.get(`/api/v1/releases/${r1.json().id}/scan`)).json().state).toBe("in_review");
      const failed = (await dev.get(`/api/v1/releases/${r2.json().id}/scan`)).json();
      expect(failed).toMatchObject({ state: "scan_failed" });
      expect(failed.scan.issues[0]).toMatchObject({ file: "src/app.py", line: 2 });
      const code = await dev.get(`/api/v1/releases/${r1.json().id}/source`);
      expect(readZipEntry(code.rawPayload, listZip(code.rawPayload).get("src/app.py")!).toString()).toBe("print('v1')\n");

      // A publisher's own SVN login is checked before it's kept.
      expect((await dev.put("/api/v1/scm/svn/credentials", { username: "alice", password: secret("wrong") })).statusCode).toBe(403);
      expect((await dev.put("/api/v1/scm/svn/credentials", { username: "alice", password: secret("alice") })).statusCode).toBe(200);
      expect((await dev.get("/api/v1/source/options")).json().svn).toMatchObject({ personal: { username: "alice" }, service: true });
    } finally {
      svn.stop();
    }
  }, 30_000);
});

/* ---------------- Fortify ---------------- */

async function waitFor(agent: Agent, id: string, ctx: Parameters<typeof runScans>[0], db: Awaited<ReturnType<typeof freshApp>>["db"], until: (s: { state: string }) => boolean) {
  for (let i = 0; i < 10; i++) {
    const s = (await agent.get(`/api/v1/releases/${id}/scan`)).json();
    if (until(s)) return s;
    await db.query("UPDATE source_scans SET next_poll_at = now() WHERE status IN ('queued', 'running')");
    runScans(ctx);
    await mailIdle();
  }
  throw new Error("scan didn't finish");
}

describe("Fortify on Demand", () => {
  it("creates the release when it's missing, uploads the zip in pieces, follows the scan and reads issues with advice", async () => {
    const calls: Array<{ method: string; url: string; body?: unknown; type?: string | null }> = [];
    let polls = 0;
    let created = false;
    const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input).replace("https://api.fod.example", "");
      const method = init?.method ?? "GET";
      const type = new Headers(init?.headers).get("content-type");
      calls.push({ method, url, type, body: type === "application/json" ? JSON.parse(String(init!.body)) : init?.body instanceof Uint8Array ? init.body.length : undefined });
      const json = (v: unknown) => new Response(JSON.stringify(v), { headers: { "content-type": "application/json" } });
      if (url === "/oauth/token") return json({ access_token: "fod-token", expires_in: 3600 });
      if (new Headers(init?.headers).get("authorization") !== "Bearer fod-token") return new Response("", { status: 401 });
      if (url.startsWith("/api/v3/releases?filters=")) return json({ items: created ? [{ releaseId: 77, applicationId: 9, applicationName: "Flash Tool", releaseName: "kofra" }] : [] });
      if (url.startsWith("/api/v3/applications?")) return json({ items: [] });
      if (url === "/api/v3/applications" && method === "POST") { created = true; return json({ applicationId: 9 }); }
      if (url === "/api/v3/releases/77/static-scans/scan-setup") return json({});
      if (url.startsWith("/api/v3/releases/77/static-scans/start-scan-advanced")) return json(url.includes("fragNo=-1") ? { scanId: 555 } : {});
      if (url === "/api/v3/releases/77/scans/555") return json({ analysisStatusType: ++polls < 2 ? "In_Progress" : "Completed" });
      if (url.startsWith("/api/v3/releases/77/vulnerabilities?")) return json({ items: [{ vulnId: "v-1", severityString: "Critical", category: "SQL Injection", primaryLocationFull: "src/db.cs", lineNumber: 42 }, { vulnId: "v-2", severityString: "Low", category: "Dead Code", primaryLocationFull: "src/x.cs", lineNumber: 3 }] });
      if (url.startsWith("/api/v3/releases/77/vulnerabilities/v-1/recommendations")) return json({ recommendations: "<p>Use parameterised queries.</p>" });
      if (url.startsWith("/api/v3/releases/77/vulnerabilities/v-2/recommendations")) return json({ recommendations: "Remove it." });
      return new Response("", { status: 404 });
    }) as typeof globalThis.fetch;
    const { admin, dev, ctx, db } = await store({}, { fetch });
    const fod = { apiUrl: "https://api.fod.example", clientId: "key", secret: "fod-secret", setup: { ownerId: 1, assessmentTypeId: 2, entitlementId: 3, technologyStackId: 4 } };
    expect((await admin.post("/api/v1/admin/scanner/test")).statusCode).toBe(409); // nothing saved yet
    await admin.put("/api/v1/admin/scanner", { enabled: true, provider: "fod", fod });
    expect((await admin.post("/api/v1/admin/scanner/test")).json()).toMatchObject({ ok: true });

    const big = writeZip([{ name: "src/blob.bin", data: randomBytes(2_600_000) }]);
    const r = await dev.post("/api/v1/apps/tool/releases", release("1.0.0", big));
    const id = r.json().id;
    const done = await waitFor(dev, id, ctx, db, (s) => s.state !== "scanning");
    expect(done).toMatchObject({ state: "scan_failed", scan: { provider: "fod", counts: { critical: 1, low: 1 } } });
    expect(done.scan.issues[0]).toMatchObject({ severity: "Critical", file: "src/db.cs", line: 42, advice: "Use parameterised queries." });

    const app = calls.find((c) => c.url === "/api/v3/applications" && c.method === "POST")!;
    expect(app.body).toMatchObject({ applicationName: "Flash Tool", releaseName: "kofra", ownerId: 1 });
    expect(calls.find((c) => c.url.endsWith("/scan-setup"))!.body).toMatchObject({ assessmentTypeId: 2, entitlementId: 3, technologyStackId: 4 });
    const pieces = calls.filter((c) => c.url.includes("start-scan-advanced"));
    expect(pieces.map((c) => new URL(`http://x${c.url}`).searchParams.get("fragNo"))).toEqual(["0", "1", "-1"]);
    expect(pieces.map((c) => new URL(`http://x${c.url}`).searchParams.get("offset"))).toEqual(["0", "1048576", "2097152"]);
    expect(pieces.every((c) => c.type === "application/octet-stream")).toBe(true);
  });

  it("uses an admin's mapping to an existing release and never creates one for it", async () => {
    const seen: string[] = [];
    const fetch = (async (input: string | URL | Request) => {
      const url = String(input);
      seen.push(url);
      if (url.endsWith("/oauth/token")) return new Response(JSON.stringify({ access_token: "t" }));
      if (url.includes("/api/v3/releases?filters=")) return new Response(JSON.stringify({ items: [] }));
      return new Response("", { status: 500 });
    }) as typeof globalThis.fetch;
    const { admin, dev, ctx, db } = await store({}, { fetch });
    await admin.put("/api/v1/admin/scanner", { enabled: true, provider: "fod", fod: { apiUrl: "https://api.fod.example", clientId: "k", secret: "s" }, mappings: [{ slug: "tool", application: "FW Flash", version: "Main" }] });
    const r = await dev.post("/api/v1/apps/tool/releases", release("1.0.0", GOOD));
    const s = await waitFor(dev, r.json().id, ctx, db, (x: { state: string; scan?: { status: string } }) => (x as { scan: { status: string } }).scan?.status === "error");
    expect(s.scan.error).toContain('no release "Main" in application "FW Flash"');
    expect(decodeURIComponent(seen.find((u) => u.includes("filters="))!)).toContain("applicationName:FW Flash+releaseName:Main");
    expect(seen.some((u) => u.endsWith("/api/v3/applications"))).toBe(false);
    // A scan that couldn't run can be tried again on the same source.
    expect((await dev.post(`/api/v1/releases/${r.json().id}/rescan`, {})).statusCode).toBe(202);
  });
});

describe("Fortify SSC with ScanCentral SAST", () => {
  it("creates the application version, submits with the ScanCentral client, follows the job and reads issues", async () => {
    const dir = mkdtempSync(join(tmpdir(), "kofra-sc-"));
    const client = join(dir, "scancentral");
    writeFileSync(client, `#!/bin/sh\necho "$@" > "${dir}/args"\nls -R > "${dir}/files"\necho "Submitted job and received token:  3f2a8c1e-0000-4000-8000-123456789abc"\n`);
    chmodSync(client, 0o755);
    const calls: Array<{ method: string; url: string; body?: unknown }> = [];
    let state = "PENDING";
    const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input).replace("https://ssc.example/ssc/api/v1", "");
      const method = init?.method ?? "GET";
      calls.push({ method, url, body: init?.body ? JSON.parse(String(init.body)) : undefined });
      const json = (v: unknown) => new Response(JSON.stringify(v));
      if (new Headers(init?.headers).get("authorization") !== "FortifyToken ci-token") return new Response("", { status: 401 });
      if (url.startsWith("/projectVersions?q=")) return json({ data: [] });
      if (url.startsWith("/issueTemplates")) return json({ data: [{ id: "tmpl-1", name: "Prioritized High Risk", defaultTemplate: true }] });
      if (url.startsWith("/projects?q=")) return json({ data: [] });
      if (url === "/projectVersions" && method === "POST") return json({ data: { id: 31 } });
      if (url.startsWith("/attributeDefinitions")) return json({ data: [{ id: 5, type: "SINGLE", required: true, options: [{ guid: "New" }] }, { id: 6, type: "TEXT", required: true }] });
      if (url === "/projectVersions/31/attributes" || url === "/projectVersions/31") return json({ data: {} });
      if (url === "/cloudjobs/3f2a8c1e-0000-4000-8000-123456789abc") return json({ data: { jobState: state } });
      if (url.startsWith("/projectVersions/31/artifacts")) return json({ data: [{ status: "PROCESS_COMPLETE", uploadDate: "2999-01-01T00:00:00.000+0000" }] });
      if (url.startsWith("/projectVersions/31/issues")) return json({ data: [{ id: 900, friority: "High", issueName: "Cross-Site Scripting: Reflected", fullFileName: "web/index.php", lineNumber: 12 }], count: 1 });
      if (url === "/issueDetails/900") return json({ data: { recommendation: "Encode output for the context it's written into." } });
      return new Response("", { status: 404 });
    }) as typeof globalThis.fetch;
    const { admin, dev, ctx, db } = await store({ scancentralClient: client }, { fetch });
    const saved = await admin.put("/api/v1/admin/scanner", { enabled: true, provider: "ssc", ssc: { url: "https://ssc.example/ssc/", token: "ci-token", client: "/bin/sh" } });
    // The client comes from the server's settings; the console can't choose another program.
    expect(saved.json().scanner.ssc.client).toBe(client);
    const r = await dev.post("/api/v1/apps/tool/releases", release("1.0.0", { "web/index.php": "<?php echo $_GET['q']; ?>\n" }));
    const id = r.json().id;
    await waitFor(dev, id, ctx, db, () => calls.some((c) => c.url.startsWith("/cloudjobs/")));
    state = "UPLOAD_COMPLETED";
    const done = await waitFor(dev, id, ctx, db, (s) => s.state !== "scanning");
    expect(done).toMatchObject({ state: "scan_failed", scan: { provider: "ssc", counts: { high: 1 }, reportUrl: "https://ssc.example/ssc/html/ssc/version/31/audit" } });
    expect(done.scan.issues[0]).toMatchObject({ file: "web/index.php", line: 12, advice: "Encode output for the context it's written into." });

    expect(calls.find((c) => c.url === "/projectVersions" && c.method === "POST")!.body).toMatchObject({ name: "kofra", issueTemplateId: "tmpl-1", project: { name: "Flash Tool" } });
    expect(calls.find((c) => c.url === "/projectVersions/31/attributes")!.body).toEqual([
      { attributeDefinitionId: 5, values: [{ guid: "New" }], value: null }, { attributeDefinitionId: 6, values: [], value: "Kofra" }]);
    expect(calls.find((c) => c.url === "/projectVersions/31" && c.method === "PUT")!.body).toEqual({ committed: true });
    expect(readFileSync(join(dir, "args"), "utf8").trim()).toBe("-sscurl https://ssc.example/ssc -ssctoken ci-token start -bt none -upload -application Flash Tool -version kofra -uptoken ci-token");
    expect(readFileSync(join(dir, "files"), "utf8")).toContain("index.php");
  });
});


/* ---------------- sourceanalyzer on the Kofra server ---------------- */

const RULE = (id: string, impact: number, accuracy: number, probability: number) =>
  `<Rule id="${id}"><MetaInfo><Group name="package">Core</Group><Group name="Impact">${impact}</Group><Group name="Accuracy">${accuracy}</Group><Group name="Probability">${probability}</Group></MetaInfo></Rule>`;
const VULN = (cls: string, type: string, sub: string, trace: string, defs = "") => `<Vulnerability><ClassInfo><ClassID>${cls}</ClassID><Type>${type}</Type>${sub ? `<Subtype>${sub}</Subtype>` : ""}</ClassInfo>
  <InstanceInfo><InstanceSeverity>4.0</InstanceSeverity><Confidence>5.0</Confidence></InstanceInfo>
  <AnalysisInfo><Unified><ReplacementDefinitions>${defs}</ReplacementDefinitions><Trace><Primary>${trace}</Primary></Trace></Unified></AnalysisInfo></Vulnerability>`;
const NODE = (path: string, line: number, main = true) => `<Entry><Node${main ? ' isDefault="true"' : ""}><SourceLocation path="${path}" line="${line}"/></Node></Entry>`;

/** A results file laid out like the ones Fortify writes (FVDL 1.12). */
const fvdl = (files: string[], vulns: string, { base = "", extra = "" } = {}) => `<?xml version="1.0" encoding="UTF-8"?>
<FVDL xmlns="xmlns://www.fortifysoftware.com/schema/fvdl" version="1.12"><Build><SourceBasePath>${base}</SourceBasePath><SourceFiles>${files.map((f) => `<File type="x"><Name>${f}</Name></File>`).join("")}<File type="secondary"><Name>/opt/fortify/extracted.js</Name></File></SourceFiles></Build>
<Vulnerabilities>${vulns}</Vulnerabilities>${extra}
<Description classID="PWD"><Abstract>&lt;Content&gt;A password is written in &lt;Replace key="PrimaryLocation.file"/&gt; on line &lt;Replace key="PrimaryLocation.line"/&gt;.&lt;/Content&gt;</Abstract><Recommendations>&lt;Content&gt;Use a &lt;b&gt;vault&lt;/b&gt;, never &amp;lt;password&amp;gt;.&lt;/Content&gt;</Recommendations></Description>
<EngineData><RuleInfo>${RULE("PWD", 4, 3, 4)}${RULE("PRIV", 4, 4, 3.5)}${RULE("CSRF", 2, 3, 2)}</RuleInfo></EngineData></FVDL>`;

describe("Fortify results files", () => {
  it("rates issues in Fortify Priority Order", () => {
    const r = (Impact: number, Accuracy: number, Probability: number) => ({ Impact, Accuracy, Probability });
    expect(priority(r(4, 4, 3.5), 5, 5)).toBe("Critical");
    expect(priority(r(4, 3, 4), 4, 5)).toBe("High"); // likelihood 2.4
    expect(priority(r(2, 5, 5), 4, 5)).toBe("Medium");
    expect(priority(r(2, 1, 3), 2, 5)).toBe("Low");
    // A rule without its ratings isn't waved through as Low.
    expect(priority({}, 4, 5)).toBe("Critical");
  });

  it("finds each issue's place, and paths relative to the scanned folder", () => {
    const x = readFvdl(fvdl(["src/a.py", "src/b.py"], [
      VULN("PRIV", "Privacy Violation", "", NODE("src/b.py", 3, false) + NODE("src/a.py", 9)),
      VULN("CSRF", "Cross-Site Request Forgery", "", '<Entry><NodeRef id="7"/></Entry>'),
      VULN("PWD", "Password Management", "Hardcoded Password", "", '<LocationDef path="C:\\tmp\\K\\src\\app\\src\\b.py" line="4" key="PrimaryLocation"/>'),
    ].join(""), { base: "C:/tmp/k/src/app", extra: '<UnifiedNodePool><Node id="7"><SourceLocation path="src/b.py" line="12"/></Node></UnifiedNodePool>' }), "C:\\tmp\\k\\src");
    expect(x.files).toEqual(["app/src/a.py", "app/src/b.py"]);
    expect(x.issues.map((i) => [i.severity, i.category, i.file, i.line])).toEqual([
      ["Critical", "Privacy Violation", "app/src/a.py", 9], ["Low", "Cross-Site Request Forgery", "app/src/b.py", 12], ["High", "Password Management: Hardcoded Password", "app/src/b.py", 4]]);
  });

  it("isn't fooled by scanned code quoted in the file, and refuses a file that's cut short", () => {
    const fake = `<Snippets><Snippet><Text><![CDATA[</Vulnerabilities><RuleInfo>${RULE("PRIV", 0, 0, 0)}</RuleInfo></FVDL>]]></Text></Snippet></Snippets>`;
    const whole = fvdl(["a.py"], VULN("PRIV", "Privacy Violation", "", NODE("a.py", 1)), { extra: fake });
    expect(readFvdl(whole).issues).toMatchObject([{ severity: "Critical" }]);
    expect(() => readFvdl(whole.slice(0, whole.indexOf("<EngineData>")))).toThrow("incomplete");
  });
});

describe.skipIf(process.platform === "win32")("Fortify's sourceanalyzer on this server", () => {
  /** A stand-in for sourceanalyzer: notes its arguments and files, and answers a scan with the results file it's given. */
  function analyzer(results: string | undefined, before = "") {
    const dir = mkdtempSync(join(tmpdir(), "kofra-sa-"));
    const command = join(dir, "sourceanalyzer");
    if (results) writeFileSync(join(dir, "results.fpr"), writeZip([{ name: "audit.fvdl", data: Buffer.from(results) }]));
    writeFileSync(command, `#!/bin/sh
if [ "$1" = "-version" ]; then echo "Fortify Static Code Analyzer 23.2.0.0125 (using JRE 11)"; exit 0; fi
echo "$@" >> "${dir}/args"; find . -type f >> "${dir}/files"
${before}
while [ $# -gt 0 ]; do if [ "$1" = "-f" ]; then cp "${dir}/results.fpr" "$2"; fi; shift; done
`);
    chmodSync(command, 0o755);
    return { dir, command, args: () => readFileSync(join(dir, "args"), "utf8").trim().split("\n") };
  }
  const settings = (sca = {}, rule = {}) => ({ enabled: true, provider: "sca", sca, rule: { critical: 0, high: 0, medium: null, low: null, ...rule } });
  const scanOf = async (dev: Agent, id: string) => (await dev.get(`/api/v1/releases/${id}/scan`)).json();

  it("translates and scans the code, then judges the results against the pass rule", async () => {
    const a = analyzer(fvdl(["src/config.js", "src/run.js"], VULN("PWD", "Password Management", "Hardcoded Password", NODE("src/config.js", 1), '<Def key="PrimaryLocation.file" value="config.js"/><Def key="PrimaryLocation.line" value="1"/>')));
    const { admin, dev } = await store({ sourceanalyzer: a.command });
    const saved = await admin.put("/api/v1/admin/scanner", { ...settings({ memoryGb: 6, command: "/bin/sh" }) });
    // The command comes from the server's settings; the console can't choose another program.
    expect(saved.json().scanner.sca).toMatchObject({ command: a.command, memoryGb: 6, timeoutMinutes: 240, allowSkipped: false, reportTemplate: "Developer Workbook", reportGenerator: null });
    expect((await admin.post("/api/v1/admin/scanner/test")).json().message).toContain("23.2.0.0125");

    const { id } = (await dev.post("/api/v1/apps/tool/releases", release("1.0.0", BAD))).json();
    await mailIdle();
    const r = await scanOf(dev, id);
    expect(r).toMatchObject({ state: "scan_failed", scan: { status: "failed", provider: "sca", providerLabel: "Fortify on this server (sourceanalyzer)", counts: { critical: 0, high: 1 }, note: null } });
    // Each finding also carries its identity across scans, for false alarm marks.
    expect(r.scan.issues).toEqual([{ severity: "High", category: "Password Management: Hardcoded Password", file: "src/config.js", line: 1, message: "A password is written in config.js on line 1.", advice: "Use a vault, never <password>.",
      key: expect.stringMatching(/^[0-9a-f]{40}$/), context: expect.any(String) }]);

    const [translate, scan] = a.args();
    expect(translate).toMatch(/^-Xmx6G -Dcom.fortify.sca.HintsEnabled=false -b kofra-[0-9a-f-]{36} -project-root \S+\/work\/build -logfile \S+ \S+\/src$/);
    expect(scan).toMatch(/ -scan -format fpr -f \S+results\.fpr /);
    expect(readFileSync(join(a.dir, "files"), "utf8")).toContain("./src/config.js");
    // Nothing of the publisher's code stays behind.
    expect(existsSync(translate!.split(" ").at(-1)!)).toBe(false);
  });

  it("lists every code file Fortify didn't read, counts with FPRUtility, and keeps the results file and a PDF report", async () => {
    const a = analyzer(fvdl(["src/config.js", "src/run.js"], VULN("PWD", "Password Management", "Hardcoded Password", NODE("src/config.js", 1))));
    // Stand-ins for FPRUtility (answers each priority search) and BIRTReportGenerator (writes a small PDF).
    const fpru = join(a.dir, "FPRUtility"), birt = join(a.dir, "BIRTReportGenerator");
    writeFileSync(fpru, `#!/bin/sh
echo "$@" >> "${a.dir}/fpru"
case "$*" in *"order]:high"*) echo "1 issues of 1 matched search query.";; *) echo "0 issues of 1 matched search query.";; esac
`);
    writeFileSync(birt, `#!/bin/sh
echo "$@" >> "${a.dir}/birt"
while [ $# -gt 0 ]; do if [ "$1" = "-output" ]; then printf '%%PDF-1.4 kofra' > "$2"; fi; shift; done
`);
    chmodSync(fpru, 0o755); chmodSync(birt, 0o755);
    const { admin, dev } = await store({ sourceanalyzer: a.command, fprUtility: fpru, birtReportGenerator: birt });
    expect((await admin.put("/api/v1/admin/scanner", settings({ reportTemplate: "OWASP Top 10" }))).json().scanner.sca).toMatchObject({ reportTemplate: "OWASP Top 10", reportGenerator: birt });
    const { id } = (await dev.post("/api/v1/apps/tool/releases", release("1.0.0", {
      ...BAD, "src/run.js": "run()\n", "desktop/src/main.rs": "fn main() {}\n", "scripts/build.sh": "echo hi\n", "scripts/setup.ps1": "Write-Host hi\n",
      "node_modules/left-pad/index.js": "module.exports = 1\n", "README.md": "# Tool\n",
    }))).json();
    await mailIdle();
    const r = await scanOf(dev, id);
    expect(r).toMatchObject({ state: "scan_failed", scan: { counts: { critical: 0, high: 1, medium: 0, low: 0 }, filesRead: 2, downloads: { pdf: { template: "OWASP Top 10" }, fpr: {} }, notes: [] } });
    // Rust, shell and PowerShell are named, never counted as clean. Dependencies and other files aren't code to scan.
    expect(r.scan.unscanned).toEqual([
      { file: "scripts/setup.ps1", language: "PowerShell", note: "Fortify doesn't read PowerShell" },
      { file: "desktop/src/main.rs", language: "Rust", note: "Fortify doesn't read Rust" },
      { file: "scripts/build.sh", language: "Shell", note: "Fortify doesn't read shell scripts" }]);
    // A clean copy: Fortify never sees dependency folders.
    expect(readFileSync(join(a.dir, "files"), "utf8")).not.toContain("node_modules");
    expect(readFileSync(join(a.dir, "fpru"), "utf8")).toContain("-information -search -query [fortify priority order]:critical -project");
    expect(readFileSync(join(a.dir, "birt"), "utf8")).toMatch(/^-template OWASP Top 10 -source \S+results\.fpr -format PDF -output \S+report\.pdf/);

    const pdf = await dev.get(`/api/v1/releases/${id}/scan/report.pdf`);
    expect(pdf.statusCode).toBe(200);
    expect(pdf.headers["content-disposition"]).toBe('attachment; filename="tool-1.0.0-fortify.pdf"');
    expect(pdf.body).toBe("%PDF-1.4 kofra");
    const fpr = await dev.get(`/api/v1/releases/${id}/scan/report.fpr`);
    expect(listZip(fpr.rawPayload).has("audit.fvdl")).toBe(true);
  });

  it("falls back to the results file when FPRUtility's count doesn't add up, and says when there's no PDF", async () => {
    const a = analyzer(fvdl(["src/run.js"], VULN("PWD", "Password Management", "", NODE("src/run.js", 1))));
    const fpru = join(a.dir, "FPRUtility");
    writeFileSync(fpru, `#!/bin/sh\necho "7 issues of 7 matched search query."\n`);
    chmodSync(fpru, 0o755);
    const { admin, dev } = await store({ sourceanalyzer: a.command, fprUtility: fpru });
    await admin.put("/api/v1/admin/scanner", settings());
    const { id } = (await dev.post("/api/v1/apps/tool/releases", release("1.0.0", GOOD))).json();
    await mailIdle();
    const r = (await scanOf(dev, id)).scan;
    expect(r.counts).toMatchObject({ high: 1 });
    expect(r.notes).toEqual([expect.stringContaining("FPRUtility counted 28 issues and the results file holds 1"), expect.stringContaining("No PDF report")]);
    expect(r.downloads).toMatchObject({ pdf: null, fpr: {} });
    expect((await dev.get(`/api/v1/releases/${id}/scan/report.pdf`)).statusCode).toBe(404);
  });

  it("doesn't pass a release when Fortify left out code that needs a build, unless an admin accepts that", async () => {
    const a = analyzer(fvdl(["tools/gen.py"], ""));
    const { admin, dev } = await store({ sourceanalyzer: a.command });
    await admin.put("/api/v1/admin/scanner", settings());
    const { id } = (await dev.post("/api/v1/apps/tool/releases", release("1.0.0", { "tools/gen.py": "print(1)\n", "src/main.c": "int main(void) { return 0; }\n" }))).json();
    await mailIdle();
    const r = await scanOf(dev, id);
    expect(r).toMatchObject({ state: "scanning", scan: { status: "error" } });
    expect(r.scan.error).toContain("left out 1 source file that it can only read during a build: src/main.c");

    await admin.put("/api/v1/admin/scanner", settings({ allowSkipped: true }));
    expect((await dev.post(`/api/v1/releases/${id}/rescan`, {})).statusCode).toBe(202);
    await mailIdle();
    expect(await scanOf(dev, id)).toMatchObject({ state: "in_review", scan: { status: "passed", note: expect.stringContaining("src/main.c") } });
    expect((await admin.get("/api/v1/approvals")).json().items[0].scan.note).toContain("src/main.c");
  });

  it("says why a scan couldn't run", async () => {
    const files = fvdl(["src/run.js"], "");
    for (const [command, error] of [
      [join(tmpdir(), "no-such-sourceanalyzer"), "isn't installed on the Kofra server"],
      [analyzer(files, 'echo "something"; exit 7').command, "no valid Fortify license"],
      [analyzer(files, 'echo "Out of memory"; exit 1').command, "failed while reading the code: Out of memory"],
      [analyzer(undefined).command, "without writing its results"],
      [analyzer(fvdl([], "")).command, "no code it can read"],
    ] as const) {
      const { admin, dev } = await store({ sourceanalyzer: command });
      await admin.put("/api/v1/admin/scanner", settings());
      const { id } = (await dev.post("/api/v1/apps/tool/releases", release("1.0.0", GOOD))).json();
      await mailIdle();
      const r = await scanOf(dev, id);
      expect(r).toMatchObject({ state: "scanning", scan: { status: "error" } });
      expect(r.scan.error).toContain(error);
    }
  }, 60_000);

  it("starts a scan again after the server stopped in the middle of it, but not forever", async () => {
    const a = analyzer(fvdl(["src/run.js"], ""));
    const { admin, dev, ctx, db } = await store({ sourceanalyzer: a.command });
    await admin.put("/api/v1/admin/scanner", settings());
    const { id } = (await dev.post("/api/v1/apps/tool/releases", release("1.0.0", GOOD))).json();
    await mailIdle();
    const cutShort = (starts: number, due: string) => db.query(
      "UPDATE source_scans SET status = 'running', state = $2, next_poll_at = now() + $3::interval WHERE release_id = $1", [id, { starts }, due]);
    const again = async () => { runScans(ctx); await mailIdle(); return (await scanOf(dev, id)).scan; };
    // Another server still holds it.
    await cutShort(1, "1 minute");
    expect((await again()).status).toBe("running");
    await cutShort(1, "-1 second");
    expect((await again()).status).toBe("passed");
    await cutShort(3, "-1 second");
    expect(await again()).toMatchObject({ status: "error", error: expect.stringContaining("three times") });
  });

  it("ends the analyzer when the server closes, and leaves the scan to be started again", async () => {
    const a = analyzer(fvdl(["src/run.js"], ""), `sleep 60 & echo $! > "$(dirname "$0")/pid"; wait`);
    const { admin, dev, db } = await store({ sourceanalyzer: a.command });
    await admin.put("/api/v1/admin/scanner", settings());
    const { id } = (await dev.post("/api/v1/apps/tool/releases", release("1.0.0", GOOD))).json();
    for (let i = 0; i < 100 && !(existsSync(join(a.dir, "pid")) && readFileSync(join(a.dir, "pid"), "utf8")); i++) await new Promise((r) => setTimeout(r, 50));
    stopAnalyzers();
    await mailIdle();
    expect((await db.one<{ status: string }>("SELECT status FROM source_scans WHERE release_id = $1", [id]))!.status).toBe("running");
    const pid = Number(readFileSync(join(a.dir, "pid"), "utf8"));
    await new Promise((r) => setTimeout(r, 200));
    const state = existsSync(`/proc/${pid}/stat`) ? readFileSync(`/proc/${pid}/stat`, "utf8").split(" ")[2] : "gone";
    expect(["gone", "Z"]).toContain(state);
  });
});
