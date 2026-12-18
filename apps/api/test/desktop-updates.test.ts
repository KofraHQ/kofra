import { describe, expect, it } from "vitest";
import { parseManifest } from "../src/desktop-updates.js";
// @ts-expect-error: a plain script, without type declarations
import { updateList } from "../../../scripts/desktop-update-list.mjs";
import { freshApp } from "./helpers.js";

const D = "https://github.com/vineetjk/kofra/releases/download/v0.6.0/";
const files = ["kofra-desktop-0.6.0-win-x64.exe", "kofra-desktop-0.6.0-win-x64.msi", "kofra-desktop-0.6.0-linux-x86_64.AppImage", "kofra-desktop-0.6.0-mac-universal.app.tar.gz"];
const list = {
  version: "0.6.0",
  notes: "Faster installs",
  pub_date: "2026-12-20T00:00:00Z",
  platforms: {
    "windows-x86_64": { url: D + files[0], signature: "sig-nsis" },
    "windows-x86_64-nsis": { url: D + files[0], signature: "sig-nsis" },
    "windows-x86_64-msi": { url: D + files[1], signature: "sig-msi" },
    "linux-x86_64": { url: D + files[2], signature: "sig-appimage" },
    "darwin-aarch64": { url: D + files[3], signature: "sig-mac" },
    "linux-aarch64": { url: "https://evil.example.com/other.AppImage", signature: "x" }, // not a release asset
  },
};

/** A fake GitHub: the latest release, its assets, and the files behind them. */
function github(opts: { release?: object | null; hits?: string[] } = {}) {
  const assets = [...files, "latest.json"].map((name) => ({ name, browser_download_url: D + name }));
  return (async (input: string | URL | Request) => {
    const url = String(input instanceof Request ? input.url : input);
    opts.hits?.push(url);
    if (url.endsWith("/releases/latest")) {
      const release = opts.release === undefined ? { tag_name: "v0.6.0", draft: false, prerelease: false, assets } : opts.release;
      return release ? Response.json(release) : Response.json({}, { status: 404 });
    }
    if (url === D + "latest.json") return Response.json(list);
    if (url.startsWith(D)) return new Response(`contents of ${url.slice(D.length)}`);
    if (url.startsWith("https://mirror.example.com/desk/")) {
      const name = url.slice("https://mirror.example.com/desk/".length);
      if (name === "latest.json") return Response.json({ ...list, version: "0.7.0", platforms: { "linux-x86_64": { url: "kofra-desktop.AppImage", signature: "m" } } });
      return new Response(`mirror ${name}`);
    }
    return new Response("", { status: 404 });
  }) as typeof fetch;
}

const ask = (q: string) => `/api/v1/desktop/update?${q}`;

