"use strict";
/* Loads the real extension against a stand-in for the `vscode` module and drives it the way VS Code would. */
const test = require("node:test");
const assert = require("node:assert/strict");
const Module = require("node:module");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { randomUUID } = require("node:crypto");

// Made fresh for each run, so no password is written in the test code.
const RIGHT = randomUUID(), WRONG = randomUUID();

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
      withProgress: async (_o, f) => f({ report() {} }, { isCancellationRequested: false }),
      // Tests queue the answers a person would give, in order.
      answers: [],
      showInputBox: async (o) => { vscode.asked.push(o); return vscode.window.answers.shift(); },
      showQuickPick: async (items, o) => { vscode.picked.push({ items, o }); const want = vscode.window.answers.shift(); return items.find((i) => i.id === want); },
    },
    workspace: {
      getConfiguration: () => ({ get: (k) => config[k], update: async (k, v) => { config[k] = v; } }),
      onDidChangeConfiguration: () => ({ dispose() {} }),
    },
    extensions: { getExtension: (id) => (installed[id] ? { packageJSON: { version: installed[id] } } : undefined), onDidChange: () => ({ dispose() {} }) },
    env: { openExternal: async (u) => { vscode.opened.push(String(u)); return true; }, clipboard: { writeText: async () => {} } },
    opened: [], asked: [], picked: [],
  };
  return { vscode, commands, contexts, messages, executed, config };
}

async function run(fake, fetchImpl, body, { secrets: initialSecrets = [["kofra.token", "kfr_test"]], globalState: initialState = [] } = {}) {
  const realLoad = Module._load, realFetch = global.fetch;
  Module._load = function (request, ...rest) { return request === "vscode" ? fake.vscode : realLoad.call(this, request, ...rest); };
  global.fetch = fetchImpl;
  for (const k of Object.keys(require.cache)) if (k.includes(`${path.sep}vscode${path.sep}src${path.sep}`)) delete require.cache[k];
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kofra-ext-"));
  const secrets = new Map(initialSecrets);
  const globalState = new Map(initialState);
  const context = { subscriptions: [], extensionUri: { path: "/ext" }, globalStorageUri: { fsPath: dir },
    secrets: { get: async (k) => secrets.get(k), store: async (k, v) => secrets.set(k, v), delete: async (k) => secrets.delete(k) },
    globalState: { get: (k) => globalState.get(k), update: async (k, v) => { if (v === undefined) globalState.delete(k); else globalState.set(k, v); } } };
  try {
    require("../src/extension.js").activate(context);
    await new Promise((r) => setTimeout(r, 30));
    await body({ context, dir, secrets, globalState });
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
    assert.match(sb.last().error, /sign in/i);
    assert.equal(sb.last().needsSignIn, true);
  });
});

/* ---------- connecting and signing in ---------- */

