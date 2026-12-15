import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { createWriteStream } from "node:fs";
import { cp, mkdir, readdir, readFile, rename, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { Config } from "./config.js";
import { CHECKSUMS, type Fetch, type Phase, RELEASE_VERSION, compareVersions, packageName, requestFile, updateDir, writeStatus } from "./updates.js";

/*
 * `kofra apply-update`: runs outside the web server, as root (systemd) or SYSTEM (Windows task).
 * It trusts nothing in the request file except a release number. It fetches that release from
 * the configured GitHub repository itself, checks the installer against the release's
 * SHA256SUMS, keeps a copy of the built-in database, installs, and reports progress in
 * updates/status.json for the store to show.
 */

export interface RunOptions {
  env?: NodeJS.ProcessEnv;
  /** Kill the program if it runs longer than this. */
  timeoutMs?: number;
  /** Each line it prints, on stdout or stderr, as it prints it. */
  onLine?: (line: string) => void;
}
/** How a program run failed: its exit code, or that it was killed for taking too long, and what it printed last. */
export interface RunError extends Error { code?: number | null; timedOut?: boolean; output: string }

export interface Runner {
  /** Runs a program with nothing on its standard input; rejects when it exits non-zero or times out. */
  run(file: string, args: string[], opts?: RunOptions): Promise<{ stdout: string }>;
}

const KEEP = 256 * 1024;
export const defaultRunner: Runner = {
  run: (file, args, opts = {}) => new Promise((resolve, reject) => {
    // stdin is /dev/null: a program that asks a question (dpkg's config file prompt) gets end-of-file and fails at
    // once, instead of waiting forever on a pipe nobody writes to.
    // Its own process group, so a timeout stops the scripts it started too (dpkg's maintainer scripts).
    const child = spawn(file, args, { env: { ...process.env, ...opts.env }, stdio: ["ignore", "pipe", "pipe"], detached: process.platform !== "win32" });
    const signal = (sig: NodeJS.Signals) => {
      try { if (process.platform !== "win32" && child.pid) process.kill(-child.pid, sig); else child.kill(sig); } catch { /* already gone */ }
    };
    let stdout = "", all = "", partial = "", timedOut = false;
    const take = (chunk: Buffer, isOut: boolean) => {
      const text = chunk.toString("utf8");
      if (isOut) stdout = (stdout + text).slice(-KEEP);
      all = (all + text).slice(-KEEP);
      if (!opts.onLine) return;
      const lines = (partial + text).split(/\r?\n/);
      partial = lines.pop() ?? "";
      for (const l of lines) if (l.trim()) opts.onLine(l);
    };
    child.stdout.on("data", (c: Buffer) => take(c, true));
    child.stderr.on("data", (c: Buffer) => take(c, false));
    let kill: NodeJS.Timeout | undefined, hardKill: NodeJS.Timeout | undefined;
    if (opts.timeoutMs) {
      kill = setTimeout(() => {
        timedOut = true;
        signal("SIGTERM");
        hardKill = setTimeout(() => signal("SIGKILL"), 10_000);
      }, opts.timeoutMs);
    }
    let finished = false;
    const done = (code: number | null, err?: Error) => {
      if (finished) return;
      finished = true;
      clearTimeout(kill); clearTimeout(hardKill);
      if (partial.trim()) opts.onLine?.(partial);
      if (!err && code === 0 && !timedOut) return resolve({ stdout });
      const why = timedOut ? `${file} didn't finish within ${Math.round(opts.timeoutMs! / 1000)} seconds` : err ? `${file}: ${err.message}` : `${file} exited with code ${code}`;
      reject(Object.assign(new Error(why), { code, timedOut, output: all }) as RunError);
    };
    child.on("error", (err) => done(null, err));
    child.on("close", (code) => done(code));
    // After a timeout, don't wait for every last pipe to close: the program itself has ended.
    child.on("exit", (code) => { if (timedOut) setTimeout(() => done(code), 200); });
  }),
};

/** Time limits for the Debian install. The updater's systemd unit allows 30 minutes in all. */
export const DEB_LIMITS = { installMs: 10 * 60_000, repairMs: 5 * 60_000, startMs: 90_000 };

interface ReleaseJson {
  assets?: Array<{ name: string; browser_download_url: string }>;
}

export async function applyUpdate(opts: {
  config: Config; currentVersion: string; fetch?: Fetch; runner?: Runner; now?: () => Date;
  /** `apply-update --package FILE`: install this local .deb instead of downloading (root only; for tests and offline servers). */
  localPackage?: string;
  limits?: Partial<typeof DEB_LIMITS>;
  sleep?: (ms: number) => Promise<void>;
}): Promise<boolean> {
  const { config, currentVersion } = opts;
  const doFetch = opts.fetch ?? fetch;
  const runner = opts.runner ?? defaultRunner;
  const method = config.installMethod;
  let version = "";
  let log: string[] | undefined;
  const status: Status = (state, message, progress) =>
    writeStatus(config, { state, version, message, progress, ...(log?.length ? { log } : {}) }).catch(() => {});
  const setLog = (lines: string[]) => { log = lines; };

  if (opts.localPackage) {
    try {
      if (method !== "deb") throw new Error("--package works for .deb installs only.");
      version = field(await debFields(opts.localPackage, runner), "Version") ?? "";
      if (!RELEASE_VERSION.test(version)) throw new Error("The package has no usable version.");
      if (compareVersions(version, currentVersion) <= 0) throw new Error(`Version ${version} is not newer than ${currentVersion}.`);
      await installDeb(opts.localPackage, version, runner, status, setLog, { ...DEB_LIMITS, ...opts.limits }, opts.sleep);
      await status("done", `Kofra ${version} is installed`, 1);
      return true;
    } catch (err) {
      const message = (err as Error).message || String(err);
      console.error(`Update failed: ${message}`);
      await status("failed", message);
      return false;
    }
  }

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
      if (method === "deb") await installDeb(final, version, runner, status, setLog, { ...DEB_LIMITS, ...opts.limits }, opts.sleep);
      else await installMsi(final, config, currentVersion, runner, status, opts.now);
    } finally {
      await rm(final, { force: true });
    }
    await status("done", `Kofra ${version} is installed`, 1);
    return true;
  } catch (err) {
    if (err instanceof Recovered) {
      await status("done", err.message, 1);
      return true;
    }
    const message = (err as Error).message || String(err);
    console.error(`Update failed: ${message}`);
    await status("failed", err instanceof InstallError ? message : `${message} Your data was not changed.`);
    return false;
  }
}

