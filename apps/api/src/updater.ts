import { execFile as execFileCb } from "node:child_process";
import { createHash } from "node:crypto";
import { createWriteStream } from "node:fs";
import { cp, mkdir, readdir, readFile, rename, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { promisify } from "node:util";
import type { Config } from "./config.js";
import { CHECKSUMS, type Fetch, RELEASE_VERSION, compareVersions, packageName, requestFile, updateDir, writeStatus } from "./updates.js";

const execFile = promisify(execFileCb);

/*
 * `kofra apply-update`: runs outside the web server, as root (systemd) or SYSTEM (Windows task).
 * It trusts nothing in the request file except a release number. It fetches that release from
 * the configured GitHub repository itself, checks the installer against the release's
 * SHA256SUMS, keeps a copy of the built-in database, installs, and reports progress in
 * updates/status.json for the store to show.
 */

export interface Runner {
  /** Runs a program; rejects when it exits non-zero. */
  run(file: string, args: string[], env?: NodeJS.ProcessEnv): Promise<{ stdout: string }>;
}

const defaultRunner: Runner = {
  run: (file, args, env) => execFile(file, args, { env: { ...process.env, ...env }, maxBuffer: 16 * 1024 * 1024 }),
};

interface ReleaseJson {
  assets?: Array<{ name: string; browser_download_url: string }>;
}

export async function applyUpdate(opts: { config: Config; currentVersion: string; fetch?: Fetch; runner?: Runner; now?: () => Date }): Promise<boolean> {
  const { config, currentVersion } = opts;
  const doFetch = opts.fetch ?? fetch;
  const runner = opts.runner ?? defaultRunner;
  const method = config.installMethod;
  let version = "";
  const status = (state: Parameters<typeof writeStatus>[1]["state"], message?: string, progress?: number) =>
    writeStatus(config, { state, version, message, progress }).catch(() => {});

  try {
    let request: { version?: unknown };
    try {
      request = JSON.parse(await readFile(requestFile(config), "utf8"));
    } catch {
      console.error("No update has been requested.");
      return false;
    }
    // Removed first: if anything below fails, a retry must start from a fresh request.
    await rm(requestFile(config), { force: true });

    version = typeof request.version === "string" ? request.version : "";
    if (!RELEASE_VERSION.test(version)) throw new Error("The request didn't name a release version.");
    if (method !== "deb" && method !== "msi") throw new Error("This install can't update itself.");
    if (compareVersions(version, currentVersion) <= 0) throw new Error(`Version ${version} is not newer than ${currentVersion}.`);
    const file = packageName(method, version);
    if (!file) throw new Error(`No installer for ${process.platform} ${process.arch}.`);

    /* 1. Find the release's installer and checksum list in the configured repository. */
    await status("downloading", "Looking up the release", 0);
    const base = `https://github.com/${config.updateRepo}/releases/download/v${version}/`;
    const meta = await doFetch(`https://api.github.com/repos/${config.updateRepo}/releases/tags/v${version}`, {
      headers: { accept: "application/vnd.github+json", "user-agent": `Kofra/${currentVersion}` },
      signal: AbortSignal.timeout(15_000),
    });
    if (!meta.ok) throw new Error(`Release v${version} was not found (GitHub answered ${meta.status}).`);
    const assets = ((await meta.json()) as ReleaseJson).assets ?? [];
    const pkg = assets.find((a) => a.name === file);
    const sums = assets.find((a) => a.name === CHECKSUMS);
    if (!pkg || !sums) throw new Error(`Release v${version} has no ${pkg ? CHECKSUMS : file}.`);
    for (const a of [pkg, sums]) if (!a.browser_download_url.startsWith(base)) throw new Error("A release file points outside the release. Not downloading it.");

    /* 2. Download, hashing as it arrives. */
    const dir = updateDir(config);
    await mkdir(dir, { recursive: true });
    const sumsText = await (await doFetch(sums.browser_download_url, { signal: AbortSignal.timeout(30_000) })).text();
    const expected = sumsText.split(/\r?\n/).map((l) => l.trim().split(/\s+/)).find((p) => p[1]?.replace(/^\*/, "") === file)?.[0]?.toLowerCase();
    if (!expected || !/^[0-9a-f]{64}$/.test(expected)) throw new Error(`${CHECKSUMS} has no checksum for ${file}.`);

    const part = join(dir, `${file}.part`);
    const final = join(dir, file);
    const res = await doFetch(pkg.browser_download_url);
    if (!res.ok || !res.body) throw new Error(`Downloading ${file} failed (${res.status}).`);
    const total = Number(res.headers.get("content-length") ?? 0);
    const hash = createHash("sha256");
    let got = 0;
    let lastReport = 0;
    const counter = async function* (src: AsyncIterable<Uint8Array>) {
      for await (const chunk of src) {
        hash.update(chunk);
        got += chunk.length;
        if (total && Date.now() - lastReport > 700) {
          lastReport = Date.now();
          await status("downloading", `Downloading ${file}`, Math.min(got / total, 0.999));
        }
        yield chunk;
      }
    };
    await pipeline(Readable.fromWeb(res.body as never), counter, createWriteStream(part, { mode: 0o644 }));

    await status("verifying", "Checking the download against the release's checksums", 1);
    if (hash.digest("hex") !== expected) {
      await rm(part, { force: true });
      throw new Error("The download doesn't match the release's checksum, so it was discarded.");
    }
    await rename(part, final);

    /* 3. Install. */
    try {
      if (method === "deb") await installDeb(final, version, runner, status);
      else await installMsi(final, config, currentVersion, runner, status, opts.now);
    } finally {
      await rm(final, { force: true });
    }
    await status("done", `Kofra ${version} is installed`, 1);
    return true;
  } catch (err) {
    const message = (err as Error).message || String(err);
    console.error(`Update failed: ${message}`);
    await status("failed", `${message} Your data was not changed.`);
    return false;
  }
}

type Status = (state: "backing-up" | "installing", message?: string) => Promise<void>;

async function installDeb(file: string, version: string, runner: Runner, status: Status) {
  // The package must be Kofra, at the version we asked for, and built for this CPU.
  const fields = (await runner.run("dpkg-deb", ["-f", file, "Package", "Version", "Architecture"])).stdout;
  const field = (name: string) => new RegExp(`^${name}: (.+)$`, "m").exec(fields)?.[1]?.trim();
  const arch = process.arch === "arm64" ? "arm64" : "amd64";
  if (field("Package") !== "kofra" || field("Version") !== version || field("Architecture") !== arch) throw new Error("The package isn't the Kofra release that was asked for.");
  // The package's own pre-install step stops the service and copies the built-in database to /var/lib/kofra/backups.
  await status("installing", "Stopping Kofra, saving a copy of the database and installing. The store restarts in a minute.");
  try {
    await runner.run("dpkg", ["-i", file], { DEBIAN_FRONTEND: "noninteractive" });
  } catch (err) {
    await runner.run("systemctl", ["start", "kofra.service"]).catch(() => {}); // don't leave the store down after a failed install
    throw new Error(`Installing the package failed: ${((err as { stderr?: string }).stderr ?? (err as Error).message).trim().split("\n").slice(-3).join(" ")}`);
  }
}

async function installMsi(file: string, config: Config, currentVersion: string, runner: Runner, status: Status, now: () => Date = () => new Date()) {
  const db = join(config.dataDir, "db");
  let stopped = false;
  try {
    if (!config.databaseUrl && (await stat(db).then((s) => s.isDirectory(), () => false))) {
      await status("backing-up", "Stopping Kofra and saving a copy of the database");
      await runner.run("net", ["stop", "Kofra"]).catch(() => {});
      stopped = true;
      const stamp = now().toISOString().replace(/[-:]/g, "").replace(/\..*/, "").replace("T", "-");
      const backups = join(config.dataDir, "backups");
      await cp(db, join(backups, `db-before-${currentVersion}-${stamp}`), { recursive: true });
      const old = (await readdir(backups)).filter((n) => n.startsWith("db-before-")).sort().reverse().slice(5);
      for (const n of old) await rm(join(backups, n), { recursive: true, force: true });
    }
    await status("installing", "Installing. The store restarts in a minute.");
    // MajorUpgrade replaces the program files and restarts the service; C:\ProgramData\Kofra is untouched.
    try {
      await runner.run("msiexec", ["/i", file, "/qn", "/norestart", "/l*v", join(updateDir(config), "install.log")]);
    } catch (err) {
      const code = (err as { code?: number }).code;
      if (code !== 3010) throw new Error(`Installing the package failed (msiexec exit code ${code ?? "unknown"}). See ${join(updateDir(config), "install.log")}.`);
    }
  } finally {
    if (stopped) await runner.run("net", ["start", "Kofra"]).catch(() => {}); // the installer starts it; this covers a failed install
  }
}
