"use strict";
const vscode = require("vscode");
const fs = require("node:fs");
const path = require("node:path");
const { downloadVsix, fetchAsset, iconDataUri, listExtensions, normalizeServer, statusOf, StoreError } = require("./gallery.js");
const { render: renderMarkdown } = require("./markdown.js");
const { page, placeholder } = require("./html.js");

const SECRET = "kofra.token";

function activate(context) {
  const state = { items: [], error: null, filter: "", loading: false };
  const busy = new Set();
  const icons = new Map(); // extension id + version -> data address, or null when it has none
  const panels = new Map(); // extension id -> { panel, detail, post }
  let listView;

  const server = () => {
    const s = vscode.workspace.getConfiguration("kofra").get("serverUrl");
    return s ? normalizeServer(s) : "";
  };
  const token = () => context.secrets.get(SECRET);
  const installedVersion = (id) => vscode.extensions.getExtension(id)?.packageJSON?.version;
  const setContext = (key, value) => vscode.commands.executeCommand("setContext", key, value);
  const statusFor = (e) => (e.incompatible && statusOf(e, installedVersion(e.id)) === "notInstalled" ? "incompatible" : statusOf(e, installedVersion(e.id)));
  const find = (id) => state.items.find((e) => e.id === id);
  const updatable = () => state.items.filter((e) => !e.incompatible && statusOf(e, installedVersion(e.id)) === "updateAvailable");

  const webviewHtml = (webview, { script, title, bodyClass }) => {
    const media = (f) => webview.asWebviewUri(vscode.Uri.joinPath(context.extensionUri, "media", f)).toString();
    return page({ cspSource: webview.cspSource, cssUri: media("ui.css"), scriptUri: media(script), title, bodyClass });
  };
  const webviewOptions = { enableScripts: true, localResourceRoots: [vscode.Uri.joinPath(context.extensionUri, "media")] };

  async function iconFor(e) {
    const key = `${e.id}@${e.version}`;
    if (icons.has(key)) return icons.get(key);
    let uri = null;
    if (e.iconUrl) {
      try { uri = iconDataUri(await fetchAsset({ url: e.iconUrl, token: await token(), maxBytes: 256 * 1024 })); } catch { uri = null; }
    }
    icons.set(key, uri);
    return uri;
  }

  /* ---------- the sidebar ---------- */
  function listState() {
    return {
      connected: !!server(), host: server().replace(/^https?:\/\//, ""), error: state.error, loading: state.loading, filter: state.filter,
      updates: updatable().length, busyAny: busy.size > 0,
      items: state.items.map((e) => ({
        id: e.id, displayName: e.displayName, publisher: e.publisher, version: e.version, description: e.description, installs: e.installs,
        rating: e.rating, ratingCount: e.ratingCount, engine: e.engine, status: statusFor(e), busy: busy.has(e.id),
        icon: icons.get(`${e.id}@${e.version}`) ?? null, ...placeholder(e.id, e.displayName),
      })),
    };
  }
  const pushList = () => { listView?.webview.postMessage({ type: "state", state: listState() }); };

  const listProvider = {
    resolveWebviewView(view) {
      listView = view;
      view.webview.options = webviewOptions;
      view.webview.html = webviewHtml(view.webview, { script: "list.js", title: "Kofra" });
      view.webview.onDidReceiveMessage((m) => onListMessage(m));
      view.onDidDispose?.(() => { if (listView === view) listView = undefined; });
    },
  };

  function onListMessage(m) {
    switch (m?.type) {
      case "ready": return pushList();
      case "refresh": return load();
      case "connect": return vscode.commands.executeCommand("kofra.connect");
      case "disconnect": return vscode.commands.executeCommand("kofra.disconnect");
      case "search": state.filter = String(m.text ?? "").trim().slice(0, 200); return load();
      case "updateAll": return vscode.commands.executeCommand("kofra.updateAll");
      case "install": { const e = find(m.id); return e && installOne(e); }
      case "open": return openDetail(String(m.id));
    }
  }

  async function load({ quiet = false } = {}) {
    const url = server();
    await setContext("kofra.connected", !!url);
    await setContext("kofra.filtered", !!state.filter);
    if (!url) { state.items = []; state.error = null; state.loading = false; await setContext("kofra.updates", false); pushList(); return; }
    state.loading = true; pushList();
    try {
      state.items = await listExtensions({ server: url, token: await token(), text: state.filter, vscodeVersion: vscode.version });
      state.error = null;
    } catch (err) {
      state.error = err instanceof StoreError ? err.message : `Something went wrong: ${err.message}`;
      if (!quiet) vscode.window.showErrorMessage(`Kofra: ${state.error}`);
    }
    state.loading = false;
    await setContext("kofra.updates", updatable().length > 0);
    pushList();
    for (const e of state.items) if (!icons.has(`${e.id}@${e.version}`)) iconFor(e).then(pushList);
    for (const id of panels.keys()) pushDetail(id);
  }

  /* ---------- the detail tab ---------- */
  async function detailState(e, entry) {
    const t = await token();
    const getText = async (url) => { try { return url ? renderMarkdown((await fetchAsset({ url, token: t, maxBytes: 2 * 1024 * 1024 })).toString("utf8")) : ""; } catch { return ""; } };
    if (entry.readme === undefined) {
      entry.readme = await getText(e.readmeUrl);
      entry.changelog = await getText(e.changelogUrl);
    }
    return {
      id: e.id, displayName: e.displayName, publisher: e.publisher, version: e.version, description: e.description, installs: e.installs,
      rating: e.rating, ratingCount: e.ratingCount, engine: e.engine, status: statusFor(e), installedVersion: installedVersion(e.id) ?? null,
      busy: busy.has(e.id), error: entry.error ?? null, vscodeVersion: vscode.version, host: server().replace(/^https?:\/\//, ""),
      published: e.published, updated: e.updated, categories: e.categories, tags: e.tags, dependencies: e.dependencies, versions: e.versions,
      readmeHtml: entry.readme, changelogHtml: entry.changelog, icon: await iconFor(e), ...placeholder(e.id, e.displayName),
    };
  }
  async function pushDetail(id) {
    const entry = panels.get(id), e = find(id);
    if (!entry || !e || !entry.ready) return;
    entry.panel.webview.postMessage({ type: "state", state: await detailState(e, entry) });
  }

  function openDetail(id) {
    const e = find(id);
    if (!e) return;
    const existing = panels.get(id);
    if (existing) { existing.panel.reveal(); return pushDetail(id); }
    const panel = vscode.window.createWebviewPanel("kofra.detail", e.displayName, vscode.ViewColumn.One, { ...webviewOptions, retainContextWhenHidden: true });
    const entry = { panel, ready: false };
    panels.set(id, entry);
    panel.webview.html = webviewHtml(panel.webview, { script: "detail.js", title: e.displayName, bodyClass: "detail" });
    panel.onDidDispose(() => panels.delete(id));
    panel.webview.onDidReceiveMessage(async (m) => {
      const cur = find(id);
      switch (m?.type) {
        case "ready": entry.ready = true; return pushDetail(id);
        case "install": if (cur) { const v = m.version ? cur.versions.find((x) => x.version === m.version) : null; await installOne(v ? { ...cur, version: v.version, downloadUrl: v.downloadUrl } : cur); } return;
        case "uninstall": await vscode.commands.executeCommand("workbench.extensions.uninstallExtension", id); return pushDetail(id);
        case "openStore": return vscode.commands.executeCommand("kofra.openPage", cur ?? { id });
        case "copy": return vscode.env.clipboard?.writeText(String(m.text ?? ""));
        case "link": { const url = String(m.url ?? ""); if (/^(https?:|mailto:)/i.test(url)) vscode.env.openExternal(vscode.Uri.parse(url)); return; }
      }
    });
    context.subscriptions.push(panel);
  }

  /* ---------- actions ---------- */
  async function install(e) {
    const dir = context.globalStorageUri.fsPath;
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, `${e.id}-${e.version}.vsix`);
    await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: `Installing ${e.displayName} ${e.version}` }, async () => {
      fs.writeFileSync(file, await downloadVsix({ url: e.downloadUrl, token: await token() }));
      try {
        await vscode.commands.executeCommand("workbench.extensions.installExtension", vscode.Uri.file(file));
      } finally {
        try { fs.unlinkSync(file); } catch { /* already gone */ }
      }
    });
  }

  async function installOne(e) {
    if (busy.has(e.id)) return;
    busy.add(e.id); pushList(); pushDetail(e.id);
    const entry = panels.get(e.id);
    if (entry) entry.error = null;
    try {
      await install(e);
      vscode.window.showInformationMessage(`Installed ${e.displayName} ${e.version}.`);
    } catch (err) {
      if (entry) entry.error = `Couldn't install: ${err.message}`;
      vscode.window.showErrorMessage(`Kofra: couldn't install ${e.displayName}. ${err.message}`);
    } finally {
      busy.delete(e.id);
    }
    await load({ quiet: true });
  }

  const pick = (arg) => arg?.extension ?? arg;

  context.subscriptions.push(
    vscode.window.registerWebviewViewProvider("kofra.extensions", listProvider),
    vscode.commands.registerCommand("kofra.install", (arg) => { const e = pick(arg); if (e) return installOne(find(e.id) ?? e); }),
    vscode.commands.registerCommand("kofra.open", async (id) => { if (!state.items.length && server()) await load({ quiet: true }); return openDetail(String(id)); }),
    vscode.commands.registerCommand("kofra.refresh", () => load()),
    vscode.commands.registerCommand("kofra.search", async () => {
      const text = await vscode.window.showInputBox({ prompt: "Search the store's extensions", value: state.filter });
      if (text === undefined) return;
      state.filter = text.trim();
      await load();
    }),
    vscode.commands.registerCommand("kofra.clearSearch", async () => { state.filter = ""; await load(); }),
    vscode.commands.registerCommand("kofra.updateAll", async () => {
      for (const e of updatable()) await installOne(e);
    }),
    vscode.commands.registerCommand("kofra.openPage", async (arg) => {
      const e = pick(arg);
      if (e) vscode.env.openExternal(vscode.Uri.parse(`${server()}/vscode/item?itemName=${encodeURIComponent(e.id)}`));
    }),
    vscode.commands.registerCommand("kofra.disconnect", async () => {
      await vscode.workspace.getConfiguration("kofra").update("serverUrl", "", vscode.ConfigurationTarget.Global);
      await context.secrets.delete(SECRET);
      state.filter = "";
      await load();
    }),
    vscode.commands.registerCommand("kofra.connect", async () => {
      const typed = await vscode.window.showInputBox({
        title: "Connect to a Kofra store (1 of 2)", prompt: "The store's address", placeHolder: "https://apps.example.com",
        value: server(), ignoreFocusOut: true, validateInput: (v) => { try { normalizeServer(v); return null; } catch (err) { return err.message; } },
      });
      if (!typed) return;
      const url = normalizeServer(typed);
      const secret = await vscode.window.showInputBox({
        title: "Connect to a Kofra store (2 of 2)", password: true, ignoreFocusOut: true,
        prompt: "A read-only API token (Account → API tokens in the store). Leave empty if the store doesn't need sign-in.",
      });
      if (secret === undefined) return;
      try {
        await listExtensions({ server: url, token: secret.trim() || undefined, vscodeVersion: vscode.version });
      } catch (err) {
        vscode.window.showErrorMessage(`Kofra: ${err.message}`);
        return;
      }
      await vscode.workspace.getConfiguration("kofra").update("serverUrl", url, vscode.ConfigurationTarget.Global);
      if (secret.trim()) await context.secrets.store(SECRET, secret.trim()); else await context.secrets.delete(SECRET);
      await load();
      vscode.window.showInformationMessage("Connected to your Kofra store.");
    }),
    vscode.workspace.onDidChangeConfiguration((e) => { if (e.affectsConfiguration("kofra.serverUrl")) load({ quiet: true }); }),
    vscode.extensions.onDidChange(() => { pushList(); for (const id of panels.keys()) pushDetail(id); }),
  );

  /* ---------- update checks ---------- */
  let notified = "";
  async function check() {
    await load({ quiet: true });
    const list = updatable();
    const key = list.map((e) => `${e.id}@${e.version}`).join(",");
    if (!list.length || key === notified) return;
    notified = key;
    const pickBtn = await vscode.window.showInformationMessage(
      `${list.length} update${list.length === 1 ? "" : "s"} available from your Kofra store: ${list.map((e) => e.displayName).join(", ")}.`, "Update all", "Later");
    if (pickBtn === "Update all") vscode.commands.executeCommand("kofra.updateAll");
  }
  check();
  const hours = vscode.workspace.getConfiguration("kofra").get("checkForUpdatesEveryHours") ?? 6;
  if (hours > 0) {
    const timer = setInterval(check, hours * 3600_000);
    context.subscriptions.push({ dispose: () => clearInterval(timer) });
  }
}

function deactivate() {}
module.exports = { activate, deactivate };
