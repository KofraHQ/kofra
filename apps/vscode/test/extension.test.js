"use strict";
/* Loads the real extension against a stand-in for the `vscode` module and drives it the way VS Code would. */
const test = require("node:test");
const assert = require("node:assert/strict");
const Module = require("node:module");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

function fakeVscode({ serverUrl = "", installed = {}, version = "1.90.0" } = {}) {
  const commands = new Map(), contexts = {}, messages = [], executed = [];
  const config = { serverUrl, checkForUpdatesEveryHours: 0 };
  class TreeItem { constructor(label) { this.label = label; } }
  class ThemeIcon { constructor(id) { this.id = id; } }
  class EventEmitter { constructor() { this.l = []; this.event = (f) => { this.l.push(f); return { dispose() {} }; }; } fire() { this.l.forEach((f) => f()); } }
  const vscode = {
    panels: [], ViewColumn: { One: 1 },
    version, TreeItem, ThemeIcon, EventEmitter, TreeItemCollapsibleState: { None: 0 }, ProgressLocation: { Notification: 15 }, ConfigurationTarget: { Global: 1 },
    MarkdownString: class { constructor(v) { this.value = v; } },
    Uri: { file: (f) => ({ fsPath: f }), parse: (s) => ({ toString: () => s }), joinPath: (b, ...p) => ({ path: [b.path, ...p].join("/") }) },
    commands: {
      registerCommand: (id, fn) => { commands.set(id, fn); return { dispose() {} }; },
      executeCommand: async (id, ...args) => { if (id === "setContext") { contexts[args[0]] = args[1]; return; } executed.push([id, ...args]); if (commands.has(id)) return commands.get(id)(...args); },
    },
    window: {
      registerWebviewViewProvider: (_id, p) => { vscode.viewProvider = p; return { dispose() {} }; },
      createWebviewPanel: (_t, title) => {
        const listeners = [], posted = [];
        const panel = { title, posted, send: (m) => Promise.all(listeners.map((f) => f(m))), revealed: 0, reveal() { this.revealed++; }, onDidDispose: () => ({ dispose() {} }), dispose() {},
          webview: { html: "", cspSource: "vscode-resource:", asWebviewUri: (u) => ({ toString: () => `vscode-resource:${u.path}` }), postMessage: async (m) => { posted.push(m); return true; }, onDidReceiveMessage: (f) => { listeners.push(f); return { dispose() {} }; } } };
        vscode.panels.push(panel); return panel;
      },
      showInformationMessage: async (m, ...btn) => { messages.push(["info", m]); return undefined; },
      showErrorMessage: async (m) => { messages.push(["error", m]); },
      withProgress: async (_o, f) => f(),
      showInputBox: async () => undefined,
    },
    workspace: {
      getConfiguration: () => ({ get: (k) => config[k], update: async (k, v) => { config[k] = v; } }),
      onDidChangeConfiguration: () => ({ dispose() {} }),
    },
    extensions: { getExtension: (id) => (installed[id] ? { packageJSON: { version: installed[id] } } : undefined), onDidChange: () => ({ dispose() {} }) },
    env: { openExternal: async (u) => { vscode.opened.push(String(u)); return true; }, clipboard: { writeText: async () => {} } },
    opened: [],
  };
  return { vscode, commands, contexts, messages, executed, config };
}

async function run(fake, fetchImpl, body) {
  const realLoad = Module._load, realFetch = global.fetch;
  Module._load = function (request, ...rest) { return request === "vscode" ? fake.vscode : realLoad.call(this, request, ...rest); };
  global.fetch = fetchImpl;
  for (const k of Object.keys(require.cache)) if (k.includes(`${path.sep}vscode${path.sep}src${path.sep}`)) delete require.cache[k];
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kofra-ext-"));
  const secrets = new Map([["kofra.token", "kfr_test"]]);
  const context = { subscriptions: [], extensionUri: { path: "/ext" }, globalStorageUri: { fsPath: dir }, secrets: { get: async (k) => secrets.get(k), store: async (k, v) => secrets.set(k, v), delete: async (k) => secrets.delete(k) } };
  try {
    require("../src/extension.js").activate(context);
    await new Promise((r) => setTimeout(r, 30));
    await body({ context, dir });
  } finally { Module._load = realLoad; global.fetch = realFetch; fs.rmSync(dir, { recursive: true, force: true }); }
}

