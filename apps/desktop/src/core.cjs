// Kofra Desktop: install, verify and track apps. No Electron imports, so it can be tested
// with plain Node. main.cjs provides fetch (with the user's session) and the shell helpers.
"use strict";
const { createHash } = require("node:crypto");
const fs = require("node:fs");
const fsp = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { spawn } = require("node:child_process");

/** Runs a command and resolves with its exit code. */
function run(cmd, args, opts = {}) {
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, args, { stdio: "ignore", windowsHide: false, ...opts });
    p.on("error", reject);
    p.on("exit", (code) => resolve(code ?? 1));
  });
}

function which(cmd) {
  const dirs = (process.env.PATH || "").split(path.delimiter);
  return dirs.some((d) => fs.existsSync(path.join(d, cmd)));
}

class Desktop {
  /**
   * @param {object} o
   * @param {string} o.dataDir     where installed.json and downloads live
   * @param {typeof fetch} o.fetch fetch that carries the store session
   * @param {(p: string) => Promise<string>} [o.openPath] opens a file with the OS default app
   * @param {(p: string) => void} [o.showInFolder]
   * @param {string} [o.platform] process.platform override for tests
   * @param {typeof run} [o.run]  command runner override for tests
   */
  constructor(o) {
    this.dataDir = o.dataDir;
    this.fetch = o.fetch;
    this.openPath = o.openPath ?? (async () => "");
    this.showInFolder = o.showInFolder ?? (() => {});
    this.platform = o.platform ?? process.platform;
    this.run = o.run ?? run;
    this.exists = o.exists ?? fs.existsSync;
    this.which = o.which ?? which;
    this.registryFile = path.join(this.dataDir, "installed.json");
    this.downloads = path.join(this.dataDir, "downloads");
  }

  async installed() {
    try {
      return JSON.parse(await fsp.readFile(this.registryFile, "utf8"));
    } catch {
      return {};
    }
  }

  async save(registry) {
    await fsp.mkdir(this.dataDir, { recursive: true });
    const tmp = `${this.registryFile}.tmp`;
    await fsp.writeFile(tmp, JSON.stringify(registry, null, 2));
    await fsp.rename(tmp, this.registryFile);
  }

  /** Downloads to a temporary file, checking size and SHA-256 as it streams. */
  async download(info, onProgress) {
    await fsp.mkdir(this.downloads, { recursive: true });
    const safe = path.basename(info.fileName).replace(/[^\w.+@ -]/g, "_");
    const target = path.join(this.downloads, safe);
    const res = await this.fetch(info.url);
    if (!res.ok || !res.body) throw new Error(`Download failed (HTTP ${res.status})`);
    const total = Number(res.headers.get("content-length")) || info.size || 0;
    const hash = createHash("sha256");
    const out = fs.createWriteStream(`${target}.part`);
    let received = 0;
    try {
      for await (const chunk of res.body) {
        const buf = Buffer.from(chunk);
        received += buf.length;
        hash.update(buf);
        if (!out.write(buf)) await new Promise((r) => out.once("drain", r));
        if (total) onProgress?.({ stage: "download", progress: Math.min(1, received / total) });
      }
      await new Promise((resolve, reject) => out.end((err) => (err ? reject(err) : resolve())));
    } catch (err) {
      out.destroy();
      await fsp.rm(`${target}.part`, { force: true });
      throw err;
    }
    const digest = hash.digest("hex");
    if (info.sha256 && digest !== info.sha256.toLowerCase()) {
      await fsp.rm(`${target}.part`, { force: true });
      throw new Error("The downloaded file doesn't match the store's checksum. It was deleted and not opened.");
    }
    await fsp.rename(`${target}.part`, target);
    return target;
  }

