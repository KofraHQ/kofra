import { describe, expect, it } from "vitest";
import { loadConfig, resolveBase } from "../src/config.js";
import { baseCss, baseHtml, prefixUrls, stripBase, withBase } from "../src/base.js";
import { Agent, freshApp, PNG, releaseForm, setupStore, SETUP, TOKEN } from "./helpers.js";

const BASE = "/store";
const store = () => freshApp({ basePath: BASE, publicUrl: `http://localhost:80${BASE}` });

describe("base path settings", () => {
  it("takes the path from the public address, or from KOFRA_BASE_PATH", () => {
    expect(resolveBase("https://host.example.com/store", undefined)).toEqual({ basePath: "/store", publicUrl: "https://host.example.com/store" });
    expect(resolveBase("https://host.example.com/store/", undefined).basePath).toBe("/store");
    expect(resolveBase("https://host.example.com", "store")).toEqual({ basePath: "/store", publicUrl: "https://host.example.com/store" });
    expect(resolveBase("https://host.example.com/other", "/store").basePath).toBe("/store");
    expect(resolveBase("https://host.example.com", undefined)).toEqual({ basePath: "", publicUrl: "https://host.example.com" });
    expect(resolveBase("https://host.example.com/store", "")).toEqual({ basePath: "", publicUrl: "https://host.example.com" });
    expect(resolveBase(undefined, "/tools/store").basePath).toBe("/tools/store");
    expect(resolveBase(undefined, undefined)).toEqual({ basePath: "", publicUrl: undefined });
  });

  it("refuses paths Kofra uses itself, and odd ones", () => {
    for (const bad of ["/apps", "/api", "/assets/x", "/Admin", "/a b", "/x?y", "/x//y"]) expect(() => resolveBase(undefined, bad), bad).toThrow();
    expect(() => loadConfig({ KOFRA_BASE_PATH: "/api" })).toThrow(/Kofra uses that name/);
    expect(loadConfig({ KOFRA_PUBLIC_URL: "https://h.example.com/store" })).toMatchObject({ basePath: "/store", publicUrl: "https://h.example.com/store" });
  });

  it("helpers strip and add the path without doubling it", () => {
    expect(stripBase("/store/api/v1/store?x=1", BASE)).toBe("/api/v1/store?x=1");
    expect(stripBase("/store", BASE)).toBe("/");
    expect(stripBase("/store?x=1", BASE)).toBe("/?x=1");
    expect(stripBase("/storefront", BASE)).toBe("/storefront");
    expect(stripBase("/api/v1/store", BASE)).toBe("/api/v1/store");
    expect(withBase("/browse", BASE)).toBe("/store/browse");
    expect(withBase("/store/browse", BASE)).toBe("/store/browse");
    expect(withBase("//cdn.example.com/x", BASE)).toBe("//cdn.example.com/x");
    expect(withBase("https://x.example.com/", BASE)).toBe("https://x.example.com/");
  });

  it("only touches known URL fields, never free text", () => {
    const out = prefixUrls({ url: "/download/1", iconUrl: "/media/icon/x", name: "/download/1", description: "see /apps/x", nested: [{ url: "https://e.com/x" }, { url: "/apps/a" }], date: new Date(0) }, BASE) as Record<string, unknown>;
    expect(out).toMatchObject({ url: "/store/download/1", iconUrl: "/store/media/icon/x", name: "/download/1", description: "see /apps/x" });
    expect((out.nested as Array<{ url: string }>).map((n) => n.url)).toEqual(["https://e.com/x", "/store/apps/a"]);
    expect(out.date).toBeInstanceOf(Date);
  });
});

