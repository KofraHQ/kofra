"use strict";
const vscode = require("vscode");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { downloadVsix, fetchAsset, iconDataUri, listExtensions, normalizeServer, statusOf, StoreError } = require("./gallery.js");
const { render: renderMarkdown } = require("./markdown.js");
const account = require("./account.js");
const { page, placeholder } = require("./html.js");
const { brandColors } = require("./brand.js");

const TOKEN_KEY = "kofra.token";
/** What we know about the connected store and who is signed in: { server, storeName, tagline, logoUrl, brand, user, method, expiresAt }. */
const ACCOUNT = "kofra.account";

function activate(context) {
  const state = { items: [], error: null, needsSignIn: false, filter: "", loading: false };
  let logo = { url: null, data: null };
  const busy = new Set();
  const icons = new Map(); // extension id + version -> data address, or null when it has none
  const panels = new Map(); // extension id -> { panel, detail, post }
  let listView;

  const server = () => {
    const s = vscode.workspace.getConfiguration("kofra").get("serverUrl");
    return s ? normalizeServer(s) : "";
  };
  const token = () => context.secrets.get(TOKEN_KEY);
  // Only trust what was saved for the address that is configured now (someone may have edited the setting).
  const who = () => { const a = context.globalState.get(ACCOUNT); return a && a.server === server() ? a : null; };
  const clientName = () => `VS Code on ${os.hostname().replace(/[^\w.-]/g, "").slice(0, 40) || "this computer"}`;
  const installedVersion = (id) => vscode.extensions.getExtension(id)?.packageJSON?.version;
  const setContext = (key, value) => vscode.commands.executeCommand("setContext", key, value);
  const statusFor = (e) => (e.incompatible && statusOf(e, installedVersion(e.id)) === "notInstalled" ? "incompatible" : statusOf(e, installedVersion(e.id)));
  const find = (id) => state.items.find((e) => e.id === id);
  const updatable = () => state.items.filter((e) => !e.incompatible && statusOf(e, installedVersion(e.id)) === "updateAvailable");

  const webviewHtml = (webview, { script, title, bodyClass }) => {
    const media = (f) => webview.asWebviewUri(vscode.Uri.joinPath(context.extensionUri, "media", f)).toString();
    return page({ cspSource: webview.cspSource, cssUri: media("ui.css"), scriptUri: [media("common.js"), media(script)], title, bodyClass });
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

  async function storeLogo() {
    const a = who();
    if (!a?.logoUrl) return null;
    if (logo.url !== a.logoUrl) {
      logo = { url: a.logoUrl, data: null };
      try { logo.data = iconDataUri(await fetchAsset({ url: a.logoUrl, maxBytes: 512 * 1024 })); } catch { logo.data = null; }
    }
    return logo.data;
  }

  /* ---------- the sidebar ---------- */
  function listState() {
    const a = who();
    return {
      connected: !!server(), host: server().replace(/^https?:\/\//, ""), error: state.error, needsSignIn: state.needsSignIn, loading: state.loading, filter: state.filter,
      brand: brandColors(a?.brand), storeName: a?.storeName ?? null, storeLogo: a?.logoUrl && logo.url === a.logoUrl ? logo.data : null,
      user: a?.user ? (a.user.name || a.user.email) : null, signedIn: !!a?.user,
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
      case "signIn": return vscode.commands.executeCommand("kofra.signIn");
      case "search": state.filter = String(m.text ?? "").trim().slice(0, 200); return load({ store: false });
      case "updateAll": return vscode.commands.executeCommand("kofra.updateAll");
      case "install": { const e = find(m.id); return e && installOne(e); }
      case "open": return openDetail(String(m.id));
    }
  }

  /** Lists the store's extensions; unless store is false (a search), also picks up a change to its name, logo or colour. */
  async function load({ quiet = false, store = true } = {}) {
    const url = server();
    await setContext("kofra.connected", !!url);
    await setContext("kofra.filtered", !!state.filter);
    if (!url) { state.items = []; state.error = null; state.loading = false; await setContext("kofra.updates", false); pushList(); return; }
    state.loading = true; pushList();
    try {
      state.items = await listExtensions({ server: url, token: await token(), text: state.filter, vscodeVersion: vscode.version });
      state.error = null; state.needsSignIn = false;
    } catch (err) {
      state.needsSignIn = err instanceof StoreError && (err.status === 401 || err.status === 403);
      state.error = err instanceof StoreError ? err.message : `Something went wrong: ${err.message}`;
      if (!quiet) {
        vscode.window.showErrorMessage(`Kofra: ${state.error}`, ...(state.needsSignIn ? ["Sign in"] : []))
          .then((b) => { if (b === "Sign in") vscode.commands.executeCommand("kofra.signIn"); });
      }
    }
    state.loading = false;
    await setContext("kofra.updates", updatable().length > 0);
    pushList();
    for (const e of state.items) if (!icons.has(`${e.id}@${e.version}`)) iconFor(e).then(pushList);
    if (who()?.logoUrl && logo.url !== who().logoUrl) storeLogo().then(pushList);
    if (store) refreshStore(url).then((changed) => { if (changed) { pushList(); for (const id of panels.keys()) pushDetail(id); } });
    for (const id of panels.keys()) pushDetail(id);
  }

  /** Picks up a change to the store's name, logo or colour. Resolves to whether anything changed; a failure changes nothing. */
  async function refreshStore(url) {
    const a = who();
    if (!a) return false;
    let info;
    try { info = await account.storeInfo(url); } catch { return false; }
    if (info.name === a.storeName && info.logoUrl === a.logoUrl && info.brand === (a.brand ?? null) && info.tagline === a.tagline) return false;
    if (server() !== url) return false;
    await context.globalState.update(ACCOUNT, { ...a, storeName: info.name, tagline: info.tagline, logoUrl: info.logoUrl, brand: info.brand });
    if (info.logoUrl && logo.url !== info.logoUrl) await storeLogo();
    return true;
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
      readmeHtml: entry.readme, changelogHtml: entry.changelog, icon: await iconFor(e), ...placeholder(e.id, e.displayName), brand: brandColors(who()?.brand),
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

  /* ---------- connecting and signing in ---------- */
  async function signInTo(info) {
    const { methods } = info;
    const browser = { id: "browser", label: methods.oidc ? `$(globe) Sign in with ${methods.oidc}` : "$(globe) Sign in in your browser",
      detail: "Opens the store in your browser. Approve the code shown here and you're done." };
    const password = { id: "password", label: "$(account) Sign in with your username and password",
      detail: methods.ldap ? `Your ${methods.ldap} account works here.` : `Your ${info.name} account.` };
    const items = [];
    if (methods.oidc) items.push(browser);
    if (methods.password) items.push(password);
    if (!methods.oidc) items.push(browser);
    if (!info.requireSignIn) items.push({ id: "anonymous", label: "$(eye) Continue without signing in", detail: "You'll see only what the store shows everyone." });
    items.push({ id: "token", label: "$(key) Use an API token instead", detail: "Paste a read-only token from Account → API tokens in the store." });
    const choice = await vscode.window.showQuickPick(items, {
      title: `Connect to ${info.name}`, placeHolder: info.tagline ? `${info.tagline} · How do you want to sign in?` : "How do you want to sign in?", ignoreFocusOut: true,
    });
    if (!choice) return;
    let result;
    try {
      if (choice.id === "password") result = await passwordSignIn(info);
      else if (choice.id === "browser") result = await browserSignIn(info);
      else if (choice.id === "token") result = await pastedToken(info);
      else result = { token: null, user: null };
    } catch (err) {
      vscode.window.showErrorMessage(`Kofra: ${err.message}`);
      return;
    }
    if (!result) return;
    // Check the gallery answers before saving anything, so a bad token never replaces a good one.
    try {
      await listExtensions({ server: info.server, token: result.token || undefined, vscodeVersion: vscode.version });
    } catch (err) {
      if (result.token && (choice.id === "password" || choice.id === "browser")) await account.signOut(info.server, result.token);
      vscode.window.showErrorMessage(`Kofra: ${err.message}`);
      return;
    }
    // Replacing an earlier sign-in to the same store: delete its token so tokens don't pile up.
    const before = context.globalState.get(ACCOUNT), oldToken = await token();
    if (before && oldToken && oldToken !== result.token && (before.method === "password" || before.method === "browser")) await account.signOut(before.server, oldToken);
    if (result.token) await context.secrets.store(TOKEN_KEY, result.token); else await context.secrets.delete(TOKEN_KEY);
    await context.globalState.update(ACCOUNT, {
      server: info.server, storeName: info.name, tagline: info.tagline, logoUrl: info.logoUrl, brand: info.brand,
      user: result.user ? { name: result.user.name ?? null, email: result.user.email } : null, method: choice.id, expiresAt: result.expiresAt ?? null,
    });
    await vscode.workspace.getConfiguration("kofra").update("serverUrl", info.server, vscode.ConfigurationTarget.Global);
    state.filter = "";
    await load();
    const name = result.user ? result.user.name || result.user.email : null;
    vscode.window.showInformationMessage(name ? `Signed in to ${info.name} as ${name}.` : `Connected to ${info.name}.`);
  }

  async function passwordSignIn(info) {
    const label = info.methods.ldap ? `${info.methods.ldap} username or email` : "Email or username";
    const username = await vscode.window.showInputBox({ title: `Sign in to ${info.name} (1 of 2)`, prompt: label, ignoreFocusOut: true, value: who()?.user?.email ?? "",
      validateInput: (v) => (v.trim() ? null : "Enter your username") });
    if (!username) return null;
    let problem = "";
    for (let attempt = 0; attempt < 3; attempt++) {
      const password = await vscode.window.showInputBox({ title: `Sign in to ${info.name} (2 of 2)`, prompt: problem ? `${problem} Password for ${username.trim()}` : `Password for ${username.trim()}`,
        password: true, ignoreFocusOut: true });
      if (!password) return null;
      try {
        return await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: `Signing in to ${info.name}…` },
          () => account.signInWithPassword(info.server, { username: username.trim(), password, client: clientName() }));
      } catch (err) {
        if (!(err instanceof StoreError) || err.status !== 401) throw err;
        problem = "Wrong username or password.";
      }
    }
    throw new StoreError("Wrong username or password.", 401);
  }

  async function browserSignIn(info) {
    const start = await account.startBrowserSignIn(info.server, { client: clientName() });
    await vscode.env.clipboard?.writeText(start.userCode);
    await vscode.env.openExternal(vscode.Uri.parse(start.verificationUrl));
    return vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, cancellable: true,
      title: `Approve the code ${start.userCode} in your browser to finish signing in to ${info.name} (copied to the clipboard).` },
      (_progress, cancel) => account.waitForBrowserSignIn(info.server, start, { cancelled: () => !!cancel?.isCancellationRequested }));
  }

  async function pastedToken(info) {
    const secret = await vscode.window.showInputBox({ title: `Connect to ${info.name}`, password: true, ignoreFocusOut: true,
      prompt: "A read-only API token (Account → API tokens in the store)", validateInput: (v) => (/^kfr_[A-Za-z0-9_-]+$/.test(v.trim()) ? null : "Tokens start with kfr_") });
    if (!secret) return null;
    const user = await account.whoAmI(info.server, secret.trim());
    if (!user) throw new StoreError("The store didn't accept that token. It may have expired.", 401);
    return { token: secret.trim(), user };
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
    vscode.commands.registerCommand("kofra.clearSearch", async () => { state.filter = ""; await load({ store: false }); }),
    vscode.commands.registerCommand("kofra.updateAll", async () => {
      for (const e of updatable()) await installOne(e);
    }),
    vscode.commands.registerCommand("kofra.openPage", async (arg) => {
      const e = pick(arg);
      if (e) vscode.env.openExternal(vscode.Uri.parse(`${server()}/vscode/item?itemName=${encodeURIComponent(e.id)}`));
    }),
    vscode.commands.registerCommand("kofra.disconnect", async () => {
      const url = server(), a = who(), t = await token();
      // A token this extension got by signing in is ours to delete; one the person pasted is theirs to keep.
      if (url && t && a && (a.method === "password" || a.method === "browser")) await account.signOut(url, t);
      await context.secrets.delete(TOKEN_KEY);
      await context.globalState.update(ACCOUNT, undefined);
      await vscode.workspace.getConfiguration("kofra").update("serverUrl", "", vscode.ConfigurationTarget.Global);
      state.filter = ""; state.items = []; state.error = null; state.needsSignIn = false;
      await load();
    }),
    vscode.commands.registerCommand("kofra.connect", async () => {
      const typed = await vscode.window.showInputBox({
        title: "Connect to a Kofra store", prompt: "The store's address. You'll sign in next.", placeHolder: "https://apps.example.com",
        value: server(), ignoreFocusOut: true, validateInput: (v) => { try { normalizeServer(v); return null; } catch (err) { return err.message; } },
      });
      if (!typed) return;
      let info;
      try {
        info = await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: "Contacting the store…" }, () => account.storeInfo(typed));
      } catch (err) {
        vscode.window.showErrorMessage(`Kofra: ${err.message}`);
        return;
      }
      return signInTo(info);
    }),
    vscode.commands.registerCommand("kofra.signIn", async () => {
      if (!server()) return vscode.commands.executeCommand("kofra.connect");
      let info;
      try { info = await account.storeInfo(server()); } catch (err) { vscode.window.showErrorMessage(`Kofra: ${err.message}`); return; }
      return signInTo(info);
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