const json = (status, body) => ({ ok: status >= 200 && status < 300, status, json: async () => body });
/** A store that knows one account and records what it was asked. */
function storeWithSignIn({ requireSignIn = true, ldap = null, oidc = null, approveAfter = 1 } = {}) {
  const calls = [];
  let polls = 0;
  const fetchImpl = async (url, init = {}) => {
    const u = String(url), body = init.body ? JSON.parse(init.body) : undefined, auth = init.headers?.authorization;
    calls.push({ url: u, method: init.method ?? "GET", body, auth });
    if (u.endsWith("/api/v1/store")) return json(200, { name: "Acme Tools", tagline: "Our tools", requireSignIn, logo: null });
    if (u.endsWith("/api/v1/auth/methods")) return json(200, { password: true, ldap: ldap && { label: ldap }, oidc: oidc && { label: oidc } });
    if (u.endsWith("/api/v1/auth/token")) {
      return body.password === RIGHT ? json(201, { token: "kfr_fromPassword", tokenId: "t1", expiresAt: "2027-06-01T00:00:00Z", user: { name: "Ada", email: "ada@example.com" } })
        : json(401, { title: "Unauthorized", status: 401, detail: "Wrong username or password" });
    }
    if (u.endsWith("/api/v1/auth/device")) return json(201, { deviceCode: "d".repeat(43), userCode: "BCDF-GHJK", verificationPath: "/connect", interval: 0.01, expiresIn: 60 });
    if (u.endsWith("/api/v1/auth/device/token")) {
      return ++polls > approveAfter ? json(200, { status: "approved", token: "kfr_fromBrowser", tokenId: "t2", expiresAt: null, user: { name: null, email: "sso@example.com" } }) : json(200, { status: "pending" });
    }
    if (u.endsWith("/api/v1/me")) return auth === "Bearer kfr_pasted" ? json(200, { user: { name: "Pat", email: "pat@example.com" } }) : json(401, {});
    if (u.endsWith("/api/v1/tokens/current")) return json(200, { ok: true });
    if (u.endsWith("/extensionquery")) {
      if (requireSignIn && !auth) return json(401, {});
      return json(200, { results: [{ extensions: [] }] });
    }
    return json(404, {});
  };
  return { fetchImpl, calls, polls: () => polls };
}

test("connecting asks for the address, shows the store's name and its sign-in choices, and signs in with a password", async () => {
  const fake = fakeVscode();
  const s = storeWithSignIn({ ldap: "Company directory" });
  await run(fake, s.fetchImpl, async ({ secrets, globalState }) => {
    fake.vscode.window.answers.push("https://s.example.com/store/", "password", "ada", WRONG, RIGHT);
    await fake.commands.get("kofra.connect")();
    const pick = fake.vscode.picked[0];
    assert.equal(pick.o.title, "Connect to Acme Tools");
    assert.deepEqual(pick.items.map((i) => i.id), ["password", "browser", "token"], "no anonymous choice when the store needs sign-in");
    assert.match(pick.items[0].detail, /Company directory/);
    // A wrong password asks again with the reason, and the right one signs in.
    assert.match(fake.vscode.asked.at(-1).prompt, /Wrong username or password/);
    const tokenCall = s.calls.filter((c) => c.url.endsWith("/api/v1/auth/token")).at(-1);
    assert.equal(tokenCall.url, "https://s.example.com/store/api/v1/auth/token", "keeps the store's path");
    assert.deepEqual({ u: tokenCall.body.username, p: tokenCall.body.password }, { u: "ada", p: RIGHT });
    assert.match(tokenCall.body.client, /^VS Code on /);
    assert.equal(secrets.get("kofra.token"), "kfr_fromPassword");
    assert.equal(fake.config.serverUrl, "https://s.example.com/store");
    assert.deepEqual(globalState.get("kofra.account").user, { name: "Ada", email: "ada@example.com" });
    assert.ok(fake.messages.some((m) => m[0] === "info" && m[1] === "Signed in to Acme Tools as Ada."));
    const sb = sidebar(fake);
    await sb.send({ type: "ready" });
    assert.equal(sb.last().storeName, "Acme Tools");
    assert.equal(sb.last().user, "Ada");
    assert.equal(sb.last().signedIn, true);
  }, { secrets: [] });
});

test("signing in in the browser opens the approval page with the code and collects the token", async () => {
  const fake = fakeVscode();
  const s = storeWithSignIn({ oidc: "Okta", approveAfter: 2 });
  await run(fake, s.fetchImpl, async ({ secrets, globalState }) => {
    fake.vscode.window.answers.push("https://s.example.com", "browser");
    await fake.commands.get("kofra.connect")();
    assert.equal(fake.vscode.picked[0].items[0].id, "browser", "single sign-on comes first when the store has it");
    assert.match(fake.vscode.picked[0].items[0].label, /Okta/);
    assert.deepEqual(fake.vscode.opened, ["https://s.example.com/connect?code=BCDF-GHJK"]);
    assert.equal(s.polls(), 3);
    assert.equal(secrets.get("kofra.token"), "kfr_fromBrowser");
    assert.equal(globalState.get("kofra.account").method, "browser");
  }, { secrets: [] });
});

