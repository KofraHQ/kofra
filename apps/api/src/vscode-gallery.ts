import { createHash } from "node:crypto";
import type { Readable } from "node:stream";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { serveArtifact } from "./catalogue.js";
import { type Ctx, HttpError } from "./http.js";
import { packageDetails, requester } from "./repos.js";
import { offeredOrOtherSql } from "./rollout.js";
import { accessSql } from "./teams.js";
import { findZipEntry, listZip, readZipEntry } from "./zip.js";

/*
 * An extension gallery for VS Code and its open-source builds (VSCodium, Code - OSS and others that let you choose
 * the registry). Apps with .vsix files are served in the format those editors speak, so people can search, install and
 * update extensions from the store's Extensions view. Access follows the store's normal rules, and downloads are
 * counted per person like any other.
 */

const MAX_VSIX = 200 * 1024 * 1024;

export interface VsixInfo {
  publisher: string; name: string; version: string; displayName: string; description: string;
  engine: string; categories: string[]; keywords: string[]; dependencies: string[]; pack: string[];
  icon: string | null; readme: string | null; changelog: string | null;
  manifest: Record<string, unknown>;
}

async function wholeFile(stream: Readable): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of stream) {
    const b = Buffer.isBuffer(c) ? c : Buffer.from(c);
    size += b.length;
    if (size > MAX_VSIX) { stream.destroy(); throw new Error("Extension is larger than the 200 MB the gallery reads"); }
    chunks.push(b);
  }
  return Buffer.concat(chunks);
}

export async function readVsix(stream: Readable): Promise<VsixInfo> {
  const buf = await wholeFile(stream);
  const entries = listZip(buf);
  const pkg = findZipEntry(entries, "extension/package.json");
  if (!pkg) throw new Error("Not an extension: extension/package.json is missing");
  const m = JSON.parse(readZipEntry(buf, pkg, 2 * 1024 * 1024).toString("utf8")) as Record<string, unknown>;
  const str = (v: unknown) => (typeof v === "string" ? v : "");
  const list = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);
  const publisher = str(m.publisher), name = str(m.name), version = str(m.version);
  if (!publisher || !name || !version) throw new Error("package.json needs publisher, name and version");
  const icon = str(m.icon).replace(/^\.?\//, "");
  const has = (n: string) => (findZipEntry(entries, n) ? n : null);
  return {
    publisher, name, version,
    displayName: str(m.displayName) || name, description: str(m.description),
    engine: str((m.engines as Record<string, unknown> | undefined)?.vscode) || "*",
    categories: list(m.categories), keywords: list(m.keywords), dependencies: list(m.extensionDependencies), pack: list(m.extensionPack),
    icon: icon && has(`extension/${icon}`) ? `extension/${icon}` : null,
    readme: has("extension/readme.md"), changelog: has("extension/changelog.md"),
    manifest: m,
  };
}

const Query = z.object({
  filters: z.array(z.object({
    criteria: z.array(z.object({ filterType: z.number(), value: z.string().optional() })).default([]),
    pageNumber: z.number().int().min(1).optional(), pageSize: z.number().int().min(1).max(200).optional(),
    sortBy: z.number().optional(), sortOrder: z.number().optional(),
  })).default([]),
}).passthrough();

