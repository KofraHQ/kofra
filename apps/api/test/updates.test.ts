import { createHash } from "node:crypto";
import { mkdirSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.js";
import { type Runner, applyUpdate } from "../src/updater.js";
import { compareVersions, packageName, readStatus, requestFile } from "../src/updates.js";
import { freshApp, setupStore, userAgent } from "./helpers.js";

const release = (tag: string, assets: Record<string, string> = {}) => ({
  tag_name: tag, html_url: `https://github.com/vineetjk/kofra/releases/tag/${tag}`, body: "- Faster uploads", published_at: "2026-12-01T00:00:00Z", draft: false, prerelease: false,
  assets: Object.keys(assets).map((name) => ({ name, browser_download_url: assets[name] })),
});
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const github = (latest: unknown, hits: string[] = []) => (async (url: string | URL | Request) => {
  hits.push(String(url));
  return latest ? json(latest) : json({}, 404);
}) as typeof fetch;

describe("versions", () => {
  it("orders releases and pre-releases", () => {
    expect(compareVersions("0.2.0", "0.1.9")).toBeGreaterThan(0);
    expect(compareVersions("v1.0.0", "1.0.0")).toBe(0);
    expect(compareVersions("1.10.0", "1.9.0")).toBeGreaterThan(0);
    expect(compareVersions("1.0.0-rc.1", "1.0.0")).toBeLessThan(0);
    expect(compareVersions("1.0.0-rc.2", "1.0.0-rc.10")).toBeLessThan(0);
    expect(compareVersions("0.0.0-dev", "0.1.0")).toBeLessThan(0);
  });
  it("names the installer for the install method", () => {
    expect(packageName("deb", "0.2.0", "x64")).toBe("kofra_0.2.0_amd64.deb");
    expect(packageName("deb", "0.2.0", "arm64")).toBe("kofra_0.2.0_arm64.deb");
    expect(packageName("msi", "0.2.0", "x64")).toBe("kofra-0.2.0-x64.msi");
    expect(packageName("msi", "0.2.0", "arm64")).toBeUndefined();
  });
});

describe("update strip API", () => {
  it("tells only admins about a newer release and what to do about it", async () => {
    const hits: string[] = [];
    const { app } = await freshApp({ installMethod: "deb" }, { fetch: github(release("v0.2.0"), hits) });
    const admin = await setupStore(app);
    const member = await userAgent(app, admin, "m@example.com", "member");

    expect((await member.get("/api/v1/admin/update")).statusCode).toBe(403);
    expect((await app.inject({ method: "GET", url: "/api/v1/admin/update" })).statusCode).toBe(401);

    const res = (await admin.get("/api/v1/admin/update")).json();
    expect(res).toMatchObject({ current: "0.1.0", available: true, canApply: true, method: "deb", status: null, latest: { version: "0.2.0", notes: "- Faster uploads" } });
    await admin.get("/api/v1/admin/update");
    expect(hits).toHaveLength(1); // GitHub is asked once, then cached
  });

  it("stays quiet when up to date, when checks are off, or when GitHub is unreachable", async () => {
    for (const [overrides, fetcher] of [
      [{}, github(release("v0.1.0"))],
      [{ updateCheck: false }, github(release("v9.9.9"))],
      [{}, (async () => { throw new Error("offline"); }) as typeof fetch],
      [{}, github(null)],
      [{}, github({ ...release("v9.9.9"), prerelease: true })],
    ] as const) {
      const { app } = await freshApp(overrides, { fetch: fetcher });
      const admin = await setupStore(app);
      expect((await admin.get("/api/v1/admin/update")).json()).toMatchObject({ available: false, canApply: false, latest: null });
    }
  });

  it("explains instead of offering the button where the store can't update itself", async () => {
    for (const method of ["docker", "manual"] as const) {
      const { app } = await freshApp({ installMethod: method }, { fetch: github(release("v0.2.0")) });
      const admin = await setupStore(app);
      const res = (await admin.get("/api/v1/admin/update")).json();
      expect(res).toMatchObject({ available: true, canApply: false });
      expect(res.reason).toBeTruthy();
      expect((await admin.post("/api/v1/admin/update", { version: "0.2.0" })).statusCode).toBe(409);
    }
  });

  it("queues the update once, for the latest version only", async () => {
    const { app, ctx } = await freshApp({ installMethod: "deb" }, { fetch: github(release("v0.2.0")) });
    const admin = await setupStore(app);
    expect((await admin.post("/api/v1/admin/update", { version: "0.3.0" })).statusCode).toBe(409);
    expect((await admin.post("/api/v1/admin/update", { version: "not a version" })).statusCode).toBe(422);
    expect(existsSync(requestFile(ctx.config))).toBe(false);

    expect((await admin.post("/api/v1/admin/update", { version: "0.2.0" })).statusCode).toBe(202);
    expect(JSON.parse(readFileSync(requestFile(ctx.config), "utf8"))).toMatchObject({ version: "0.2.0" });
    expect(await readStatus(ctx.config)).toMatchObject({ state: "queued", version: "0.2.0" });
    expect((await admin.get("/api/v1/admin/update")).json().status).toMatchObject({ state: "queued" });
    expect((await admin.post("/api/v1/admin/update", { version: "0.2.0" })).statusCode).toBe(409); // already running
  });

  it("is refused for API tokens and other roles", async () => {
    const { app } = await freshApp({ installMethod: "deb" }, { fetch: github(release("v0.2.0")) });
    const admin = await setupStore(app);
    const pub = await userAgent(app, admin, "p@example.com", "publisher");
    expect((await pub.post("/api/v1/admin/update", { version: "0.2.0" })).statusCode).toBe(403);
  });
});

describe("apply-update", () => {
  const sha = (b: string) => createHash("sha256").update(b).digest("hex");
  const BODY = "pretend this is a .deb";
  const FILE = process.arch === "arm64" ? "kofra_0.2.0_arm64.deb" : "kofra_0.2.0_amd64.deb";
  const BASE = "https://github.com/vineetjk/kofra/releases/download/v0.2.0/";

  function setup(opts: { sums?: string; host?: string; fields?: string } = {}) {
    const dataDir = mkdtempSync(join(tmpdir(), "kofra-upd-"));
    const config = { ...loadConfig({}), dataDir, installMethod: "deb" as const };
    mkdirSync(join(dataDir, "updates"), { recursive: true });
    writeFileSync(requestFile(config), JSON.stringify({ version: "0.2.0" }));
    const base = opts.host ?? BASE;
    const rel = release("v0.2.0", { [FILE]: `${base}${FILE}`, SHA256SUMS: `${base}SHA256SUMS` });
    const fetcher = (async (url: string | URL | Request) => {
      const u = String(url);
      if (u.startsWith("https://api.github.com/")) return json(rel);
      if (u.endsWith("SHA256SUMS")) return new Response(opts.sums ?? `${sha(BODY)}  ${FILE}\n`);
      return new Response(BODY, { headers: { "content-length": String(BODY.length) } });
    }) as typeof fetch;
    const calls: string[][] = [];
    const runner: Runner = {
      async run(file, args) {
        calls.push([file, ...args]);
        if (file === "dpkg-deb") return { stdout: opts.fields ?? `Package: kofra\nVersion: 0.2.0\nArchitecture: ${process.arch === "arm64" ? "arm64" : "amd64"}\n` };
        return { stdout: "" };
      },
    };
    return { config, fetcher, runner, calls };
  }

  it("downloads, verifies and installs the release, then reports done", async () => {
    const t = setup();
    expect(await applyUpdate({ config: t.config, currentVersion: "0.1.0", fetch: t.fetcher, runner: t.runner })).toBe(true);
    expect(t.calls.map((c) => c[0])).toEqual(["dpkg-deb", "dpkg"]);
    expect(t.calls[1]![1]).toBe("-i");
    expect(await readStatus(t.config)).toMatchObject({ state: "done", version: "0.2.0" });
    expect(existsSync(requestFile(t.config))).toBe(false);
  });

  it("refuses a download whose checksum differs, and installs nothing", async () => {
    const t = setup({ sums: `${sha("something else")}  ${FILE}\n` });
    expect(await applyUpdate({ config: t.config, currentVersion: "0.1.0", fetch: t.fetcher, runner: t.runner })).toBe(false);
    expect(t.calls).toHaveLength(0);
    expect(await readStatus(t.config)).toMatchObject({ state: "failed" });
    expect((await readStatus(t.config))!.message).toMatch(/checksum/);
  });

  it("refuses files hosted outside the release, wrong packages, and downgrades", async () => {
    const outside = setup({ host: "https://evil.example.com/" });
    expect(await applyUpdate({ config: outside.config, currentVersion: "0.1.0", fetch: outside.fetcher, runner: outside.runner })).toBe(false);
    expect(outside.calls).toHaveLength(0);

    const wrong = setup({ fields: "Package: other\nVersion: 0.2.0\nArchitecture: amd64\n" });
    expect(await applyUpdate({ config: wrong.config, currentVersion: "0.1.0", fetch: wrong.fetcher, runner: wrong.runner })).toBe(false);
    expect(wrong.calls.map((c) => c[0])).toEqual(["dpkg-deb"]);

    const down = setup();
    expect(await applyUpdate({ config: down.config, currentVersion: "0.3.0", fetch: down.fetcher, runner: down.runner })).toBe(false);
    expect(down.calls).toHaveLength(0);
  });

  it("ignores a request that isn't a release number, and starts the service again if the install fails", async () => {
    const bad = setup();
    writeFileSync(requestFile(bad.config), JSON.stringify({ version: "0.2.0; rm -rf /" }));
    expect(await applyUpdate({ config: bad.config, currentVersion: "0.1.0", fetch: bad.fetcher, runner: bad.runner })).toBe(false);
    expect(bad.calls).toHaveLength(0);

    const t = setup();
    const failing: Runner = { run: async (file, args) => { t.calls.push([file, ...args]); if (file === "dpkg") throw Object.assign(new Error("boom"), { stderr: "dpkg: error processing" }); return { stdout: file === "dpkg-deb" ? `Package: kofra\nVersion: 0.2.0\nArchitecture: ${process.arch === "arm64" ? "arm64" : "amd64"}\n` : "" }; } };
    expect(await applyUpdate({ config: t.config, currentVersion: "0.1.0", fetch: t.fetcher, runner: failing })).toBe(false);
    expect(t.calls.at(-1)).toEqual(["systemctl", "start", "kofra.service"]);
    expect(await readStatus(t.config)).toMatchObject({ state: "failed" });
  });
});