type Status = (state: Phase, message?: string, progress?: number) => Promise<void>;

/** The install went wrong; the message says what state the store was left in. */
class InstallError extends Error {}
/** dpkg failed or hung, but the repair finished the install: the update is done, with a note. */
class Recovered extends Error {}

const field = (fields: string, name: string) => new RegExp(`^${name}: (.+)$`, "m").exec(fields)?.[1]?.trim();
const debFields = async (file: string, runner: Runner) => (await runner.run("dpkg-deb", ["-f", file, "Package", "Version", "Architecture"], { timeoutMs: 60_000 })).stdout;

/**
 * dpkg must never stop to ask: keep the admin's edited config files, and take the default for anything else.
 * (Through apt the same is -o Dpkg::Options::=--force-confdef -o Dpkg::Options::=--force-confold.)
 */
const DPKG_KEEP_CONFIG = ["--force-confdef", "--force-confold"];
const DPKG_ENV = { DEBIAN_FRONTEND: "noninteractive", DEBCONF_NONINTERACTIVE_SEEN: "true", APT_LISTCHANGES_FRONTEND: "none" };

async function installDeb(
  file: string, version: string, runner: Runner, status: Status, setLog: (l: string[]) => void,
  limits: typeof DEB_LIMITS, sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms)),
) {
  // The package must be Kofra, at the version we asked for, and built for this CPU.
  const fields = await debFields(file, runner);
  const arch = process.arch === "arm64" ? "arm64" : "amd64";
  if (field(fields, "Package") !== "kofra" || field(fields, "Version") !== version || field(fields, "Architecture") !== arch) throw new Error("The package isn't the Kofra release that was asked for.");

  // dpkg's last lines go into the status, so the console can show them if something goes wrong.
  const tail: string[] = [];
  let lastWrite = 0;
  let phase: Phase = "installing";
  const note = (line: string) => {
    tail.push(line.replace(/\s+$/, "").slice(0, 300));
    if (tail.length > 30) tail.shift();
    setLog([...tail]);
    if (/^Setting up kofra /.test(line)) phase = "configuring";
    if (Date.now() - lastWrite > 1000) { lastWrite = Date.now(); void status(phase, phase === "configuring" ? "Configuring the new version" : "Installing the new version"); }
  };

  // The package's own pre-install step stops the service and copies the built-in database to /var/lib/kofra/backups.
  await status("installing", "Stopping Kofra, saving a copy of the database and installing. The store restarts in a minute.");
  try {
    await runner.run("dpkg", [...DPKG_KEEP_CONFIG, "-i", file], { env: DPKG_ENV, timeoutMs: limits.installMs, onLine: note });
  } catch (err) {
    const e = err as Partial<RunError>;
    const why = e.timedOut ? `dpkg didn't finish within ${Math.round(limits.installMs / 60_000)} minutes and was stopped` : `dpkg failed${typeof e.code === "number" ? ` (exit code ${e.code})` : ""}`;
    note(`--- ${why}; repairing with dpkg --configure -a`);
    await status("recovering", `${why}. Finishing the install and starting the store again.`);
    let repaired = false;
    try {
      await runner.run("dpkg", [...DPKG_KEEP_CONFIG, "--configure", "-a"], { env: DPKG_ENV, timeoutMs: limits.repairMs, onLine: note });
      repaired = true;
    } catch (again) {
      note(`--- the repair failed too: ${(again as Error).message}`);
    }
    const installed = await installedVersion(runner);
    const up = await startAndWait(runner, limits.startMs, sleep);
    setLog([...tail]);
    if (repaired && installed === version && up) throw new Recovered(`Kofra ${version} is installed. ${why}, and the repair finished the install.`);
    const running = up ? `Kofra ${installed ?? "(unknown version)"} is running again` : "Kofra didn't start again: run sudo systemctl status kofra";
    throw new InstallError(`Installing ${version} failed: ${why}. ${running}. Your data was not changed; the last lines from dpkg are below.`);
  }

  // dpkg restarted the service; wait until it is up, so "done" means the store is back.
  await status("restarting", "Starting the new version");
  if (!(await startAndWait(runner, limits.startMs, sleep))) {
    throw new InstallError(`Kofra ${version} was installed, but the service didn't start. Run sudo journalctl -u kofra to see why.`);
  }
}

/** The installed kofra package's version, when dpkg has it fully installed ("ii"). */
async function installedVersion(runner: Runner): Promise<string | undefined> {
  try {
    const out = (await runner.run("dpkg-query", ["-W", "-f=${db:Status-Abbrev} ${Version}", "kofra"], { timeoutMs: 30_000 })).stdout.trim();
    const m = /^ii\s+(\S+)$/.exec(out);
    return m?.[1];
  } catch { return undefined; }
}

/** Starts kofra.service if it isn't running, and waits for it to be active. */
async function startAndWait(runner: Runner, ms: number, sleep: (ms: number) => Promise<void>): Promise<boolean> {
  const active = () => runner.run("systemctl", ["is-active", "--quiet", "kofra.service"], { timeoutMs: 15_000 }).then(() => true, () => false);
  if (await active()) return true;
  await runner.run("systemctl", ["start", "kofra.service"], { timeoutMs: 60_000 }).catch(() => {});
  for (let waited = 0; waited < ms; waited += 2000) {
    if (await active()) return true;
    await sleep(2000);
  }
  return active();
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
