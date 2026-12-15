"use strict";
const vscode = require("vscode");
const fs = require("node:fs");
const path = require("node:path");
const { downloadVsix, listExtensions, normalizeServer, statusOf, StoreError } = require("./gallery.js");

const SECRET = "kofra.token";

function activate(context) {
  const state = { items: [], error: null, filter: "", loading: false };
  const changed = new vscode.EventEmitter();

  const server = () => {
    const s = vscode.workspace.getConfiguration("kofra").get("serverUrl");
    return s ? normalizeServer(s) : "";
  };
  const token = () => context.secrets.get(SECRET);
  const installedVersion = (id) => vscode.extensions.getExtension(id)?.packageJSON?.version;
  const setContext = (key, value) => vscode.commands.executeCommand("setContext", key, value);

  async function load({ quiet = false } = {}) {
    const url = server();
    await setContext("kofra.connected", !!url);
    await setContext("kofra.filtered", !!state.filter);
    if (!url) { state.items = []; state.error = null; await setContext("kofra.updates", false); changed.fire(); return; }
    state.loading = true; changed.fire();
    try {
      state.items = await listExtensions({ server: url, token: await token(), text: state.filter, vscodeVersion: vscode.version });
      state.error = null;
    } catch (err) {
      state.error = err instanceof StoreError ? err.message : `Something went wrong: ${err.message}`;
      if (!quiet) vscode.window.showErrorMessage(`Kofra: ${state.error}`);
    }
    state.loading = false;
    await setContext("kofra.updates", updatable().length > 0);
    changed.fire();
  }
  const updatable = () => state.items.filter((e) => !e.incompatible && statusOf(e, installedVersion(e.id)) === "updateAvailable");

  /* ---------- the tree ---------- */
  const provider = {
    onDidChangeTreeData: changed.event,
    getTreeItem: (e) => e,
    getChildren(parent) {
      if (parent) return [];
      if (!server()) return [];
      if (state.error) {
        const item = new vscode.TreeItem(state.error);
        item.iconPath = new vscode.ThemeIcon("warning");
        item.command = { command: "kofra.connect", title: "Connect" };
        item.tooltip = "Select to check the address and token";
        return [item];
      }
      if (state.loading && !state.items.length) return [Object.assign(new vscode.TreeItem("Loading…"), { iconPath: new vscode.ThemeIcon("loading~spin") })];
      if (!state.items.length) return [new vscode.TreeItem(state.filter ? `Nothing matches “${state.filter}”.` : "The store has no extensions yet.")];
      return state.items.map(toItem);
    },
  };

  function toItem(e) {
    const status = e.incompatible ? "incompatible" : statusOf(e, installedVersion(e.id));
    const item = new vscode.TreeItem(e.displayName, vscode.TreeItemCollapsibleState.None);
    const label = { notInstalled: "", upToDate: "installed", updateAvailable: `update from ${installedVersion(e.id)}`, incompatible: `needs VS Code ${e.engine}` }[status];
    item.description = `${e.version}${label ? ` · ${label}` : ""}`;
    item.iconPath = new vscode.ThemeIcon({ notInstalled: "extensions", upToDate: "check", updateAvailable: "arrow-circle-up", incompatible: "circle-slash" }[status]);
    item.contextValue = { notInstalled: "kofra.new", upToDate: "kofra.done", updateAvailable: "kofra.update", incompatible: "kofra.done" }[status];
    const md = new vscode.MarkdownString(`**${e.displayName}** ${e.version}\n\n${e.description}\n\n\`${e.id}\``);
    item.tooltip = md;
    item.extension = e;
    item.id = e.id;
    return item;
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
    try {
      await install(e);
      vscode.window.showInformationMessage(`Installed ${e.displayName} ${e.version}.`);
    } catch (err) {
      vscode.window.showErrorMessage(`Kofra: couldn't install ${e.displayName}. ${err.message}`);
    }
    await load({ quiet: true });
  }

  const pick = (arg) => arg?.extension ?? arg;

  context.subscriptions.push(
    vscode.window.createTreeView("kofra.extensions", { treeDataProvider: provider }),
    vscode.commands.registerCommand("kofra.install", (arg) => { const e = pick(arg); if (e) return installOne(e); }),
    vscode.commands.registerCommand("kofra.refresh", () => load()),
    vscode.commands.registerCommand("kofra.search", async () => {
      const text = await vscode.window.showInputBox({ prompt: "Search the store's extensions", value: state.filter });
      if (text === undefined) return;
      state.filter = text.trim();
      await load();
    }),
    vscode.commands.registerCommand("kofra.clearSearch", async () => { state.filter = ""; await load(); }),
    vscode.commands.registerCommand("kofra.updateAll", async () => {
      const list = updatable();
      for (const e of list) await installOne(e);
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
    vscode.extensions.onDidChange(() => changed.fire()),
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