describe("serving under /store", () => {
  it("answers with or without the path, so either kind of proxy works", async () => {
    const { app } = await store();
    const a = new Agent(app);
    for (const url of ["/store/api/v1/setup/status", "/api/v1/setup/status", "/store/healthz", "/healthz"]) {
      expect((await a.get(url)).statusCode, url).toBe(200);
    }
    expect((await a.get("/store/api/v1/setup/status")).json()).toEqual({ setupRequired: true });
    expect((await a.get("/store")).statusCode).toBe(200);
    expect((await a.get("/store/")).statusCode).toBe(200);
  });

  it("the pages' links, files and import map point under the path", async () => {
    const { app } = await store();
    const html = (await app.inject({ method: "GET", url: "/store/login" })).body;
    expect(html).toContain('window.__KOFRA_BASE="/store"');
    expect(html).toContain('<script type="importmap">{"imports":{"/assets/":"/store/assets/"}}</script>');
    expect(html).toContain('src="/store/assets/base.js"');
    expect(html).toMatch(/<script type="module" src="\/store\/assets\/login\.js">/);
    expect(html).toContain('href="/store/theme.css"');
    expect(html).not.toMatch(/(?:href|src)="\/assets\//);
    // the import map comes before any module script
    expect(html.indexOf("importmap")).toBeLessThan(html.indexOf('type="module"'));
    const shell = (await app.inject({ method: "GET", url: "/store/browse" })).body;
    expect(shell).toContain("/store/assets/app.js");
  });

  it("stylesheets load their fonts from under the path", async () => {
    const { app } = await store();
    const css = (await app.inject({ method: "GET", url: "/store/assets/kofra.css" })).body;
    expect(css).toContain('url("/store/assets/fonts/Geist-Variable.woff2")');
    expect(css).not.toMatch(/url\("\/assets\//);
    expect(css).toContain("data:image/svg+xml");
  });

  it("without a base path nothing about the pages changes", async () => {
    const { app } = await freshApp();
    const html = (await app.inject({ method: "GET", url: "/login" })).body;
    expect(html).not.toContain("importmap");
    expect(html).not.toContain("__KOFRA_BASE");
    expect(html).toMatch(/src="\/assets\/login\.js"/);
    expect((await app.inject({ method: "GET", url: "/assets/kofra.css" })).body).toContain('url("/assets/fonts/Geist-Variable.woff2")');
  });

  it("transformed files still answer 304 and re-send when the path changes the content", async () => {
    const { app } = await store();
    const first = await app.inject({ method: "GET", url: "/store/login" });
    const etag = first.headers.etag as string;
    expect((await app.inject({ method: "GET", url: "/store/login", headers: { "if-none-match": etag } })).statusCode).toBe(304);
    const plain = await (await freshApp()).app.inject({ method: "GET", url: "/login" });
    expect(plain.headers.etag).not.toBe(etag);
  });

  it("the session cookie is scoped to the path, so it isn't sent to other apps on the host", async () => {
    const { app } = await store();
    const res = await app.inject({ method: "POST", url: "/store/api/v1/setup", payload: { ...SETUP }, headers: { "x-setup-token": TOKEN, origin: "http://localhost:80", host: "localhost:80", "content-type": "application/json" } });
    expect(res.statusCode).toBe(201);
    const cookie = ([] as string[]).concat(res.headers["set-cookie"] ?? []).find((c) => c.startsWith("kofra_session="))!;
    expect(cookie).toMatch(/Path=\/store(;|$)/);
    expect(cookie).not.toMatch(/Path=\/;/);
  });

  it("sign out clears the cookie on the same path", async () => {
    const { app } = await store();
    const admin = await setupStore(app);
    const out = await admin.post("/store/api/v1/auth/logout");
    const cookie = ([] as string[]).concat(out.headers["set-cookie"] ?? []).find((c) => c.startsWith("kofra_session="));
    expect(cookie ?? "").toMatch(/Path=\/store/);
  });

  it("URLs in API responses carry the path", async () => {
    const { app } = await store();
    const admin = await setupStore(app, { reviewMode: "auto", requireSignIn: false });
    await admin.post("/store/api/v1/apps", { slug: "rig-tool", name: "Rig Tool", type: "windows", summary: "s", description: "d" });
    expect((await admin.post("/store/api/v1/apps/rig-tool/releases", releaseForm("1.0.0", { "rig-1.0.0-x64.msi": "bytes" }))).statusCode).toBe(201);
    const shot = new FormData();
    shot.append("file", new Blob([new Uint8Array(PNG)], { type: "image/png" }), "s.png");
    await admin.post("/store/api/v1/apps/rig-tool/screenshots", shot);
    const detail = (await admin.get("/store/api/v1/apps/rig-tool")).json();
    expect(detail.screenshots[0].url).toMatch(/^\/store\/media\/screenshot\//);
    const fileId = detail.latest.files[0].id as string;
    if (detail.match) expect(detail.match.url).toBe(`/store/download/${fileId}`);
    expect((await admin.get(`/store/download/${fileId}`)).statusCode).toBe(200);
    expect((await admin.get(detail.screenshots[0].url)).statusCode).toBe(200);
    const list = (await admin.get("/store/api/v1/apps")).json();
    expect(JSON.stringify(list)).not.toMatch(/"(?:url|iconUrl)":"\/(?:media|download|apps)\//);
  });

  it("redirects stay under the path", async () => {
    const { app } = await store();
    const admin = await setupStore(app, { reviewMode: "auto", requireSignIn: false });
    const r = await admin.get("/store/pypi/simple");
    expect(r.statusCode).toBe(301);
    expect(r.headers.location).toBe("/store/pypi/simple/");
    await admin.post("/store/api/v1/apps", { slug: "bench-lib", name: "Bench Lib", type: "python", summary: "s", description: "d" });
    expect((await admin.post("/store/api/v1/apps/bench-lib/releases", releaseForm("1.2.0", { "bench_lib-1.2.0-py3-none-any.whl": "wheel bytes" }))).statusCode).toBe(201);
    expect((await admin.get("/store/pypi/simple/")).body).toContain('href="/store/pypi/simple/bench-lib/"');
    expect((await admin.get("/store/pypi/simple/bench-lib/")).body).toMatch(/href="\/store\/download\/[0-9a-f-]{36}\/bench_lib-1\.2\.0-py3-none-any\.whl#sha256=/);
  });

  it("the extension gallery's asset addresses carry the path, even without a public address", async () => {
    const { app } = await freshApp({ basePath: BASE, publicUrl: undefined });
    const admin = await setupStore(app, { reviewMode: "auto", requireSignIn: false });
    const res = await admin.post("/store/vscode/gallery/extensionquery", { filters: [{ criteria: [{ filterType: 8, value: "Microsoft.VisualStudio.Code" }], pageNumber: 1, pageSize: 5 }], flags: 914 }, { accept: "application/json" });
    expect(res.statusCode).toBe(200);
    expect(JSON.stringify(res.json())).not.toMatch(/localhost:80\/vscode/);
  });
});

describe("page helpers", () => {
  it("rewrite only root-relative links", () => {
    const html = baseHtml('<html><head><link rel="stylesheet" href="/theme.css"><link href="https://fonts.example.com/x.css"></head><body><a href="//cdn.example.com/x">x</a><img src="/media/icon/a"></body></html>', BASE);
    expect(html).toContain('href="/store/theme.css"');
    expect(html).toContain('href="https://fonts.example.com/x.css"');
    expect(html).toContain('href="//cdn.example.com/x"');
    expect(html).toContain('src="/store/media/icon/a"');
    expect(baseCss('a{background:url(/assets/x.png)} b{background:url("//x/y")} c{background:url(data:foo)}', BASE)).toBe('a{background:url(/store/assets/x.png)} b{background:url("//x/y")} c{background:url(data:foo)}');
  });
});