const store = (versions) => async (url, init) => {
  if (String(url).endsWith("/extensionquery")) {
    return { ok: true, status: 200, json: async () => ({ results: [{ extensions: [{ publisher: { publisherName: "Acme" }, extensionName: "tool", displayName: "Tool", shortDescription: "d", statistics: [], versions }] }] }) };
  }
  return { ok: true, status: 200, arrayBuffer: async () => Buffer.from("PK-fake-vsix") };
};
const v = (version) => ({ version, properties: [{ key: "Microsoft.VisualStudio.Code.Engine", value: "^1.80.0" }], files: [{ assetType: "Microsoft.VisualStudio.Services.VSIXPackage", source: `https://s.example.com/vscode/asset/Acme/tool/${version}/Microsoft.VisualStudio.Services.VSIXPackage` }] });


function sidebar(fake) {
  const posted = [], listeners = [];
  const view = { webview: { html: "", options: null, cspSource: "vscode-resource:", asWebviewUri: (u) => ({ toString: () => `vscode-resource:${u.path}` }), postMessage: async (m) => { posted.push(m); return true; }, onDidReceiveMessage: (f) => { listeners.push(f); return { dispose() {} }; } }, onDidDispose() {} };
  fake.vscode.viewProvider.resolveWebviewView(view);
  return { view, posted, send: (m) => Promise.all(listeners.map((f) => f(m))), last: () => posted.filter((m) => m.type === "state").at(-1)?.state };
}
const settle = () => new Promise((r) => setTimeout(r, 40));

test("registers every command and the sidebar view", async () => {
  const fake = fakeVscode();
  await run(fake, store([v("1.0.0")]), async () => {
    assert.equal(fake.contexts["kofra.connected"], false);
    assert.ok(fake.vscode.viewProvider);
  });
  const manifest = require("../package.json");
  for (const c of manifest.contributes.commands) assert.ok(fake.commands.has(c.command), `${c.command} is declared but not registered`);
  assert.equal(manifest.contributes.views.kofra[0].type, "webview");
});

test("the sidebar page locks down what can run and shows the not-connected state", async () => {
  const fake = fakeVscode();
  await run(fake, store([v("1.0.0")]), async () => {
    const sb = sidebar(fake);
    assert.match(sb.view.webview.html, /Content-Security-Policy/);
    assert.match(sb.view.webview.html, /default-src 'none'; img-src data:;/);
    assert.match(sb.view.webview.html, /script-src 'nonce-[A-Za-z0-9+/=]+'/);
    await sb.send({ type: "ready" });
    assert.equal(sb.last().connected, false);
    assert.deepEqual(sb.last().items, []);
  });
});

