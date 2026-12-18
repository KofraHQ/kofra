import { execFile as execFileCb } from "node:child_process";
import { copyFile, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import rateLimit from "@fastify/rate-limit";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { Config } from "./config.js";
import { type Ctx, HttpError, requireUser } from "./http.js";
import { VERSION } from "./version.js";
import { limiterOptions } from "./rate-limit.js";

/*
 * Updating Kofra from its GitHub releases. The server only *looks* (latest release) and
 * *asks* (writes a request file). The download, checksum check, database backup and install are
 * done by `kofra apply-update` (updater.ts), which runs outside the server with the rights an
 * install needs, so the web process never gets them.
 */

export interface Latest {
  version: string;
  url: string;
  notes: string;
  publishedAt: string | null;
}

export type Phase = "queued" | "downloading" | "verifying" | "backing-up" | "installing" | "configuring" | "restarting" | "recovering" | "done" | "failed";

export interface UpdateStatus {
  state: Phase;
  version: string;
  message?: string;
  /** 0..1 while downloading. */
  progress?: number;
  /** The installer's last lines of output (Debian: dpkg's), shown when something goes wrong. */
  log?: string[];
  at: string;
}

export type Fetch = typeof fetch;
const execFile = promisify(execFileCb);

/* ---------- versions ---------- */

const SEMVER = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/;
/** What the updater and the request file accept: a release number, nothing else. */
export const RELEASE_VERSION = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;

/** Negative when a is older than b. Versions that aren't semver compare as equal. */
export function compareVersions(a: string, b: string): number {
  const x = SEMVER.exec(a.trim());
  const y = SEMVER.exec(b.trim());
  if (!x || !y) return 0;
  for (let i = 1; i <= 3; i++) {
    const d = Number(x[i]) - Number(y[i]);
    if (d) return Math.sign(d);
  }
  // A release is newer than its own pre-releases (1.0.0 > 1.0.0-rc.1).
  if (!x[4] || !y[4]) return x[4] === y[4] ? 0 : x[4] ? -1 : 1;
  const p = x[4].split(".");
  const q = y[4].split(".");
  for (let i = 0; i < Math.max(p.length, q.length); i++) {
    if (p[i] === undefined) return -1;
    if (q[i] === undefined) return 1;
    const m = /^\d+$/.test(p[i]!) && /^\d+$/.test(q[i]!);
    const d = m ? Number(p[i]) - Number(q[i]) : p[i]! < q[i]! ? -1 : p[i]! > q[i]! ? 1 : 0;
    if (d) return Math.sign(d);
  }
  return 0;
}

/** The installer file for this install method and CPU in a release, and the checksum list. */
export function packageName(method: "deb" | "msi", version: string, arch = process.arch): string | undefined {
  if (method === "deb") return arch === "x64" ? `kofra_${version}_amd64.deb` : arch === "arm64" ? `kofra_${version}_arm64.deb` : undefined;
  return arch === "x64" ? `kofra-${version}-x64.msi` : undefined;
}
export const CHECKSUMS = "SHA256SUMS";

/* ---------- files shared with the updater ---------- */

export const updateDir = (config: Pick<Config, "dataDir">) => join(config.dataDir, "updates");
export const requestFile = (config: Pick<Config, "dataDir">) => join(updateDir(config), "request.json");
export const statusFile = (config: Pick<Config, "dataDir">) => join(updateDir(config), "status.json");

export async function readStatus(config: Pick<Config, "dataDir">): Promise<UpdateStatus | undefined> {
  try {
    const s = JSON.parse(await readFile(statusFile(config), "utf8")) as UpdateStatus;
    return s && typeof s.state === "string" && typeof s.version === "string" ? s : undefined;
  } catch {
    return undefined;
  }
}

export async function writeStatus(config: Pick<Config, "dataDir">, s: Omit<UpdateStatus, "at">) {
  await mkdir(updateDir(config), { recursive: true });
  const tmp = `${statusFile(config)}.tmp`;
  await writeFile(tmp, JSON.stringify({ ...s, at: new Date().toISOString() }), { mode: 0o644 });
  await rename(tmp, statusFile(config));
}

const ACTIVE: Phase[] = ["queued", "downloading", "verifying", "backing-up", "installing", "configuring", "restarting", "recovering"];
const STALE_MS = 30 * 60_000;

/** An update that hasn't reported for half an hour is treated as failed, so a crash can't block retries. */
function effective(s: UpdateStatus | undefined, now = Date.now()): UpdateStatus | undefined {
  if (s && ACTIVE.includes(s.state) && now - new Date(s.at).getTime() > STALE_MS) {
    return { ...s, state: "failed", message: "The update stopped responding. Your data is unchanged; you can try again." };
  }
  return s;
}

/* ---------- GitHub ---------- */

export async function fetchLatest(repo: string, doFetch: Fetch = fetch): Promise<Latest | null> {
  const res = await doFetch(`https://api.github.com/repos/${repo}/releases/latest`, {
    headers: { accept: "application/vnd.github+json", "user-agent": `Kofra/${VERSION}`, "x-github-api-version": "2022-11-28" },
    signal: AbortSignal.timeout(8000),
  });
  if (res.status === 404) return null; // no releases yet
  if (!res.ok) throw new Error(`GitHub answered ${res.status}`);
  const r = (await res.json()) as { tag_name?: string; html_url?: string; body?: string | null; published_at?: string | null; draft?: boolean; prerelease?: boolean };
  const version = (r.tag_name ?? "").replace(/^v/, "");
  if (r.draft || r.prerelease || !RELEASE_VERSION.test(version)) return null;
  return { version, url: r.html_url ?? `https://github.com/${repo}/releases/tag/v${version}`, notes: (r.body ?? "").slice(0, 4000), publishedAt: r.published_at ?? null };
}

/** The latest Kofra Desktop installers, one per kind, as direct download links. */
export interface DesktopDownloads {
  version: string;
  files: Array<{ kind: "windows" | "windows-arm64" | "deb" | "appimage" | "mac"; name: string; url: string }>;
}

const DESKTOP_FILES: Array<[DesktopDownloads["files"][number]["kind"], RegExp]> = [
  ["windows", /^kofra-desktop-.+-win(-x64)?\.exe$/],
  ["windows-arm64", /^kofra-desktop-.+-win-arm64\.exe$/],
  ["deb", /^kofra-desktop-.+-linux-amd64\.deb$/],
  ["appimage", /^kofra-desktop-.+-linux-x86_64\.AppImage$/],
  ["mac", /^kofra-desktop-.+-mac-.+\.dmg$/],
];

export async function fetchDesktopDownloads(repo: string, doFetch: Fetch = fetch): Promise<DesktopDownloads | null> {
  const res = await doFetch(`https://api.github.com/repos/${repo}/releases/latest`, {
    headers: { accept: "application/vnd.github+json", "user-agent": `Kofra/${VERSION}`, "x-github-api-version": "2022-11-28" },
    signal: AbortSignal.timeout(8000),
  });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`GitHub answered ${res.status}`);
  const r = (await res.json()) as { tag_name?: string; draft?: boolean; prerelease?: boolean; assets?: Array<{ name?: string; browser_download_url?: string }> };
  const version = (r.tag_name ?? "").replace(/^v/, "");
  if (r.draft || r.prerelease || !RELEASE_VERSION.test(version)) return null;
  const files: DesktopDownloads["files"] = [];
  for (const [kind, re] of DESKTOP_FILES) {
    const a = (r.assets ?? []).find((x) => x.name && x.browser_download_url?.startsWith("https://") && re.test(x.name));
    if (a) files.push({ kind, name: a.name!, url: a.browser_download_url! });
  }
  return { version, files };
}

