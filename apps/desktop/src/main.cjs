// Kofra Desktop main process.
"use strict";
const { app, BrowserWindow, Menu, Notification, Tray, dialog, ipcMain, nativeImage, net, shell } = require("electron");
const fs = require("node:fs");
const path = require("node:path");
const { Desktop, navigationGuard } = require("./core.cjs");

const CHECK_EVERY = 6 * 60 * 60 * 1000;
let win = null;
let tray = null;
let quitting = false;
const settingsFile = () => path.join(app.getPath("userData"), "settings.json");
const readSettings = () => { try { return JSON.parse(fs.readFileSync(settingsFile(), "utf8")); } catch { return {}; } };
const writeSettings = (s) => fs.writeFileSync(settingsFile(), JSON.stringify(s, null, 2));
const storeUrl = () => readSettings().storeUrl;

const desktop = () => new Desktop({
  dataDir: app.getPath("userData"),
  fetch: (url, init) => net.fetch(url, init), // carries the store's sign-in cookie
  openPath: (p) => shell.openPath(p),
  showInFolder: (p) => shell.showItemInFolder(p),
});

if (!app.requestSingleInstanceLock()) app.quit();
app.on("second-instance", () => show());

function icon() {
  const file = path.join(__dirname, "..", "build", "icon.png");
  return fs.existsSync(file) ? nativeImage.createFromPath(file) : undefined;
}

function createWindow() {
  win = new BrowserWindow({
    width: 1280,
    height: 840,
    minWidth: 380,
    minHeight: 560,
    title: "Kofra",
    icon: icon(),
    show: false,
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
    },
  });
  win.once("ready-to-show", () => win.show());
  win.on("close", (e) => {
    // Keep running in the tray so update checks continue.
    if (!quitting && tray) { e.preventDefault(); win.hide(); }
  });

  // Stay on the store; open everything else in the default browser.
  const allowed = navigationGuard(storeUrl);
  win.webContents.setWindowOpenHandler(({ url }) => { shell.openExternal(url); return { action: "deny" }; });
  win.webContents.on("will-navigate", (e, url) => { if (!allowed(url)) { e.preventDefault(); shell.openExternal(url); } });
  // Plain downloads (e.g. "Other downloads") still go to the Downloads folder with a prompt.
  win.webContents.session.on("will-download", (_e, item) => item.setSaveDialogOptions({ defaultPath: path.join(app.getPath("downloads"), item.getFilename()) }));
  load();
}

function load() {
  const s = storeUrl();
  if (s) win.loadURL(s);
  else win.loadFile(path.join(__dirname, "connect.html"));
}

function show() {
  if (!win) return createWindow();
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}

async function checkUpdates({ notify = true } = {}) {
  const s = storeUrl();
  if (!s) return [];
  const updates = await desktop().checkUpdates(s);
  tray?.setToolTip(updates.length ? `Kofra — ${updates.length} update${updates.length > 1 ? "s" : ""} available` : "Kofra");
  if (notify && updates.length && Notification.isSupported()) {
    const n = new Notification({
      title: updates.length === 1 ? `${updates[0].name} ${updates[0].to} is available` : `${updates.length} app updates are available`,
      body: updates.length === 1 ? `You have ${updates[0].from}. Open Kofra to update.` : updates.map((u) => u.name).join(", "),
      icon: icon(),
    });
    n.on("click", () => { show(); win.loadURL(`${s.replace(/\/+$/, "")}/installed`); });
    n.show();
  }
  return updates;
}

function buildTray() {
  const img = icon();
  if (!img) return;
  tray = new Tray(img.resize({ width: 18, height: 18 }));
  tray.setToolTip("Kofra");
  tray.on("click", show);
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: "Open Kofra", click: show },
    { label: "Installed apps", click: () => { show(); if (storeUrl()) win.loadURL(`${storeUrl().replace(/\/+$/, "")}/installed`); } },
    { label: "Check for updates", click: async () => { const u = await checkUpdates({ notify: false }); dialog.showMessageBox({ message: u.length ? `${u.length} update${u.length > 1 ? "s" : ""} available` : "Everything is up to date", detail: u.map((x) => `${x.name}: ${x.from} → ${x.to}`).join("\n") }); } },
    { type: "separator" },
    { label: "Change store…", click: () => { writeSettings({ ...readSettings(), storeUrl: undefined }); show(); load(); } },
    { label: "Quit", click: () => { quitting = true; app.quit(); } },
  ]));
}

/* ---------- bridge for the store's web UI (see preload.cjs) ---------- */
ipcMain.handle("kofra:install", async (e, info) => {
  const send = (p) => e.sender.send("kofra:progress", info.slug, p);
  const r = await desktop().install(info, send);
  checkUpdates({ notify: false });
  return r.result;
});
ipcMain.handle("kofra:installed", async () => Object.values(await desktop().installed()));
ipcMain.handle("kofra:forget", async (_e, slug) => desktop().forget(slug));
ipcMain.handle("kofra:updates", async () => checkUpdates({ notify: false }));
ipcMain.handle("kofra:connect", async (_e, url) => {
  let u;
  try { u = new URL(url); } catch { throw new Error("That doesn't look like a web address. Try https://apps.example.com"); }
  if (!/^https?:$/.test(u.protocol)) throw new Error("Use an http:// or https:// address");
  // The store may live under a path (https://host/store), so keep it.
  const base = u.origin + u.pathname.replace(/\/+$/, "");
  const res = await net.fetch(`${base}/api/v1/store`).catch(() => { throw new Error("Couldn't reach that address. Check it and your network connection."); });
  if (!res.ok) throw new Error(`That address didn't answer like a Kofra store (HTTP ${res.status})`);
  const store = await res.json();
  const s = readSettings();
  const recent = [{ url: base, name: store.name }, ...(s.recent ?? []).filter((r) => r.url !== base)].slice(0, 5);
  writeSettings({ ...s, storeUrl: base, recent });
  load();
  return store.name;
});
ipcMain.handle("kofra:recent", () => (readSettings().recent ?? []).filter((r) => r && typeof r.url === "string"));
ipcMain.handle("kofra:info", () => ({ version: app.getVersion(), platform: process.platform, arch: process.arch, store: storeUrl() ?? null }));

app.whenReady().then(() => {
  app.setAppUserModelId("dev.kofra.desktop");
  createWindow();
  buildTray();
  setTimeout(() => checkUpdates().catch(() => {}), 15_000);
  setInterval(() => checkUpdates().catch(() => {}), CHECK_EVERY);
  // Kofra Desktop updates itself from GitHub releases where the platform supports it.
  if (app.isPackaged && process.env.KOFRA_DESKTOP_NO_SELF_UPDATE !== "1") {
    try { require("electron-updater").autoUpdater.checkForUpdatesAndNotify(); } catch { /* not available in this build */ }
  }
});
app.on("activate", show);
app.on("before-quit", () => { quitting = true; });
app.on("window-all-closed", () => { if (process.platform !== "darwin" && !tray) app.quit(); });