test("the sidebar lists the store's extensions with their state, a colour and initials", async () => {
  const fake = fakeVscode({ serverUrl: "https://s.example.com", installed: { "Acme.tool": "0.9.0" } });
  await run(fake, store([v("1.0.0")]), async () => {
    const sb = sidebar(fake);
    await sb.send({ type: "ready" });
    const s = sb.last();
    assert.equal(s.connected, true);
    assert.equal(s.host, "s.example.com");
    assert.equal(s.updates, 1);
    assert.equal(fake.contexts["kofra.updates"], true);
    assert.equal(s.items[0].displayName, "Tool");
    assert.equal(s.items[0].status, "updateAvailable");
    assert.match(s.items[0].color, /^#[0-9a-f]{6}$/);
    assert.equal(s.items[0].initials, "T");
  });
});

test("installing from the sidebar downloads with the token, hands the file to VS Code, then removes it", async () => {
  const fake = fakeVscode({ serverUrl: "https://s.example.com" });
  const calls = [];
  const fetchImpl = async (url, init) => { calls.push([String(url), init?.headers?.authorization]); return store([v("1.0.0")])(url, init); };
  await run(fake, fetchImpl, async ({ dir }) => {
    const sb = sidebar(fake);
    await sb.send({ type: "ready" });
    let handed;
    const orig = fake.vscode.commands.executeCommand;
    fake.vscode.commands.executeCommand = async (id, ...a) => { if (id === "workbench.extensions.installExtension") { handed = { file: a[0].fsPath, bytes: fs.readFileSync(a[0].fsPath, "utf8") }; return; } return orig(id, ...a); };
    await sb.send({ type: "install", id: "Acme.tool" });
    assert.equal(handed.bytes, "PK-fake-vsix");
    assert.ok(handed.file.startsWith(dir));
    assert.equal(fs.existsSync(handed.file), false, "the downloaded file is cleaned up");
    assert.equal(calls.find((c) => c[0].includes("/asset/"))[1], "Bearer kfr_test");
    assert.ok(fake.messages.some((m) => m[0] === "info" && /Installed Tool 1\.0\.0/.test(m[1])));
  });
});

test("opening an extension shows its detail tab with README, versions and install details", async () => {
  const fake = fakeVscode({ serverUrl: "https://s.example.com", installed: { "Acme.tool": "1.0.0" }, version: "1.90.0" });
  const withDocs = (ver) => ({ ...v(ver), files: [...v(ver).files,
    { assetType: "Microsoft.VisualStudio.Services.Icons.Default", source: `https://s.example.com/vscode/asset/Acme/tool/${ver}/Microsoft.VisualStudio.Services.Icons.Default` },
    { assetType: "Microsoft.VisualStudio.Services.Content.Details", source: `https://s.example.com/vscode/asset/Acme/tool/${ver}/Microsoft.VisualStudio.Services.Content.Details` }] });
  const png = Buffer.from("89504e470d0a1a0a0000000d49484452", "hex");
  const fetchImpl = async (url, init) => {
    if (String(url).includes("Icons.Default")) return { ok: true, status: 200, arrayBuffer: async () => png };
    if (String(url).includes("Content.Details")) return { ok: true, status: 200, arrayBuffer: async () => Buffer.from("# Tool\n\nDoes <script>alert(1)</script> things.\n\n[home](https://example.com)") };
    return store([withDocs("1.1.0"), withDocs("1.0.0")])(url, init);
  };
  await run(fake, fetchImpl, async () => {
    const sb = sidebar(fake);
    await sb.send({ type: "ready" });
    await settle();
    assert.match(sb.last().items[0].icon, /^data:image\/png;base64,/);
    await sb.send({ type: "open", id: "Acme.tool" });
    const panel = fake.vscode.panels[0];
    assert.match(panel.webview.html, /detail\.js/);
    await panel.send({ type: "ready" });
    const d = panel.posted.filter((m) => m.type === "state").at(-1).state;
    assert.equal(d.status, "updateAvailable");
    assert.equal(d.installedVersion, "1.0.0");
    assert.equal(d.vscodeVersion, "1.90.0");
    assert.deepEqual(d.versions.map((x) => x.version), ["1.1.0", "1.0.0"]);
    assert.match(d.readmeHtml, /<h2>Tool<\/h2>/);
    assert.ok(!d.readmeHtml.includes("<script"), "README markup can't inject a script");
    assert.match(d.icon, /^data:image\/png/);
    // opening it again reuses the tab
    await sb.send({ type: "open", id: "Acme.tool" });
    assert.equal(fake.vscode.panels.length, 1);
    assert.equal(panel.revealed, 1);
    // links only open if they are web or mail addresses
    await panel.send({ type: "link", url: "https://example.com" });
    await panel.send({ type: "link", url: "javascript:alert(1)" });
    await panel.send({ type: "link", url: "file:///etc/passwd" });
    assert.deepEqual(fake.vscode.opened, ["https://example.com"]);
    // uninstall goes through VS Code
    await panel.send({ type: "uninstall" });
    assert.ok(fake.executed.some((c) => c[0] === "workbench.extensions.uninstallExtension" && c[1] === "Acme.tool"));
  });
});

test("installing an older version from the versions tab downloads that version", async () => {
  const fake = fakeVscode({ serverUrl: "https://s.example.com" });
  const urls = [];
  const fetchImpl = async (url, init) => { urls.push(String(url)); return store([v("1.1.0"), v("1.0.0")])(url, init); };
  await run(fake, fetchImpl, async () => {
    const sb = sidebar(fake);
    await sb.send({ type: "ready" });
    await sb.send({ type: "open", id: "Acme.tool" });
    const panel = fake.vscode.panels[0];
    await panel.send({ type: "ready" });
    await panel.send({ type: "install", version: "1.0.0" });
    assert.ok(urls.some((u) => u.includes("/Acme/tool/1.0.0/")));
    assert.ok(!urls.some((u) => u.includes("/Acme/tool/1.1.0/Microsoft.VisualStudio.Services.VSIXPackage")));
  });
});

test("a store problem shows up in the sidebar, not as a crash", async () => {
  const fake = fakeVscode({ serverUrl: "https://s.example.com" });
  await run(fake, async () => ({ ok: false, status: 401, json: async () => ({}) }), async () => {
    const sb = sidebar(fake);
    await sb.send({ type: "ready" });
    assert.match(sb.last().error, /read-only API token/);
  });
});