/* ---------- routes ---------- */

const CHECK_TTL = 60 * 60_000;
const MIN_RECHECK = 30_000;

export function updateRoutes(app: FastifyInstance, ctx: Ctx, opts: { fetch?: Fetch } = {}) {
  const { config } = ctx;
  let cache: { at: number; latest: Latest | null; error?: string } | undefined;

  async function check(force: boolean) {
    const age = cache ? Date.now() - cache.at : Infinity;
    if (cache && (age < (force ? MIN_RECHECK : CHECK_TTL))) return cache;
    if (!config.updateCheck) return (cache = { at: Date.now(), latest: null });
    try {
      cache = { at: Date.now(), latest: await fetchLatest(config.updateRepo, opts.fetch) };
    } catch (err) {
      // Offline or rate limited: say nothing in the UI, try again later.
      app.log.warn({ err: (err as Error).message }, "update check failed");
      cache = { at: Date.now() - CHECK_TTL + 5 * 60_000, latest: null, error: (err as Error).message }; // look again in 5 minutes
    }
    return cache;
  }

  let desktop: { at: number; value: DesktopDownloads | null } | undefined;

  /** What the store's Kofra Desktop page offers: direct downloads of the latest release, or nothing when they can't be found. */
  app.get("/api/v1/store/desktop", async () => {
    if (config.desktopUrl) return { url: config.desktopUrl, downloads: null }; // the admin's own mirror
    if (!desktop || Date.now() - desktop.at > (desktop.value ? CHECK_TTL : 5 * 60_000)) {
      let value: DesktopDownloads | null = null;
      try { if (config.updateCheck) value = await fetchDesktopDownloads(config.updateRepo, opts.fetch); } catch (err) {
        app.log.warn({ err: (err as Error).message }, "desktop download lookup failed");
      }
      desktop = { at: Date.now(), value };
    }
    return { url: undefined, downloads: desktop.value };
  });

  /** Why this install can't update itself, or undefined when it can. */
  function blocker(): string | undefined {
    if (config.installMethod === "docker") return "This copy runs in a container. Pull the new image and recreate the container: your data volume is kept.";
    if (config.installMethod === "manual") return "This copy was not installed from a package. Update it from source, or install the new package.";
    if (!packageName(config.installMethod, "0.0.0")) return `There is no installer for this computer (${process.platform} ${process.arch}). Download the release instead.`;
    return undefined;
  }

  app.get<{ Querystring: { refresh?: string } }>("/api/v1/admin/update", async (req) => {
    requireUser(req, "admin");
    const { latest, at } = await check(req.query.refresh === "1");
    const available = !!latest && compareVersions(latest.version, VERSION) > 0;
    let status = effective(await readStatus(config));
    if (status?.state === "done" || (status && compareVersions(status.version, VERSION) <= 0 && status.state !== "failed")) status = undefined; // finished: we are running it
    const reason = blocker();
    return {
      current: VERSION,
      latest: available ? latest : null,
      available,
      canApply: available && !reason,
      method: config.installMethod,
      reason: available ? reason : undefined,
      status: available ? status ?? null : null,
      checkedAt: new Date(at).toISOString(),
    };
  });

  app.register(async (scope) => {
    await scope.register(rateLimit, limiterOptions());
    const limit = { config: { rateLimit: { max: 6, timeWindow: "1 minute" } } };
    scope.post("/api/v1/admin/update", limit, async (req, reply) => {
      const user = requireUser(req, "admin");
      const { version } = z.object({ version: z.string().regex(RELEASE_VERSION) }).parse(req.body);
      const reason = blocker();
      if (reason) throw new HttpError(409, reason);
      const { latest } = await check(false);
      if (!latest || latest.version !== version) throw new HttpError(409, "That isn't the latest version. Reload the page to see what's current.");
      if (compareVersions(version, VERSION) <= 0) throw new HttpError(409, "Kofra is already up to date.");
      const running = effective(await readStatus(config));
      if (running && ACTIVE.includes(running.state)) throw new HttpError(409, "An update is already in progress.");

      await writeStatus(config, { state: "queued", version, message: "Waiting for the updater to start" });
      const file = requestFile(config);
      await writeFile(`${file}.tmp`, JSON.stringify({ version, requestedAt: new Date().toISOString() }), { mode: 0o644 });
      await rename(`${file}.tmp`, file); // on Linux a systemd path unit starts the updater when this appears
      try {
        if (config.installMethod === "msi") await startWindowsUpdater(config);
      } catch (err) {
        await writeStatus(config, { state: "failed", version, message: "The updater couldn't be started. Your data is unchanged." });
        req.log.error({ err }, "starting the updater failed");
        throw new HttpError(500, "The updater couldn't be started");
      }
      await ctx.db.query(
        "INSERT INTO audit_events (store_id, actor_id, source, action, target, details, hash) VALUES ($1, $2, 'web', 'update.request', $3, $4, md5($3 || now()::text))",
        [user.storeId, user.id, `kofra@${version}`, { from: VERSION }],
      );
      return reply.code(202).send({ ok: true });
    });
  });
}

/**
 * Windows: the service can't install over itself (stopping it would end its children and the
 * running node.exe is locked), so the updater runs from a copy as a one-off SYSTEM task.
 */
async function startWindowsUpdater(config: Config) {
  const runner = join(updateDir(config), "runner");
  await mkdir(runner, { recursive: true });
  const node = join(runner, "node.exe");
  const server = join(runner, "server.mjs");
  await copyFile(process.execPath, node);
  await copyFile(process.argv[1]!, server);
  const task = `"${node}" "${server}" apply-update`;
  await execFile("schtasks", ["/Create", "/F", "/TN", "KofraUpdate", "/SC", "ONCE", "/ST", "00:00", "/RU", "SYSTEM", "/RL", "HIGHEST", "/TR", task]);
  await execFile("schtasks", ["/Run", "/TN", "KofraUpdate"]);
}
