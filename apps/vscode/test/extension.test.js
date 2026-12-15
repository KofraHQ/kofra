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
    version, TreeItem, ThemeIcon, EventEmitter, TreeItemCollapsibleState: { None: 0 }, ProgressLocation: { Notification: 15 }, ConfigurationTarget: { Global: 1 },
    MarkdownString: class { constructor(v) { this.value = v; } },
    Uri: { file: (f) => ({ fsPath: f }), parse: (s) => ({ toString: () => s }) },
    commands: {
      registerCommand: (id, fn) => { commands.set(id, fn); return { dispose() {} }; },
      executeCommand: async (id, ...args) => { if (id === "setContext") { contexts[args[0]] = args[1]; return; } executed.push([id, ...args]); if (commands.has(id)) return commands.get(id)(...args); },
    },
    window: {
      createTreeView: (_id, o) => { vscode.provider = o.treeDataProvider; return { dispose() {} }; },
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
    env: { openExternal: async () => true },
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
  const context = { subscriptions: [], globalStorageUri: { fsPath: dir }, secrets: { get: async (k) => secrets.get(k), store: async (k, v) => secrets.set(k, v), delete: async (k) => secrets.delete(k) } };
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

test("registers every command and shows the welcome state without a store", async () => {
  const fake = fakeVscode();
  await run(fake, store([v("1.0.0")]), async () => {
    for (const c of ["kofra.connect", "kofra.disconnect", "kofra.refresh", "kofra.search", "kofra.clearSearch", "kofra.updateAll", "kofra.install", "kofra.openPage"]) assert.ok(fake.commands.has(c), c);
    assert.equal(fake.contexts["kofra.connected"], false);
    assert.deepEqual(await fake.vscode.provider.getChildren(), []);
  });
  const manifest = require("../package.json");
  for (const c of manifest.contributes.commands) assert.ok(fake.commands.has(c.command), `${c.command} is declared but not registered`);
});

test("lists the store's extensions with their state", async () => {
  const fake = fakeVscode({ serverUrl: "https://s.example.com", installed: { "Acme.tool": "0.9.0" } });
  await run(fake, store([v("1.0.0")]), async () => {
    assert.equal(fake.contexts["kofra.connected"], true);
    assert.equal(fake.contexts["kofra.updates"], true);
    const [item] = await fake.vscode.provider.getChildren();
    assert.equal(item.label, "Tool");
    assert.match(item.description, /1\.0\.0 · update from 0\.9\.0/);
    assert.equal(item.contextValue, "kofra.update");
  });
});

test("installing downloads with the token, hands the file to VS Code, then removes it", async () => {
  const fake = fakeVscode({ serverUrl: "https://s.example.com" });
  const calls = [];
  const fetchImpl = async (url, init) => { calls.push([String(url), init?.headers?.authorization]); return store([v("1.0.0")])(url, init); };
  await run(fake, fetchImpl, async ({ dir }) => {
    const [item] = await fake.vscode.provider.getChildren();
    let handed;
    const orig = fake.vscode.commands.executeCommand;
    fake.vscode.commands.executeCommand = async (id, ...a) => { if (id === "workbench.extensions.installExtension") { handed = { file: a[0].fsPath, bytes: fs.readFileSync(a[0].fsPath, "utf8") }; return; } return orig(id, ...a); };
    await fake.commands.get("kofra.install")(item);
    assert.equal(handed.bytes, "PK-fake-vsix");
    assert.ok(handed.file.startsWith(dir));
    assert.equal(fs.existsSync(handed.file), false, "the downloaded file is cleaned up");
    const dl = calls.find((c) => c[0].includes("/asset/"));
    assert.equal(dl[1], "Bearer kfr_test");
    assert.ok(fake.messages.some((m) => m[0] === "info" && /Installed Tool 1\.0\.0/.test(m[1])));
  });
});

test("a store problem shows up in the view, not as a crash", async () => {
  const fake = fakeVscode({ serverUrl: "https://s.example.com" });
  await run(fake, async () => ({ ok: false, status: 401, json: async () => ({}) }), async () => {
    const [item] = await fake.vscode.provider.getChildren();
    assert.match(item.label, /read-only API token/);
  });
});
