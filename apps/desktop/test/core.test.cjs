"use strict";
const test = require("node:test");
const assert = require("node:assert");
const http = require("node:http");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { Desktop, compareVersions, navigationGuard } = require("../src/core.cjs");

const body = Buffer.from("pretend installer bytes ".repeat(4000));
const sha = createHash("sha256").update(body).digest("hex");
let server;
let base;
test.before(async () => {
  server = http.createServer((req, res) => {
    if (req.url === "/download/f1") { res.writeHead(200, { "content-length": body.length }); return res.end(body); }
    if (req.url === "/api/v1/apps/tool") { res.writeHead(200, { "content-type": "application/json" }); return res.end(JSON.stringify({ name: "Tool", latest: { version: "1.10.0" }, match: { id: "f2" } })); }
    res.writeHead(404); res.end();
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${server.address().port}`;
});
test.after(() => server.close());

const make = (platform, runs = []) => new Desktop({
  dataDir: fs.mkdtempSync(path.join(os.tmpdir(), "kofra-desktop-")),
  fetch,
  platform,
  run: async (cmd, args) => { runs.push([cmd, ...args]); return 0; },
  openPath: async (p) => { runs.push(["open", p]); return ""; },
  showInFolder: (p) => runs.push(["show", p]),
});

test("downloads, verifies and runs an MSI silently on Windows, then records it", async () => {
  const runs = [];
  const d = make("win32", runs);
  const progress = [];
  const r = await d.install({ slug: "tool", name: "Tool", version: "1.9.3", fileName: "tool-1.9.3-x64.msi", url: `${base}/download/f1`, sha256: sha, size: body.length }, (p) => progress.push(p));
  assert.equal(r.result, "installed");
  assert.deepEqual(runs[0].slice(0, 2), ["msiexec.exe", "/i"]);
  assert.ok(runs[0].includes("/passive"));
  assert.equal(fs.readFileSync(r.file).length, body.length);
  assert.ok(progress.some((p) => p.stage === "download" && p.progress === 1));
  assert.equal((await d.installed()).tool.version, "1.9.3");
  // 1.10.0 is newer than 1.9.3 even though it sorts lower as text.
  assert.deepEqual(await d.checkUpdates(base), [{ slug: "tool", name: "Tool", from: "1.9.3", to: "1.10.0", hasBuild: true }]);
});

test("refuses a file whose checksum doesn't match and leaves nothing behind", async () => {
  const runs = [];
  const d = make("win32", runs);
  await assert.rejects(
    d.install({ slug: "tool", name: "Tool", version: "1", fileName: "tool.msi", url: `${base}/download/f1`, sha256: "0".repeat(64) }),
    /checksum/,
  );
  assert.equal(runs.length, 0);
  assert.deepEqual(fs.readdirSync(d.downloads), []);
});

test("opens formats it can't install silently, and saves others", async () => {
  const runs = [];
  const d = make("darwin", runs);
  assert.equal((await d.install({ slug: "a", name: "A", version: "1", fileName: "a.dmg", url: `${base}/download/f1`, sha256: sha })).result, "opened");
  assert.equal((await d.install({ slug: "b", name: "B", version: "1", fileName: "b.txt", url: `${base}/download/f1`, sha256: sha })).result, "saved");
  assert.deepEqual(runs.map((r) => r[0]), ["open", "show"]);
});

test("compares versions numerically", () => {
  assert.equal(compareVersions("1.10.0", "1.9.9"), 1);
  assert.equal(compareVersions("2.0", "2.0.0"), 0);
  assert.equal(compareVersions("0.3.0", "0.3.1"), -1);
});

test("installs a .vsix into VS Code through its command line, and hands the file over when there is no editor", async () => {
  const code = "/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code";
  const runs = [];
  const d = new Desktop({
    dataDir: fs.mkdtempSync(path.join(os.tmpdir(), "kofra-desktop-")), fetch, platform: "darwin",
    exists: (p) => p === code, which: () => false,
    run: async (cmd, args) => { runs.push([cmd, ...args]); return 0; },
    openPath: async (p) => { runs.push(["open", p]); return ""; },
  });
  const info = { slug: "lens", name: "Lens", version: "0.9.4", fileName: "lens-0.9.4.vsix", url: `${base}/download/f1`, sha256: sha, size: body.length };
  const r = await d.install(info);
  assert.equal(r.result, "installed");
  assert.deepEqual(runs[0].slice(0, 2), [code, "--install-extension"]);
  assert.ok(runs[0].includes("--force"));
  assert.equal((await d.installed()).lens.version, "0.9.4");

  // A failing editor is reported, not hidden.
  const failing = new Desktop({ dataDir: fs.mkdtempSync(path.join(os.tmpdir(), "kofra-desktop-")), fetch, platform: "darwin", exists: (p) => p === code, which: () => false, run: async () => 1 });
  await assert.rejects(failing.install(info), /VS Code couldn't install the extension/);

  // No editor found: the OS opens the file.
  const none = [];
  const bare = new Desktop({ dataDir: fs.mkdtempSync(path.join(os.tmpdir(), "kofra-desktop-")), fetch, platform: "linux", exists: () => false, which: () => false, run: async () => 0, openPath: async (p) => { none.push(p); return ""; } });
  assert.equal((await bare.install(info)).result, "opened");
  assert.equal(none.length, 1);

  // Linux finds `code` on the PATH; Windows goes through cmd.exe.
  assert.deepEqual(new Desktop({ dataDir: os.tmpdir(), fetch, platform: "linux", exists: () => false, which: (b) => b === "code" || b === "codium" }).findEditors().map((e) => e.cmd), ["code", "codium"]);
  const winRuns = [];
  const win = new Desktop({ dataDir: fs.mkdtempSync(path.join(os.tmpdir(), "kofra-desktop-")), fetch, platform: "win32", exists: (p) => p.endsWith("code.cmd"), run: async (cmd, args) => { winRuns.push([cmd, ...args]); return 0; } });
  await win.install(info);
  assert.equal(winRuns[0][0], "cmd.exe");
  assert.match(winRuns[0][4], /code\.cmd" --install-extension ".*lens-0\.9\.4\.vsix" --force"$/);
});

test("the window stays on the store, except while signing in through a single sign-on provider", () => {
  const allow = navigationGuard(() => "https://apps.example.com");
  assert.equal(allow("https://apps.example.com/browse"), true);
  assert.equal(allow("https://login.example-idp.com/authorize"), false);
  assert.equal(allow("https://apps.example.com/api/v1/auth/oidc/start?next=%2F"), true);
  assert.equal(allow("https://login.example-idp.com/authorize"), true);
  assert.equal(allow("http://login.example-idp.com/insecure"), false);
  assert.equal(allow("https://apps.example.com/api/v1/auth/oidc/callback?code=x"), true);
  assert.equal(allow("https://login.example-idp.com/authorize"), false, "sign-in is over once back on the store");
  assert.equal(navigationGuard(() => undefined)("https://x.test/"), false);
});

test("finds editors by the target platform's paths, whatever system the code runs on", () => {
  const saved = process.env.LOCALAPPDATA;
  process.env.LOCALAPPDATA = "C:\\Users\\pat\\AppData\\Local";
  try {
    const win = "C:\\Users\\pat\\AppData\\Local\\Programs\\Microsoft VS Code\\bin\\code.cmd";
    const d = new Desktop({ dataDir: os.tmpdir(), fetch, platform: "win32", exists: (p) => p === win, which: () => false });
    assert.deepEqual(d.findEditors(), [{ name: "VS Code", cmd: win }]);
    const mac = "/Applications/VSCodium.app/Contents/Resources/app/bin/codium";
    const m = new Desktop({ dataDir: os.tmpdir(), fetch, platform: "darwin", exists: (p) => p === mac, which: () => false });
    assert.deepEqual(m.findEditors(), [{ name: "VSCodium", cmd: mac }]);
  } finally {
    if (saved === undefined) delete process.env.LOCALAPPDATA; else process.env.LOCALAPPDATA = saved;
  }
});