  /**
   * VS Code and its close relatives installed on this computer, best first. Each is the editor's
   * own command-line tool, which can install an extension from a .vsix file.
   */
  findEditors() {
    const p = this.platform;
    // Paths in the target platform's own style, whatever system this code happens to run on.
    const P = p === "win32" ? path.win32 : path.posix;
    const home = os.homedir();
    const out = [];
    const add = (name, cmd) => { if (cmd && !out.some((e) => e.cmd === cmd)) out.push({ name, cmd }); };
    if (p === "darwin") {
      for (const [name, app, bin] of [["VS Code", "Visual Studio Code.app", "code"], ["VS Code Insiders", "Visual Studio Code - Insiders.app", "code"], ["VSCodium", "VSCodium.app", "codium"], ["Cursor", "Cursor.app", "cursor"]]) {
        for (const dir of ["/Applications", P.join(home, "Applications")]) {
          const cmd = P.join(dir, app, "Contents", "Resources", "app", "bin", bin);
          if (this.exists(cmd)) add(name, cmd);
        }
      }
    } else if (p === "win32") {
      const local = process.env.LOCALAPPDATA || P.join(home, "AppData", "Local");
      const programs = process.env.ProgramFiles || "C:\\Program Files";
      for (const [name, dir, bin] of [["VS Code", "Microsoft VS Code", "code.cmd"], ["VS Code Insiders", "Microsoft VS Code Insiders", "code-insiders.cmd"], ["VSCodium", "VSCodium", "codium.cmd"]]) {
        for (const base of [P.join(local, "Programs"), programs]) {
          const cmd = P.join(base, dir, "bin", bin);
          if (this.exists(cmd)) add(name, cmd);
        }
      }
    }
    for (const [name, bin] of [["VS Code", "code"], ["VS Code Insiders", "code-insiders"], ["VSCodium", "codium"], ["Cursor", "cursor"]]) {
      if (p !== "win32" && this.which(bin)) add(name, bin);
    }
    return out;
  }

  /** Installs a .vsix into the first editor found; false when there is none, so the file can be handed over instead. */
  async installExtension(file) {
    const editor = this.findEditors()[0];
    if (!editor) return false;
    // .cmd launchers on Windows need cmd.exe, and its quoting rules; the path is ours, not the store's.
    const code = this.platform === "win32"
      ? await this.run("cmd.exe", ["/d", "/s", "/c", `""${editor.cmd}" --install-extension "${file}" --force"`], { windowsVerbatimArguments: true })
      : await this.run(editor.cmd, ["--install-extension", file, "--force"]);
    if (code !== 0) throw new Error(`${editor.name} couldn't install the extension (code ${code}). Is it up to date?`);
    return editor.name;
  }

  /** Runs the installer the way that suits the file type and this OS. Returns how it was handled. */
  async runInstaller(file) {
    const ext = path.extname(file).toLowerCase();
    const name = path.basename(file).toLowerCase();
    const p = this.platform;
    if (ext === ".vsix") {
      if (await this.installExtension(file)) return "installed";
      await this.openPath(file); // no editor command found: let the OS open it with whatever handles .vsix
      return "opened";
    }
    if (p === "win32" && ext === ".msi") {
      const code = await this.run("msiexec.exe", ["/i", file, "/passive", "/norestart"]);
      if (code === 1602) throw new Error("The installation was cancelled");
      if (code !== 0 && code !== 3010) throw new Error(`The installer failed (code ${code})`);
      return code === 3010 ? "installed-restart" : "installed";
    }
    if (p === "win32" && ext === ".exe") {
      const code = await this.run(file, []);
      if (code !== 0) throw new Error(`The installer exited with code ${code}`);
      return "installed";
    }
    if (p === "linux" && (ext === ".deb" || ext === ".rpm")) {
      const pm = ext === ".deb" ? (which("apt-get") ? ["apt-get", "install", "-y"] : null) : which("dnf") ? ["dnf", "install", "-y"] : which("zypper") ? ["zypper", "--non-interactive", "install"] : null;
      if (pm && which("pkexec")) {
        const code = await this.run("pkexec", [...pm, file]);
        if (code === 126 || code === 127) throw new Error("The installation was cancelled");
        if (code !== 0) throw new Error(`The package manager failed (code ${code})`);
        return "installed";
      }
      await this.openPath(file); // hand over to the software centre
      return "opened";
    }
    if (p === "linux" && name.endsWith(".appimage")) {
      const dir = path.join(os.homedir(), "Applications");
      await fsp.mkdir(dir, { recursive: true });
      const dest = path.join(dir, path.basename(file));
      await fsp.copyFile(file, dest);
      await fsp.chmod(dest, 0o755);
      return "installed";
    }
    if (["win32", "darwin", "linux"].includes(p) && [".msix", ".msixbundle", ".appx", ".dmg", ".pkg", ".apk"].includes(ext)) {
      await this.openPath(file);
      return "opened";
    }
    this.showInFolder(file);
    return "saved";
  }