const TYPE = {
  vsix: "Microsoft.VisualStudio.Services.VSIXPackage", manifest: "Microsoft.VisualStudio.Code.Manifest", icon: "Microsoft.VisualStudio.Services.Icons.Default",
  details: "Microsoft.VisualStudio.Services.Content.Details", changelog: "Microsoft.VisualStudio.Services.Content.Changelog",
};
const guid = (s: string) => { const h = createHash("sha1").update(s).digest("hex"); return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20, 32)}`; };

interface Row { id: string; file_name: string; storage_key: string; info: unknown; error: string | null; released: Date; channel: string; app_id: string; slug: string }

export function vscodeGalleryRoutes(app: FastifyInstance, ctx: Ctx) {
  async function extensions(user: FastifyRequest["user"], storeId: string) {
    const params: unknown[] = [storeId];
    const rows = await ctx.db.query<Row>(
      `SELECT f.id, f.file_name, f.storage_key, m.info, m.error, r.created_at AS released, r.channel, a.id AS app_id, a.slug
         FROM apps a JOIN releases r ON r.app_id = a.id AND r.state IN ('published', 'deprecated')
         JOIN artifacts f ON f.release_id = r.id AND f.file_name ~* '\\.vsix$'
         LEFT JOIN package_meta m ON m.artifact_id = f.id AND m.kind = 'vsix'
        WHERE a.store_id = $1 AND a.archived_at IS NULL AND ${accessSql(user, params)} AND ${offeredOrOtherSql(user, params)}
        ORDER BY r.created_at DESC, f.file_name`, params);
    const byId = new Map<string, { id: string; publisher: string; name: string; latest: VsixInfo; app_id: string; slug: string; versions: Array<{ info: VsixInfo; row: Row }> }>();
    for (const row of rows) {
      const info = await packageDetails<VsixInfo>(ctx, row, "vsix", readVsix);
      if (!info) continue;
      const id = `${info.publisher}.${info.name}`.toLowerCase();
      const e = byId.get(id) ?? { id, publisher: info.publisher, name: info.name, latest: info, app_id: row.app_id, slug: row.slug, versions: [] };
      if (!byId.has(id)) byId.set(id, e);
      if (!e.versions.some((v) => v.info.version === info.version)) e.versions.push({ info, row });
    }
    return [...byId.values()];
  }

  const originOf = (req: FastifyRequest) => ctx.config.publicUrl ?? `${String(req.headers["x-forwarded-proto"] ?? req.protocol)}://${req.headers.host}${ctx.config.basePath}`;

  function register(prefix: string) {
    const baseOf = (req: FastifyRequest) => `${originOf(req)}${(req.params as { token?: string }).token ? `/vscode/t/${(req.params as { token: string }).token}` : "/vscode"}`;

    app.post(`${prefix}/gallery/extensionquery`, async (req, reply) => {
      const { user, store } = await requester(ctx, req, reply);
      const q = Query.parse(req.body ?? {});
      const f = q.filters[0] ?? { criteria: [] };
      const vals = (t: number) => f.criteria.filter((c) => c.filterType === t && c.value).map((c) => c.value!.toLowerCase());
      const names = vals(7), ids = vals(4), tags = vals(5), text = vals(10)[0];

      let found = await extensions(user, store.id);
      found = found.filter((e) => {
        if (names.length && !names.includes(e.id)) return false;
        if (ids.length && !ids.includes(guid(e.id))) return false;
        if (tags.length && !tags.some((t) => e.latest.keywords.concat(e.latest.categories).some((k) => k.toLowerCase() === t))) return false;
        if (text) {
          const hay = [e.id, e.latest.displayName, e.latest.description, ...e.latest.keywords, ...e.latest.categories].join(" ").toLowerCase();
          if (!text.split(/\s+/).every((w) => hay.includes(w))) return false;
        }
        return true;
      });

      const appIds = found.map((e) => e.app_id);
      const installs = new Map((appIds.length ? await ctx.db.query<{ app_id: string; n: number }>("SELECT app_id, count(*)::int AS n FROM downloads WHERE app_id = ANY($1::uuid[]) GROUP BY app_id", [appIds]) : []).map((r) => [r.app_id, r.n]));
      const ratings = new Map((appIds.length ? await ctx.db.query<{ app_id: string; avg: number; n: number }>("SELECT app_id, avg(rating)::float AS avg, count(*)::int AS n FROM reviews WHERE app_id = ANY($1::uuid[]) GROUP BY app_id", [appIds]) : []).map((r) => [r.app_id, r]));

      if (f.sortBy === 4) found.sort((a, b) => (installs.get(b.app_id) ?? 0) - (installs.get(a.app_id) ?? 0));
      else if (f.sortBy === 1 || f.sortBy === 10) found.sort((a, b) => +b.versions[0]!.row.released - +a.versions[0]!.row.released);
      else found.sort((a, b) => a.latest.displayName.localeCompare(b.latest.displayName));

      const size = f.pageSize ?? 50, page = f.pageNumber ?? 1;
      const base = baseOf(req);
      const shown = found.slice((page - 1) * size, page * size).map((e) => {
        const first = e.versions[e.versions.length - 1]!.row.released, last = e.versions[0]!.row.released;
        const rating = ratings.get(e.app_id);
        return {
          publisher: { publisherId: guid(e.publisher.toLowerCase()), publisherName: e.publisher, displayName: e.publisher, flags: "verified" },
          extensionId: guid(e.id), extensionName: e.name, displayName: e.latest.displayName, flags: "validated",
          lastUpdated: last.toISOString(), publishedDate: first.toISOString(), releaseDate: first.toISOString(),
          shortDescription: e.latest.description, deploymentType: 0,
          versions: e.versions.map(({ info, row }) => {
            const at = `${base}/asset/${encodeURIComponent(info.publisher)}/${encodeURIComponent(info.name)}/${encodeURIComponent(info.version)}`;
            const file = (assetType: string) => ({ assetType, source: `${at}/${assetType}` });
            return {
              version: info.version, flags: "validated", lastUpdated: row.released.toISOString(), targetPlatform: "universal",
              files: [file(TYPE.vsix), file(TYPE.manifest), ...(info.icon ? [file(TYPE.icon)] : []), ...(info.readme ? [file(TYPE.details)] : []), ...(info.changelog ? [file(TYPE.changelog)] : [])],
              properties: [
                { key: "Microsoft.VisualStudio.Code.Engine", value: info.engine },
                { key: "Microsoft.VisualStudio.Code.ExtensionDependencies", value: info.dependencies.join(",") },
                { key: "Microsoft.VisualStudio.Code.ExtensionPack", value: info.pack.join(",") },
                { key: "Microsoft.VisualStudio.Code.PreRelease", value: row.channel === "stable" ? "false" : "true" },
              ],
              assetUri: at, fallbackAssetUri: at,
            };
          }),
          categories: e.latest.categories, tags: e.latest.keywords,
          statistics: [{ statisticName: "install", value: installs.get(e.app_id) ?? 0 }, ...(rating ? [{ statisticName: "averagerating", value: rating.avg }, { statisticName: "ratingcount", value: rating.n }] : [])],
          installationTargets: [{ target: "Microsoft.VisualStudio.Code", targetVersion: e.latest.engine }],
        };
      });
      return reply.header("cache-control", "private, no-cache").send({
        results: [{ extensions: shown, pagingToken: null, resultMetadata: [{ metadataType: "ResultCount", metadataItems: [{ name: "TotalCount", count: found.length }] }] }],
      });
    });

    app.get<{ Params: { publisher: string; name: string; version: string; assetType: string } }>(`${prefix}/asset/:publisher/:name/:version/:assetType`, async (req, reply) => {
      const { user, store } = await requester(ctx, req, reply);
      const id = `${req.params.publisher}.${req.params.name}`.toLowerCase();
      const ext = (await extensions(user, store.id)).find((e) => e.id === id);
      const hit = ext?.versions.find((v) => v.info.version === req.params.version);
      if (!ext || !hit) throw new HttpError(404, "Not found");
      const t = req.params.assetType;
      if (t === TYPE.vsix) return serveArtifact(ctx, req as FastifyRequest, reply, hit.row.id);
      if (t === TYPE.manifest) return reply.type("application/json").header("cache-control", "private, max-age=300").send(hit.info.manifest);
      const inner = t === TYPE.icon ? hit.info.icon : t === TYPE.details ? hit.info.readme : t === TYPE.changelog ? hit.info.changelog : null;
      if (!inner) throw new HttpError(404, "Not found");
      const zip = await wholeFile((await ctx.storage.open(hit.row.storage_key)).stream);
      const entry = findZipEntry(listZip(zip), inner);
      if (!entry) throw new HttpError(404, "Not found");
      const type = t === TYPE.icon ? (/\.png$/i.test(inner) ? "image/png" : /\.svg$/i.test(inner) ? "image/svg+xml" : "image/jpeg") : "text/markdown; charset=utf-8";
      return reply.type(type).header("cache-control", "private, max-age=300").header("x-content-type-options", "nosniff").send(readZipEntry(zip, entry));
    });

    // The page an editor opens from an extension's "more" link.
    app.get<{ Querystring: { itemName?: string } }>(`${prefix}/item`, async (req, reply) => {
      const { user, store } = await requester(ctx, req, reply);
      const id = (req.query.itemName ?? "").toLowerCase();
      const ext = (await extensions(user, store.id)).find((e) => e.id === id);
      if (!ext) throw new HttpError(404, "Not found");
      return reply.redirect(`/apps/${ext.slug}`);
    });
  }

  register("/vscode");
  register("/vscode/t/:token");
}