describe("Kofra Desktop updates through the store", () => {
  it("offers the newer version for the right installer, with a download through the store", async () => {
    const { app } = await freshApp({ publicUrl: "https://apps.example.com" }, { fetch: github() });
    const res = await app.inject({ method: "GET", url: ask("target=windows&arch=x86_64&current=0.5.0&bundle=msi") });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({
      version: "0.6.0", notes: "Faster installs", pub_date: "2026-12-20T00:00:00Z", signature: "sig-msi",
      url: `https://apps.example.com/api/v1/desktop/update/file/0.6.0/${files[1]}`,
    });
    // No exact installer kind: the platform's default entry.
    expect((await app.inject({ method: "GET", url: ask("target=darwin&arch=aarch64&current=0.5.0&bundle=app") })).json().signature).toBe("sig-mac");
    expect((await app.inject({ method: "GET", url: ask("target=linux&arch=x86_64&current=0.5.0&bundle=appimage") })).json().signature).toBe("sig-appimage");
  });

  it("answers 204 when up to date, for unknown platforms, and when turned off", async () => {
    const { app } = await freshApp({}, { fetch: github() });
    expect((await app.inject({ method: "GET", url: ask("target=windows&arch=x86_64&current=0.6.0&bundle=nsis") })).statusCode).toBe(204);
    expect((await app.inject({ method: "GET", url: ask("target=linux&arch=riscv64&current=0.1.0") })).statusCode).toBe(204);
    // A file outside the release's own assets is never offered.
    expect((await app.inject({ method: "GET", url: ask("target=linux&arch=aarch64&current=0.1.0") })).statusCode).toBe(204);
    expect((await app.inject({ method: "GET", url: ask("target=../x&arch=x86_64") })).statusCode).toBe(400);
    for (const overrides of [{ desktopUpdates: false }, { updateCheck: false }]) {
      const off = await freshApp(overrides, { fetch: github() });
      expect((await off.app.inject({ method: "GET", url: ask("target=windows&arch=x86_64&current=0.1.0") })).statusCode).toBe(204);
    }
    for (const release of [null, { tag_name: "v0.6.0", prerelease: true, assets: [] }, { tag_name: "v0.6.0", assets: [] }]) {
      const none = await freshApp({}, { fetch: github({ release }) });
      expect((await none.app.inject({ method: "GET", url: ask("target=windows&arch=x86_64&current=0.1.0") })).statusCode).toBe(204);
    }
  });

  it("downloads each file once and serves only files in the current list", async () => {
    const hits: string[] = [];
    const { app } = await freshApp({}, { fetch: github({ hits }) });
    const url = `/api/v1/desktop/update/file/0.6.0/${files[0]}`;
    const [a, b] = await Promise.all([app.inject({ method: "GET", url }), app.inject({ method: "GET", url })]);
    expect(a.statusCode).toBe(200);
    expect(a.body).toBe(`contents of ${files[0]}`);
    expect(b.body).toBe(a.body);
    expect((await app.inject({ method: "GET", url })).body).toBe(a.body);
    expect(hits.filter((h) => h === D + files[0])).toHaveLength(1);
    expect(hits.filter((h) => h.endsWith("/releases/latest"))).toHaveLength(1); // the list is cached too
    for (const bad of ["0.6.0/latest.json", "0.6.0/other.AppImage", `0.5.0/${files[0]}`, "0.6.0/..%2Fsecret.key"]) {
      expect((await app.inject({ method: "GET", url: `/api/v1/desktop/update/file/${bad}` })).statusCode).toBe(404);
    }
  });

  it("uses the admin's mirror instead of GitHub, even with GitHub checks off", async () => {
    const hits: string[] = [];
    const { app } = await freshApp({ updateCheck: false, desktopUpdateUrl: "https://mirror.example.com/desk" }, { fetch: github({ hits }) });
    const res = (await app.inject({ method: "GET", url: ask("target=linux&arch=x86_64&current=0.6.0"), headers: { host: "kofra.internal" } })).json();
    expect(res).toMatchObject({ version: "0.7.0", signature: "m", url: "http://kofra.internal/api/v1/desktop/update/file/0.7.0/kofra-desktop.AppImage" });
    expect((await app.inject({ method: "GET", url: "/api/v1/desktop/update/file/0.7.0/kofra-desktop.AppImage" })).body).toBe("mirror kofra-desktop.AppImage");
    expect(hits.some((h) => ["github.com", "api.github.com"].includes(new URL(h).hostname))).toBe(false);
    expect((await app.inject({ method: "GET", url: "/api/v1/desktop/update/file/0.7.0/..%2F..%2Fsecret" })).statusCode).toBe(404);
  });

  it("limits how many update files one address can fetch a minute, and only on that route", async () => {
    const { app } = await freshApp({}, { fetch: github() });
    const file = { method: "GET" as const, url: `/api/v1/desktop/update/file/0.6.0/${files[2]}` };
    for (let i = 0; i < 30; i++) expect((await app.inject(file)).statusCode).toBe(200);
    const limited = await app.inject(file);
    expect(limited.statusCode).toBe(429);
    expect(limited.headers["retry-after"]).toBeDefined();
    expect(limited.json().title).toMatch(/Too many update downloads/);
    // Another address, and the update check itself, are unaffected.
    expect((await app.inject({ ...file, remoteAddress: "10.0.0.2" })).statusCode).toBe(200);
    expect((await app.inject({ method: "GET", url: ask("target=linux&arch=x86_64&current=0.5.0") })).statusCode).toBe(200);
  });

  it("reads only well-formed lists", () => {
    expect(parseManifest({ version: "nope", platforms: {} }, () => "x")).toBeNull();
    expect(parseManifest(null, () => "x")).toBeNull();
    const m = parseManifest({ version: "v1.0.0", platforms: { "a-b": { url: "https://x/.hidden", signature: "s" }, "c-d": { url: "https://x/ok.exe", signature: "" } } }, () => "x");
    expect(m?.version).toBe("1.0.0");
    expect(m?.platforms).toEqual({});
  });

  it("reads the list the release build writes", () => {
    const names = ["kofra-desktop-0.6.0-win-x64.exe", "kofra-desktop-0.6.0-win-x64.msi", "kofra-desktop-0.6.0-win-arm64.exe", "kofra-desktop-0.6.0-linux-x86_64.AppImage", "kofra-desktop-0.6.0-linux-amd64.deb", "kofra-desktop-0.6.0-mac-universal.app.tar.gz", "kofra-0.6.0-x64.msi"];
    const built = updateList(names.map((n) => [n, `sig of ${n}\n`]), { version: "0.6.0", base: D, notes: "n", date: "2026-12-20T00:00:00Z" });
    const m = parseManifest(built, (name) => (names.includes(name) ? D + name : undefined))!;
    expect(Object.keys(m.platforms).sort()).toEqual([
      "darwin-aarch64", "darwin-aarch64-app", "darwin-x86_64", "darwin-x86_64-app", "linux-x86_64", "linux-x86_64-appimage", "linux-x86_64-deb",
      "windows-aarch64", "windows-aarch64-nsis", "windows-x86_64", "windows-x86_64-msi", "windows-x86_64-nsis",
    ]);
    expect(m.platforms["windows-x86_64-msi"]).toEqual({ url: "kofra-desktop-0.6.0-win-x64.msi", signature: "sig of kofra-desktop-0.6.0-win-x64.msi" });
    expect(m.sources.get("kofra-desktop-0.6.0-linux-amd64.deb")).toBe(D + "kofra-desktop-0.6.0-linux-amd64.deb");
  });
});
