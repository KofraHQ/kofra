// Exposes a small, explicit API to the store page as window.kofraDesktop.
"use strict";
const { contextBridge, ipcRenderer } = require("electron");

const listeners = new Map();
ipcRenderer.on("kofra:progress", (_e, slug, p) => listeners.get(slug)?.(p));

contextBridge.exposeInMainWorld("kofraDesktop", {
  /** Downloads, verifies (SHA-256) and installs a file. onProgress gets { stage, progress }. */
  async install(info, onProgress) {
    if (onProgress) listeners.set(info.slug, onProgress);
    try {
      return await ipcRenderer.invoke("kofra:install", {
        slug: String(info.slug), name: String(info.name), version: String(info.version), fileName: String(info.fileName),
        url: String(info.url), sha256: String(info.sha256 ?? ""), size: Number(info.size) || 0,
      });
    } finally {
      listeners.delete(info.slug);
    }
  },
  installed: () => ipcRenderer.invoke("kofra:installed"),
  forget: (slug) => ipcRenderer.invoke("kofra:forget", String(slug)),
  checkUpdates: () => ipcRenderer.invoke("kofra:updates"),
  connect: (url) => ipcRenderer.invoke("kofra:connect", String(url)),
  recent: () => ipcRenderer.invoke("kofra:recent"),
  info: () => ipcRenderer.invoke("kofra:info"),
});