  /** Full flow used by the store's Install buttons. */
  async install(info, onProgress) {
    if (!info?.url || !info.fileName || !info.slug) throw new Error("Missing file details");
    const file = await this.download(info, onProgress);
    onProgress?.({ stage: "install", progress: 1 });
    const result = await this.runInstaller(file);
    const registry = await this.installed();
    registry[info.slug] = {
      slug: info.slug, name: info.name, version: info.version, fileName: info.fileName,
      method: result, installedAt: new Date().toISOString(),
    };
    await this.save(registry);
    return { result, file };
  }

  async forget(slug) {
    const registry = await this.installed();
    delete registry[slug];
    await this.save(registry);
  }

  /** Compares installed versions with the store's latest published releases. */
  async checkUpdates(storeUrl) {
    const registry = await this.installed();
    const updates = [];
    for (const item of Object.values(registry)) {
      try {
        const res = await this.fetch(`${storeUrl.replace(/\/+$/, "")}/api/v1/apps/${encodeURIComponent(item.slug)}`);
        if (!res.ok) continue;
        const app = await res.json();
        const latest = app.latest?.version;
        if (latest && latest !== item.version && compareVersions(latest, item.version) > 0) {
          updates.push({ slug: item.slug, name: app.name, from: item.version, to: latest, hasBuild: !!app.match });
        }
      } catch {
        /* offline or app removed: try again next time */
      }
    }
    return updates;
  }
}

/** Compares dotted versions numerically (1.10.0 > 1.9.3); other strings compare as text. */
function compareVersions(a, b) {
  const pa = String(a).split(/[.+-]/);
  const pb = String(b).split(/[.+-]/);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const x = pa[i] ?? "0";
    const y = pb[i] ?? "0";
    const nx = Number(x), ny = Number(y);
    const c = Number.isFinite(nx) && Number.isFinite(ny) ? nx - ny : x.localeCompare(y);
    if (c) return Math.sign(c);
  }
  return 0;
}

/**
 * Decides which pages may open inside the app window. The store's own pages always may. Signing in
 * through a single sign-on provider sends the window to that provider and back, so from the moment
 * it starts until the window is back on the store, https pages are allowed too.
 */
function navigationGuard(getStoreUrl) {
  let signingIn = false;
  return (url) => {
    if (url.startsWith("file:")) return true;
    let u;
    try { u = new URL(url); } catch { return false; }
    const s = getStoreUrl();
    if (s && u.origin === new URL(s).origin) {
      // A store under a path (https://host/store) shares its host with other things; stay inside it.
      const base = new URL(s).pathname.replace(/\/+$/, "");
      if (base && u.pathname !== base && !u.pathname.startsWith(`${base}/`)) return false;
      signingIn = u.pathname === `${base}/api/v1/auth/oidc/start`;
      return true;
    }
    return signingIn && u.protocol === "https:";
  };
}

module.exports = { Desktop, compareVersions, navigationGuard };
