import { createReadStream, createWriteStream } from "node:fs";
import { mkdir, readdir, rename, rm, stat } from "node:fs/promises";
import { join, resolve, sep } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import rateLimit from "@fastify/rate-limit";
import type { FastifyInstance, FastifyRequest } from "fastify";
import type { Config } from "./config.js";
import { type Ctx, HttpError } from "./http.js";
import { type Fetch, RELEASE_VERSION, compareVersions } from "./updates.js";
import { VERSION } from "./version.js";

/*
 * Kofra Desktop updates itself through the store it is connected to, not through GitHub. Stores
 * often sit on internal networks where people's computers can't reach the internet, but the
 * store can. So the app asks GET /api/v1/desktop/update, the store reads the update list
 * (latest.json) from the latest GitHub release or the admin's mirror, and hands out the files
 * through itself, keeping one copy of each on disk.
 *
 * Every file is signed when it is built, and the app checks that signature with the public key
 * compiled into it before installing anything, so neither the store nor a mirror has to be trusted
 * with what gets installed.
 */

/** One platform's entry in a Tauri update list. */
interface Platform {
  url: string;
  signature: string;
}

interface Manifest {
  version: string;
  notes: string;
  pubDate: string | null;
  platforms: Record<string, Platform>;
  /** Where each file in the list is downloaded from, by file name. */
  sources: Map<string, string>;
}

const LIST = "latest.json";
const FILE_NAME = /^[\w.+-]+$/;
const CHECK_TTL = 60 * 60_000;
const RETRY_AFTER_ERROR = 5 * 60_000;
const ID = /^[a-z0-9_]{1,16}$/;
const FILES_PER_MINUTE = 30;

const fileName = (url: string) => {
  try {
    const name = decodeURIComponent(new URL(url, "https://relative.invalid/").pathname.split("/").pop() ?? "");
    return FILE_NAME.test(name) && !name.startsWith(".") ? name : undefined;
  } catch {
    return undefined;
  }
};

/** Reads and checks an update list; `source` says where each file named in it really comes from. */
export function parseManifest(raw: unknown, source: (name: string) => string | undefined): Manifest | null {
  const r = raw as { version?: unknown; notes?: unknown; pub_date?: unknown; platforms?: Record<string, { url?: unknown; signature?: unknown }> } | null;
  const version = typeof r?.version === "string" ? r.version.replace(/^v/, "") : "";
  if (!RELEASE_VERSION.test(version) || !r?.platforms || typeof r.platforms !== "object") return null;
  const platforms: Record<string, Platform> = {};
  const sources = new Map<string, string>();
  for (const [key, p] of Object.entries(r.platforms)) {
    if (!/^[a-z0-9_-]{1,64}$/.test(key) || typeof p?.url !== "string" || typeof p.signature !== "string" || !p.signature) continue;
    const name = fileName(p.url);
    const from = name && source(name);
    if (!name || !from) continue;
    platforms[key] = { url: name, signature: p.signature };
    sources.set(name, from);
  }
  return {
    version,
    notes: typeof r.notes === "string" ? r.notes.slice(0, 4000) : "",
    pubDate: typeof r.pub_date === "string" ? r.pub_date : null,
    platforms,
    sources,
  };
}

/** The update list from the latest GitHub release; files can only come from that release's own assets. */
export async function fetchGitHubManifest(repo: string, doFetch: Fetch = fetch): Promise<Manifest | null> {
  const headers = { "user-agent": `Kofra/${VERSION}` };
  const res = await doFetch(`https://api.github.com/repos/${repo}/releases/latest`, {
    headers: { ...headers, accept: "application/vnd.github+json", "x-github-api-version": "2022-11-28" },
    signal: AbortSignal.timeout(8000),
  });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`GitHub answered ${res.status}`);
  const r = (await res.json()) as { draft?: boolean; prerelease?: boolean; assets?: Array<{ name?: string; browser_download_url?: string }> };
  if (r.draft || r.prerelease) return null;
  const assets = new Map((r.assets ?? []).filter((a) => a.name && a.browser_download_url?.startsWith("https://")).map((a) => [a.name!, a.browser_download_url!]));
  const list = assets.get(LIST);
  if (!list) return null; // a release built without update signing
  const got = await doFetch(list, { headers, signal: AbortSignal.timeout(15000) });
  if (!got.ok) throw new Error(`The update list answered ${got.status}`);
  return parseManifest(await got.json(), (name) => assets.get(name));
}

/** The update list from the admin's mirror: a folder holding latest.json and the files it names. */
export async function fetchMirrorManifest(base: string, doFetch: Fetch = fetch): Promise<Manifest | null> {
  const folder = base.endsWith("/") ? base : `${base}/`;
  const res = await doFetch(new URL(LIST, folder), { headers: { "user-agent": `Kofra/${VERSION}` }, signal: AbortSignal.timeout(15000) });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`The mirror answered ${res.status}`);
  return parseManifest(await res.json(), (name) => new URL(encodeURIComponent(name), folder).toString());
}

export const desktopUpdatesOn = (config: Pick<Config, "desktopUpdates" | "desktopUpdateUrl" | "updateCheck">) =>
  config.desktopUpdates && (!!config.desktopUpdateUrl || config.updateCheck);