test("a pasted API token is checked before it is saved", async () => {
  const fake = fakeVscode();
  const s = storeWithSignIn();
  await run(fake, s.fetchImpl, async ({ secrets }) => {
    fake.vscode.window.answers.push("https://s.example.com", "token", "kfr_wrong");
    await fake.commands.get("kofra.connect")();
    assert.equal(secrets.has("kofra.token"), false);
    assert.ok(fake.messages.some((m) => m[0] === "error" && /didn't accept that token/.test(m[1])));
    assert.equal(fake.config.serverUrl, "");
    fake.vscode.window.answers.push("https://s.example.com", "token", "kfr_pasted");
    await fake.commands.get("kofra.connect")();
    assert.equal(secrets.get("kofra.token"), "kfr_pasted");
  }, { secrets: [] });
});

test("a store open to everyone can be used without signing in", async () => {
  const fake = fakeVscode();
  const s = storeWithSignIn({ requireSignIn: false });
  await run(fake, s.fetchImpl, async ({ secrets }) => {
    fake.vscode.window.answers.push("https://s.example.com", "anonymous");
    await fake.commands.get("kofra.connect")();
    assert.ok(fake.vscode.picked[0].items.some((i) => i.id === "anonymous"));
    assert.equal(secrets.has("kofra.token"), false);
    assert.equal(fake.config.serverUrl, "https://s.example.com");
    assert.ok(fake.messages.some((m) => m[1] === "Connected to Acme Tools."));
  }, { secrets: [] });
});

test("an address that isn't a Kofra store is refused before anything is saved", async () => {
  const fake = fakeVscode();
  await run(fake, async () => json(404, {}), async () => {
    fake.vscode.window.answers.push("https://example.com");
    await fake.commands.get("kofra.connect")();
    assert.equal(fake.vscode.picked.length, 0);
    assert.ok(fake.messages.some((m) => m[0] === "error" && /doesn't look like a Kofra store/.test(m[1])));
    assert.equal(fake.config.serverUrl, "");
  }, { secrets: [] });
});

test("signing out deletes the token on the store and forgets everything", async () => {
  const fake = fakeVscode({ serverUrl: "https://s.example.com" });
  const s = storeWithSignIn();
  const saved = { server: "https://s.example.com", storeName: "Acme Tools", user: { name: "Ada", email: "ada@example.com" }, method: "password" };
  await run(fake, s.fetchImpl, async ({ secrets, globalState }) => {
    await fake.commands.get("kofra.disconnect")();
    const del = s.calls.find((c) => c.url.endsWith("/api/v1/tokens/current"));
    assert.equal(del.method, "DELETE");
    assert.equal(del.auth, "Bearer kfr_signedIn");
    assert.equal(secrets.has("kofra.token"), false);
    assert.equal(globalState.has("kofra.account"), false);
    assert.equal(fake.config.serverUrl, "");
  }, { secrets: [["kofra.token", "kfr_signedIn"]], globalState: [["kofra.account", saved]] });
});

test("a pasted token is not deleted on the store when signing out", async () => {
  const fake = fakeVscode({ serverUrl: "https://s.example.com" });
  const s = storeWithSignIn();
  const saved = { server: "https://s.example.com", storeName: "Acme Tools", user: { name: "Pat", email: "pat@example.com" }, method: "token" };
  await run(fake, s.fetchImpl, async ({ secrets }) => {
    await fake.commands.get("kofra.disconnect")();
    assert.ok(!s.calls.some((c) => c.url.endsWith("/api/v1/tokens/current")));
    assert.equal(secrets.has("kofra.token"), false);
  }, { secrets: [["kofra.token", "kfr_pasted"]], globalState: [["kofra.account", saved]] });
});
