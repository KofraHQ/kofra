import { createHash } from "node:crypto";
import { mkdirSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { loadConfig, setupTokenFile } from "../src/config.js";
import { type RunOptions, type Runner, applyUpdate, defaultRunner } from "../src/updater.js";
import { compareVersions, packageName, readStatus, requestFile } from "../src/updates.js";
import { freshApp, setupStore, userAgent } from "./helpers.js";

const release = (tag: string, assets: Record<string, string> = {}) => ({
  tag_name: tag, html_url: `https://github.com/kofrahq/kofra/releases/tag/${tag}`, body: "- Faster uploads", published_at: "2026-12-01T00:00:00Z", draft: false, prerelease: false,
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

describe("desktop downloads", () => {
  const D = "https://github.com/x/releases/download/v0.2.0/";
  const assets = Object.fromEntries(["kofra-desktop-0.2.0-win-x64.exe", "kofra-desktop-0.2.0-win-arm64.exe", "kofra-desktop-0.2.0-linux-amd64.deb", "kofra-desktop-0.2.0-linux-x86_64.AppImage", "kofra-desktop-0.2.0-mac-universal.dmg", "kofra-0.2.0-x64.msi"].map((n) => [n, D + n]));
  it("links the latest installers directly", async () => {
    const { app } = await freshApp({}, { fetch: github(release("v0.2.0", assets)) });
    const res = (await app.inject({ method: "GET", url: "/api/v1/store/desktop" })).json();
    expect(res.downloads.version).toBe("0.2.0");
    expect(res.downloads.files.map((f: { kind: string }) => f.kind)).toEqual(["windows", "windows-arm64", "deb", "appimage", "mac"]);
    expect(res.downloads.files[0].url).toBe(D + "kofra-desktop-0.2.0-win-x64.exe");
  });
  it("uses the admin's mirror, and offers nothing when GitHub is unreachable", async () => {
    const mirror = await freshApp({ desktopUrl: "https://mirror.example.com/kofra" }, { fetch: github(release("v0.2.0", assets)) });
    expect((await mirror.app.inject({ method: "GET", url: "/api/v1/store/desktop" })).json()).toMatchObject({ url: "https://mirror.example.com/kofra", downloads: null });
    const off = await freshApp({}, { fetch: (async () => { throw new Error("offline"); }) as typeof fetch });
    expect((await off.app.inject({ method: "GET", url: "/api/v1/store/desktop" })).json().downloads).toBeNull();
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
  const sha256hex = (b: string) => createHash("sha256").update(b).digest("hex");
  const BODY = "pretend this is a .deb";
  const FILE = process.arch === "arm64" ? "kofra_0.2.0_arm64.deb" : "kofra_0.2.0_amd64.deb";
  const BASE = "https://github.com/kofrahq/kofra/releases/download/v0.2.0/";
  const FIELDS = `Package: kofra\nVersion: 0.2.0\nArchitecture: ${process.arch === "arm64" ? "arm64" : "amd64"}\n`;
  const fast = { limits: { startMs: 4000 }, sleep: async () => {} };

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
      if (u.endsWith("SHA256SUMS")) return new Response(opts.sums ?? `${sha256hex(BODY)}  ${FILE}\n`);
      return new Response(BODY, { headers: { "content-length": String(BODY.length) } });
    }) as typeof fetch;
    const calls: string[][] = [];
    const seen: Array<RunOptions | undefined> = [];
    const runner: Runner = {
      async run(file, args, o) {
        calls.push([file, ...args]);
        seen.push(o);
        if (file === "dpkg-deb") return { stdout: opts.fields ?? FIELDS };
        return { stdout: "" };
      },
    };
    return { config, fetcher, runner, calls, seen };
  }

  it("downloads, verifies and installs the release, then reports done", async () => {
    const t = setup();
    expect(await applyUpdate({ config: t.config, currentVersion: "0.1.0", fetch: t.fetcher, runner: t.runner })).toBe(true);
    expect(t.calls.map((c) => c[0])).toEqual(["dpkg-deb", "dpkg", "systemctl"]);
    // Never a question: the admin's config files are kept, and dpkg runs under a time limit.
    expect(t.calls[1]!.slice(1)).toEqual(["--force-confdef", "--force-confold", "-i", expect.stringMatching(/kofra_0\.2\.0_(amd64|arm64)\.deb$/)]);
    expect(t.seen[1]).toMatchObject({ env: { DEBIAN_FRONTEND: "noninteractive" }, timeoutMs: 10 * 60_000 });
    expect(t.calls[2]).toEqual(["systemctl", "is-active", "--quiet", "kofra.service"]);
    expect(await readStatus(t.config)).toMatchObject({ state: "done", version: "0.2.0" });
    expect(existsSync(requestFile(t.config))).toBe(false);
  });

  it("refuses a download whose checksum differs, and installs nothing", async () => {
    const t = setup({ sums: `${sha256hex("something else")}  ${FILE}\n` });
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
    let started = false;
    const failing: Runner = {
      run: async (file, args, o) => {
        t.calls.push([file, ...args]);
        if (file === "dpkg-deb") return { stdout: FIELDS };
        if (file === "dpkg") { o?.onLine?.("dpkg: error processing archive kofra_0.2.0.deb (--install):"); o?.onLine?.(" trying to overwrite something"); throw Object.assign(new Error("dpkg exited with code 1"), { code: 1, output: "" }); }
        if (file === "dpkg-query") return { stdout: "ii  0.1.0" }; // the old version is still the installed one
        if (file === "systemctl" && args[0] === "start") { started = true; return { stdout: "" }; }
        if (file === "systemctl" && args[0] === "is-active") { if (started) return { stdout: "" }; throw new Error("inactive"); }
        return { stdout: "" };
      },
    };
    expect(await applyUpdate({ config: t.config, currentVersion: "0.1.0", fetch: t.fetcher, runner: failing, ...fast })).toBe(false);
    expect(t.calls).toContainEqual(["dpkg", "--force-confdef", "--force-confold", "--configure", "-a"]);
    expect(t.calls).toContainEqual(["systemctl", "start", "kofra.service"]);
    const st = (await readStatus(t.config))!;
    expect(st).toMatchObject({ state: "failed", message: expect.stringMatching(/exit code 1.*Kofra 0\.1\.0 is running again/) });
    expect(st.log).toEqual(expect.arrayContaining(["dpkg: error processing archive kofra_0.2.0.deb (--install):", " trying to overwrite something"]));
  });

  it("when dpkg hangs, stops it, finishes the install with dpkg --configure -a, and reports done", async () => {
    const t = setup();
    const hanging: Runner = {
      run: async (file, args, o) => {
        t.calls.push([file, ...args]);
        if (file === "dpkg-deb") return { stdout: FIELDS };
        if (file === "dpkg" && args.includes("-i")) {
          o?.onLine?.("Unpacking kofra (0.2.0) over (0.1.0) ...");
          throw Object.assign(new Error("dpkg didn't finish"), { timedOut: true, code: null, output: "" });
        }
        if (file === "dpkg-query") return { stdout: "ii  0.2.0" };
        return { stdout: "" };
      },
    };
    expect(await applyUpdate({ config: t.config, currentVersion: "0.1.0", fetch: t.fetcher, runner: hanging, ...fast })).toBe(true);
    const st = (await readStatus(t.config))!;
    expect(st).toMatchObject({ state: "done", message: expect.stringMatching(/0\.2\.0 is installed\. dpkg didn't finish within 10 minutes.*repair finished/) });
    expect(st.log).toContain("Unpacking kofra (0.2.0) over (0.1.0) ...");
  });

  it("says so when the new version is installed but the service doesn't come back", async () => {
    const t = setup();
    const down: Runner = { run: async (file, args) => { t.calls.push([file, ...args]); if (file === "dpkg-deb") return { stdout: FIELDS }; if (file === "systemctl" && args[0] === "is-active") throw new Error("inactive"); return { stdout: "" }; } };
    expect(await applyUpdate({ config: t.config, currentVersion: "0.1.0", fetch: t.fetcher, runner: down, ...fast })).toBe(false);
    expect((await readStatus(t.config))!.message).toMatch(/installed, but the service didn't start/);
  });

  it("installs a local package with --package, with the same checks", async () => {
    const t = setup();
    const pkg = join(t.config.dataDir, "kofra_0.2.0.deb");
    writeFileSync(pkg, "x");
    expect(await applyUpdate({ config: t.config, currentVersion: "0.1.0", runner: t.runner, localPackage: pkg, ...fast })).toBe(true);
    expect(t.calls.find((c) => c[0] === "dpkg")).toEqual(["dpkg", "--force-confdef", "--force-confold", "-i", pkg]);
    expect(await applyUpdate({ config: t.config, currentVersion: "0.2.0", runner: t.runner, localPackage: pkg, ...fast })).toBe(false); // not newer
  });
});

describe("running installers", () => {
  it("gives the program nothing on stdin, so a question fails at once instead of hanging", async () => {
    const lines: string[] = [];
    const r = await defaultRunner.run("sh", ["-c", "if read answer; then echo got-an-answer; else echo no-stdin; fi; echo second >&2"], { timeoutMs: 5000, onLine: (l) => lines.push(l) });
    expect(r.stdout.trim()).toBe("no-stdin");
    expect(lines).toEqual(expect.arrayContaining(["no-stdin", "second"]));
  });

  it("stops a program that runs past its time limit", async () => {
    const started = Date.now();
    await expect(defaultRunner.run("sh", ["-c", "echo working; sleep 20"], { timeoutMs: 300 })).rejects.toMatchObject({ timedOut: true, output: expect.stringContaining("working") });
    expect(Date.now() - started).toBeLessThan(5000);
  });

  it("reports the exit code and output of a failed program", async () => {
    await expect(defaultRunner.run("sh", ["-c", "echo oops >&2; exit 3"])).rejects.toMatchObject({ code: 3, output: expect.stringContaining("oops") });
  });
});

describe("setup token file", () => {
  it("is read from the data folder unless KOFRA_SETUP_TOKEN is set", () => {
    const dataDir = mkdtempSync(join(tmpdir(), "kofra-tok-"));
    expect(loadConfig({ KOFRA_DATA_DIR: dataDir }).setupToken).toBeUndefined();
    writeFileSync(setupTokenFile(dataDir), "from-the-package\n", { mode: 0o600 });
    expect(loadConfig({ KOFRA_DATA_DIR: dataDir }).setupToken).toBe("from-the-package");
    expect(loadConfig({ KOFRA_DATA_DIR: dataDir, KOFRA_SETUP_TOKEN: "chosen" }).setupToken).toBe("chosen");
    expect(loadConfig({ KOFRA_DATA_DIR: dataDir, KOFRA_SETUP_TOKEN: "" }).setupToken).toBe("from-the-package");
  });
});