export function desktopUpdateRoutes(app: FastifyInstance, ctx: Ctx, opts: { fetch?: Fetch } = {}) {
  const { config } = ctx;
  const dir = resolve(config.dataDir, "desktop-updates");
  let cache: { at: number; value: Manifest | null; failed?: boolean } | undefined;
  let loading: Promise<Manifest | null> | undefined;
  const downloads = new Map<string, Promise<string>>();

  async function manifest(): Promise<Manifest | null> {
    if (!desktopUpdatesOn(config)) return null;
    if (cache && Date.now() - cache.at < (cache.failed ? RETRY_AFTER_ERROR : CHECK_TTL)) return cache.value;
    loading ??= (async () => {
      try {
        const value = config.desktopUpdateUrl ? await fetchMirrorManifest(config.desktopUpdateUrl, opts.fetch) : await fetchGitHubManifest(config.updateRepo, opts.fetch);
        cache = { at: Date.now(), value };
      } catch (err) {
        app.log.warn({ err: (err as Error).message }, "desktop update list unavailable");
        cache = { at: Date.now(), value: cache?.value ?? null, failed: true };
      }
      return cache.value;
    })().finally(() => (loading = undefined));
    return loading;
  }

  const originOf = (req: FastifyRequest) => config.publicUrl ?? `${String(req.headers["x-forwarded-proto"] ?? req.protocol).split(",")[0]}://${req.headers.host}${config.basePath}`;

  /** Asked by Kofra Desktop's updater; 204 means there is nothing newer for it. */
  app.get<{ Querystring: { target?: string; arch?: string; current?: string; bundle?: string } }>("/api/v1/desktop/update", async (req, reply) => {
    const { target = "", arch = "", current = "", bundle = "" } = req.query;
    if (![target, arch].every((v) => ID.test(v)) || (bundle && !ID.test(bundle))) return reply.code(400).send({ error: "target and arch are required" });
    const m = await manifest();
    if (!m || (current && compareVersions(m.version, current) <= 0)) return reply.code(204).send();
    // The same lookup the updater does itself: the exact installer kind first, then the platform.
    const p = (bundle && m.platforms[`${target}-${arch}-${bundle}`]) || m.platforms[`${target}-${arch}`];
    if (!p) return reply.code(204).send();
    reply.header("cache-control", "no-store");
    return {
      version: m.version,
      notes: m.notes,
      pub_date: m.pubDate ?? undefined,
      url: `${originOf(req)}/api/v1/desktop/update/file/${m.version}/${encodeURIComponent(p.url)}`,
      signature: p.signature,
    };
  });

  /** One copy of each file is kept, downloaded the first time someone needs it. */
  async function local(version: string, name: string, from: string): Promise<string> {
    const path = resolve(dir, version, name);
    // version and name come from the update list and are checked there; this keeps every copy inside dir.
    if (!path.startsWith(dir + sep)) throw new Error(`${name}: not a file name`);
    try {
      await stat(path);
      return path;
    } catch {
      /* not downloaded yet */
    }
    const key = `${version}/${name}`;
    let job = downloads.get(key);
    if (!job) {
      job = (async () => {
        await mkdir(join(dir, version), { recursive: true });
        const res = await (opts.fetch ?? fetch)(from, { headers: { "user-agent": `Kofra/${VERSION}` }, signal: AbortSignal.timeout(15 * 60_000) });
        if (!res.ok || !res.body) throw new Error(`${name}: the download answered ${res.status}`);
        const tmp = `${path}.part`;
        try {
          await pipeline(Readable.fromWeb(res.body as import("node:stream/web").ReadableStream), createWriteStream(tmp));
          await rename(tmp, path);
        } catch (err) {
          await rm(tmp, { force: true });
          throw err;
        }
        // Older versions are no longer offered, so their copies can go.
        for (const v of await readdir(dir)) if (v !== version) await rm(join(dir, v), { recursive: true, force: true });
        return path;
      })().finally(() => downloads.delete(key));
      downloads.set(key, job);
    }
    return job;
  }

  // Installers are large, so one address may fetch only so many a minute; an updater asks for one file per update.
  app.register(async (scope) => {
    await scope.register(rateLimit, {
      global: false,
      errorResponseBuilder: () => new HttpError(429, "Too many update downloads from this address. Try again in a minute."),
    });
    const limit = { config: { rateLimit: { max: FILES_PER_MINUTE, timeWindow: "1 minute" } } };
    scope.get<{ Params: { version: string; name: string } }>("/api/v1/desktop/update/file/:version/:name", limit, async (req, reply) => {
      const m = await manifest();
      // Only names from the current update list are served, so nothing from the request reaches the disk.
      const name = m && m.version === req.params.version ? [...m.sources.keys()].find((n) => n === req.params.name) : undefined;
      const from = name && m?.sources.get(name);
      if (!m || !name || !from || !FILE_NAME.test(name)) return reply.code(404).send({ error: "That file isn't part of the current Kofra Desktop update." });
      let path: string;
      try {
        path = await local(m.version, name, from);
      } catch (err) {
        req.log.warn({ err: (err as Error).message }, "desktop update download failed");
        return reply.code(502).send({ error: "The store couldn't fetch this update. Try again later." });
      }
      const { size } = await stat(path);
      reply.header("content-type", "application/octet-stream");
      reply.header("content-length", size);
      reply.header("content-disposition", `attachment; filename="${name}"`);
      return reply.send(createReadStream(path));
    });
  });
}
