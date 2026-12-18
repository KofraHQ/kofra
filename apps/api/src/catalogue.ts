import type { MultipartFile } from "@fastify/multipart";
import { Readable } from "node:stream";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { type Arch, type Os, detectArch, detectClient, detectOs, pickArtifact } from "./detect.js";
import { type FlowSnapshot, STORE_REVIEW, checkDetails, flowForRelease, isApprover, notifyStage, stageAccess } from "./approvals.js";
import { type Ctx, type CurrentUser, HttpError, can, requirePermission, requirePublisherOr, requireScope, requireUser } from "./http.js";
import { queueStaticChecks, runNetworkChecks } from "./netcheck.js";
import { MAX_SBOM_BYTES, type ParsedSbom, latestSbom, latestSboms, parseSbom, queueSbom, readSbomPart, saveSbom, searchComponents } from "./sbom.js";
import { queueScan, runScans, scanSummaries, scanningOn } from "./scan.js";
import { fetchSource, saveSnapshot, sourceRequestOf, sourceSettingsOf } from "./source.js";
import { FileTooLargeError, type StoredFile } from "./storage.js";
import { mustSignIn, policyOf, publicStore } from "./store.js";
import { accessSql, canSeeApp, hasAccess, visibleSql } from "./teams.js";

const SLUG = /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/;
const VERSION = /^[0-9A-Za-z][0-9A-Za-z.+_-]{0,63}$/;
const OS_VALUES = ["windows", "macos", "linux", "android", "ios", "web", "firmware", "any"] as const;
const ARCH_VALUES = ["x64", "arm64", "x86", "armv7", "universal", "any"] as const;
const IMAGE_TYPES: Record<string, string> = { "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp" };
const MAX_IMAGE = 10 * 1024 * 1024;
const MAX_SCREENSHOTS = 12;

const NewApp = z.object({
  slug: z.string().regex(SLUG, "use lowercase letters, numbers and dashes"),
  name: z.string().trim().min(1).max(80),
  type: z.string().regex(/^[a-z][a-z0-9-]{1,40}$/),
  summary: z.string().trim().min(1).max(140),
  description: z.string().max(10_000).default(""),
  category: z.string().trim().max(40).optional(),
  homepage: z.url().max(300).optional().or(z.literal("").transform(() => undefined)),
});
const AppPatch = NewApp.omit({ slug: true, type: true }).partial().extend({ visibility: z.enum(["everyone", "teams", "request"]).optional(), teamIds: z.array(z.uuid()).max(50).optional() });
const ReviewBody = z.object({ rating: z.number().int().min(1).max(5), body: z.string().trim().max(4000).default("") });

interface AppRow {
  id: string;
  store_id: string;
  slug: string;
  type: string;
  owner_id: string | null;
  icon_key: string | null;
  category: string | null;
  homepage: string | null;
  visibility: string;
}

/* ---------------- access helpers ---------------- */

/** Sends one file after the usual checks (who may see the app, release state) and counts the download. Package-manager views reuse it. */
export async function serveArtifact(ctx: Ctx, req: FastifyRequest, reply: FastifyReply, id: string) {
  const user = await viewer(ctx, req);
  if (!/^[0-9a-f-]{36}$/.test(id)) throw new HttpError(404, "File not found");
  const f = await ctx.db.one<{ id: string; file_name: string; storage_key: string; os: string; state: string; app_id: string; store_id: string; owner_id: string | null; visibility: string; flow: FlowSnapshot | null }>(
    `SELECT f.id, f.file_name, f.storage_key, f.os, r.state, r.app_id, f.store_id, a.owner_id, a.visibility, r.approval_flow AS flow
       FROM artifacts f JOIN releases r ON r.id = f.release_id JOIN apps a ON a.id = r.app_id WHERE f.id = $1`,
    [id],
  );
  if (!f) throw new HttpError(404, "File not found");
  // The people approving a release need its files to check them, whoever may use the app.
  const approver = f.state === "in_review" && !!user && (can(user, "releases.review") || (await Promise.all(
    (f.flow ?? STORE_REVIEW).stages.map((s) => stageAccess(ctx.db, user, s, { adminsOverride: false })))).some((x) => x.ok));
  if (!approver && !(await hasAccess(ctx, user, { id: f.app_id, visibility: f.visibility, owner_id: f.owner_id }))) throw new HttpError(404, "File not found");
  const privileged = user && (user.role === "admin" || can(user, "apps.manage") || user.id === f.owner_id || approver);
  if (!["published", "deprecated"].includes(f.state) && !privileged) throw new HttpError(404, "File not found");
  if (["published", "deprecated"].includes(f.state)) {
    await ctx.db.query("INSERT INTO downloads (store_id, app_id, artifact_id, user_id, os) VALUES ($1, $2, $3, $4, $5)", [
      f.store_id, f.app_id, f.id, user?.id ?? null, detectClient(req.headers).os,
    ]);
  }
  const { stream, size } = await ctx.storage.open(f.storage_key);
  // Chrome and Edge offer to add a .crx only when it's sent as an extension. On a managed browser whose policy
  // allows this store (ExtensionSettings install_sources), that makes "Add to Chrome" a one-click install.
  const crx = /\.crx$/i.test(f.file_name);
  return reply
    .type(crx ? "application/x-chrome-extension" : "application/octet-stream")
    .header("content-length", size)
    .header("content-disposition", `${crx ? "inline" : "attachment"}; filename="${f.file_name.replace(/"/g, "")}"; filename*=UTF-8''${encodeURIComponent(f.file_name)}`)
    .header("x-content-type-options", "nosniff")
    .send(stream);
}

async function viewer(ctx: Ctx, req: FastifyRequest): Promise<CurrentUser | undefined> {
  const store = await ctx.store();
  if (!store) throw new HttpError(503, "Store is not set up yet");
  if (mustSignIn(ctx, store)) return requireUser(req);
  return req.user;
}

/** Loads an app. Pass the request when the caller is browsing: apps limited to teams then look like they don't exist to everyone else. */
async function loadApp(ctx: Ctx, slug: string, req?: FastifyRequest, opts: { listingOnly?: boolean } = {}): Promise<AppRow> {
  const store = await ctx.store();
  const app = await ctx.db.one<AppRow>(
    "SELECT id, store_id, slug, type, owner_id, icon_key, category, homepage, visibility FROM apps WHERE store_id = $1 AND slug = $2 AND archived_at IS NULL",
    [store?.id, slug],
  );
  if (!app) throw new HttpError(404, "App not found");
  // Hidden apps look like they don't exist. Requestable apps can be looked at (name, summary, icon) but not used.
  if (req && !(opts.listingOnly ? await canSeeApp(ctx, req.user, app) : await hasAccess(ctx, req.user, app))) throw new HttpError(404, "App not found");
  return app;
}

const canManage = (u: CurrentUser | undefined, app: AppRow) => !!u && (u.role === "admin" || can(u, "apps.manage") || u.id === app.owner_id);

function requireManage(req: FastifyRequest, app: AppRow): CurrentUser {
  const u = requirePublisherOr(req, "apps.manage");
  requireScope(u, "publish");
  if (!canManage(u, app)) throw new HttpError(403, "Only the app's owner or an admin can change it");
  return u;
}

function clientOf(req: FastifyRequest<{ Querystring: { os?: string; arch?: string } }>): { os: Os; arch: Arch } {
  const d = detectClient(req.headers);
  const q = req.query ?? {};
  return {
    os: (OS_VALUES as readonly string[]).includes(q.os ?? "") ? (q.os as Os) : d.os,
    arch: (ARCH_VALUES as readonly string[]).includes(q.arch ?? "") ? (q.arch as Arch) : d.arch,
  };
}

export const safeName = (n: string) => n.replace(/^.*[\\/]/, "").replace(/[^\w.+@ -]/g, "_").slice(0, 200) || "file";

export async function storeImage(ctx: Ctx, file: MultipartFile): Promise<StoredFile & { contentType: string }> {
  const contentType = file.mimetype;
  if (!IMAGE_TYPES[contentType]) throw new HttpError(415, "Use a PNG, JPEG or WebP image");
  try {
    const stored = await ctx.storage.put(file.file, MAX_IMAGE);
    return { ...stored, contentType };
  } catch (err) {
    if (err instanceof FileTooLargeError) throw new HttpError(413, "Images can be at most 10 MB");
    throw err;
  }
}

/* ---------------- queries ---------------- */

const LIST_SQL = `
  SELECT a.id, a.slug, a.type, a.category, a.icon_key AS "iconKey", a.owner_id AS "ownerId",
         l.title AS name, l.short_description AS summary,
         coalesce(u.name, u.email) AS publisher, u.team AS team,
         r.version, r.channel, r.published_at AS "updatedAt", r.id AS "releaseId", r.source,
         coalesce(f.files, '[]'::json) AS files,
         coalesce(d.n, 0)::int AS downloads,
         coalesce(rv.avg, 0)::float AS rating, coalesce(rv.n, 0)::int AS "ratingCount",
         coalesce(lk.n, 0)::int AS likes,
         (SELECT count(*) FROM releases x WHERE x.app_id = a.id AND x.state = 'in_review')::int AS "pendingReleases",
         (SELECT min(x.published_at) FROM releases x WHERE x.app_id = a.id AND x.state IN ('published', 'deprecated')) AS "firstPublishedAt",
         coalesce(d30.n, 0)::int AS "downloads30d",
         a.promoted_at AS "promotedAt", a.promo_headline AS "promoHeadline", a.promo_tone AS "promoTone",
         l.description, a.visibility
    FROM apps a
    JOIN listings l ON l.app_id = a.id AND l.locale = 'en'
    LEFT JOIN users u ON u.id = a.owner_id
    LEFT JOIN LATERAL (
      SELECT * FROM releases r WHERE r.app_id = a.id AND r.state = 'published'
       ORDER BY r.published_at DESC LIMIT 1) r ON true
    LEFT JOIN LATERAL (
      SELECT json_agg(json_build_object('id', f.id, 'fileName', f.file_name, 'os', f.os, 'arch', f.arch, 'size', f.size, 'sha256', f.sha256, 'signed', f.signer_fingerprint IS NOT NULL) ORDER BY f.file_name) AS files
        FROM artifacts f WHERE f.release_id = r.id) f ON true
    LEFT JOIN LATERAL (SELECT count(*) AS n FROM downloads d WHERE d.app_id = a.id) d ON true
    LEFT JOIN LATERAL (SELECT count(*) AS n FROM downloads d WHERE d.app_id = a.id AND d.at > now() - interval '30 days') d30 ON true
    LEFT JOIN LATERAL (SELECT avg(rating) AS avg, count(*) AS n FROM reviews v WHERE v.app_id = a.id) rv ON true
    LEFT JOIN LATERAL (SELECT count(*) AS n FROM likes k WHERE k.app_id = a.id) lk ON true
   WHERE a.store_id = $1 AND a.archived_at IS NULL`;

interface ListRow {
  id: string;
  slug: string;
  type: string;
  iconKey: string | null;
  ownerId: string | null;
  name: string;
  summary: string;
  version: string | null;
  updatedAt: string | null;
  locked?: boolean;
  files: Array<{ id: string; fileName: string; os: string; arch: string; size: number; sha256: string; signed: boolean }>;
  [k: string]: unknown;
}

function presentListRow(row: ListRow, client: { os: string; arch: string }) {
  const { iconKey, files: allFiles, description, ...rest } = row;
  void description;
  // Someone who hasn't been let in sees the listing only: no files, versions or numbers.
  const files = row.locked ? [] : allFiles;
  if (row.locked) Object.assign(rest, { version: null, updatedAt: null, downloads: 0, downloads30d: 0, rating: 0, ratingCount: 0, likes: 0, releaseId: null });
  const match = pickArtifact(files, client);
  const platforms = [...new Set(files.map((f) => f.os))];
  return {
    ...rest,
    iconUrl: iconKey ? `/media/icon/${row.slug}` : null,
    platforms,
    files,
    match: match ? { id: match.id, fileName: match.fileName, os: match.os, arch: match.arch, size: match.size, sha256: (match as { sha256?: string }).sha256, url: `/download/${match.id}` } : null,
  };
}

/* ---------------- routes ---------------- */

export function catalogueRoutes(app: FastifyInstance, ctx: Ctx) {
  type ListQuery = { Querystring: { type?: string; q?: string; os?: string; arch?: string; mine?: string; downloaded?: string; all?: string } };

  app.get<ListQuery>("/api/v1/apps", async (req) => {
    const user = await viewer(ctx, req);
    const store = (await ctx.store())!;
    const client = clientOf(req);
    const params: unknown[] = [store.id];
    // "locked" marks requestable apps this person can't use yet.
    let sql = LIST_SQL.replace("l.description, a.visibility", `l.description, a.visibility, (NOT ${accessSql(user, params)}) AS locked`);
    sql += visibleSql(user, params);
    if (req.query.mine === "1") {
      const u = requirePublisherOr(req, "apps.manage");
      params.push(u.id);
      sql += ` AND (a.owner_id = $${params.length} OR ${u.role === "admin" || can(u, "apps.manage") ? "true" : "false"})`;
    } else if (req.query.all === "1") {
      // The console's app list: every app, released or not, for the people who look after the store.
      const u = requireUser(req);
      if (!(can(u, "apps.manage") || can(u, "releases.review") || (await isApprover(ctx.db, u)))) throw new HttpError(403, "Only the store's admins and reviewers see every app");
    } else {
      sql += " AND r.id IS NOT NULL";
    }
    // My downloads: the apps this person has downloaded, most recent first.
    let downloaded: Map<string, string> | null = null;
    if (req.query.downloaded === "1") {
      const u = requireUser(req);
      params.push(u.id);
      sql += ` AND EXISTS (SELECT 1 FROM downloads dl WHERE dl.app_id = a.id AND dl.user_id = $${params.length})`;
      const last = await ctx.db.query<{ app_id: string; at: string }>(
        "SELECT app_id, max(at) AS at FROM downloads WHERE user_id = $1 AND store_id = $2 GROUP BY app_id", [u.id, store.id]);
      downloaded = new Map(last.map((r) => [r.app_id, new Date(r.at).toISOString()]));
    }
    if (req.query.type) {
      params.push(req.query.type);
      sql += ` AND a.type = $${params.length}`;
    }
    if (req.query.q) {
      params.push(`%${req.query.q.slice(0, 100).replace(/[%_\\]/g, "\\$&")}%`);
      sql += ` AND (l.title ILIKE $${params.length} OR l.short_description ILIKE $${params.length} OR coalesce(u.name, u.email) ILIKE $${params.length})`;
    }
    const rows = (await ctx.db.query<ListRow>(sql, params)).map((r) => presentListRow(r, client));
    // Apps with a build for this device come first, then the most recently updated.
    const time = (v: unknown) => (v ? new Date(v as string).getTime() : 0);
    rows.sort((a, b) => Number(!!b.match) - Number(!!a.match) || time(b.updatedAt) - time(a.updatedAt));
    if (downloaded) {
      for (const r of rows) (r as Record<string, unknown>).downloadedAt = downloaded.get(r.id) ?? null;
      rows.sort((a, b) => time((b as Record<string, unknown>).downloadedAt) - time((a as Record<string, unknown>).downloadedAt));
    }
    void user;
    return { client, items: rows, total: rows.length };
  });

  app.post("/api/v1/apps", async (req, reply) => {
    const u = requireUser(req, "publisher");
    requireScope(u, "publish");
    const body = NewApp.parse(req.body);
    const store = (await ctx.store())!;
    if (!publicStore(store).enabledAppTypes.includes(body.type)) throw new HttpError(422, `This store doesn't accept "${body.type}" apps`);
    const created = await ctx.db.tx(async (db) => {
      if (await db.one("SELECT 1 FROM apps WHERE store_id = $1 AND slug = $2", [store.id, body.slug])) {
        throw new HttpError(409, "An app with that short name already exists");
      }
      const org = await db.one<{ id: string }>("SELECT id FROM organizations WHERE store_id = $1 ORDER BY created_at LIMIT 1", [store.id]);
      const a = await db.one<{ id: string }>(
        `INSERT INTO apps (store_id, org_id, slug, type, visibility, category, owner_id, homepage)
         VALUES ($1, $2, $3, $4, 'org', $5, $6, $7) RETURNING id`,
        [store.id, org!.id, body.slug, body.type, body.category ?? null, u.id, body.homepage ?? null],
      );
      await db.query(
        "INSERT INTO listings (app_id, store_id, locale, title, short_description, description) VALUES ($1, $2, 'en', $3, $4, $5)",
        [a!.id, store.id, body.name, body.summary, body.description],
      );
      return a!;
    });
    return reply.code(201).send({ id: created.id, slug: body.slug });
  });

  app.get<{ Params: { slug: string }; Querystring: { os?: string; arch?: string } }>("/api/v1/apps/:slug", async (req) => {
    const user = await viewer(ctx, req);
    const a = await loadApp(ctx, req.params.slug, req, { listingOnly: true });
    const manage = canManage(user, a);
    if (!(await hasAccess(ctx, user, a))) {
      // Requestable app and this person isn't in yet: the listing, and where their request stands.
      const l = await ctx.db.one<{ title: string; short_description: string; description: string }>("SELECT title, short_description, description FROM listings WHERE app_id = $1 AND locale = 'en'", [a.id]);
      const o = a.owner_id ? await ctx.db.one<{ name: string | null; email: string }>("SELECT name, email FROM users WHERE id = $1", [a.owner_id]) : undefined;
      const mine = user ? await ctx.db.one("SELECT id, status, note, decision_note AS \"decisionNote\", created_at AS \"createdAt\", decided_at AS \"decidedAt\" FROM access_requests WHERE app_id = $1 AND user_id = $2 AND status <> 'withdrawn' ORDER BY created_at DESC LIMIT 1", [a.id, user.id]) : undefined;
      return {
        locked: true, slug: a.slug, type: a.type, category: a.category, name: l?.title, summary: l?.short_description, description: l?.description,
        publisher: o ? o.name ?? o.email : null, iconUrl: a.icon_key ? `/media/icon/${a.slug}` : null, visibility: "request",
        accessRequest: mine ?? null, canRequest: !!user, canManage: false, client: clientOf(req), match: null, latest: null, releases: [], screenshots: [],
      };
    }
    const teams = manage ? await ctx.db.query<{ id: string; name: string }>("SELECT t.id, t.name FROM app_teams x JOIN teams t ON t.id = x.team_id WHERE x.app_id = $1 ORDER BY lower(t.name)", [a.id]) : [];
    const listing = await ctx.db.one<{ title: string; short_description: string; description: string }>(
      "SELECT title, short_description, description FROM listings WHERE app_id = $1 AND locale = 'en'",
      [a.id],
    );
    const owner = a.owner_id ? await ctx.db.one<{ name: string | null; email: string }>("SELECT name, email FROM users WHERE id = $1", [a.owner_id]) : undefined;
    const states = manage ? ["published", "scanning", "scan_failed", "in_review", "rejected", "deprecated", "yanked"] : ["published", "deprecated"];
    const releases = await ctx.db.query<{ id: string; files: ListRow["files"]; state: string }>(
      `SELECT r.id, r.version, r.channel, r.state, r.notes, r.source, r.review_note AS "reviewNote", r.approval_flow IS NOT NULL AS approved,
              r.published_at AS "publishedAt", r.created_at AS "createdAt",
              coalesce((SELECT json_agg(json_build_object('id', f.id, 'fileName', f.file_name, 'os', f.os, 'arch', f.arch,
                         'size', f.size, 'sha256', f.sha256, 'signed', f.signer_fingerprint IS NOT NULL) ORDER BY f.os, f.arch)
                         FROM artifacts f WHERE f.release_id = r.id), '[]'::json) AS files
         FROM releases r WHERE r.app_id = $1 AND r.state = ANY($2)
        ORDER BY coalesce(r.published_at, r.created_at) DESC`,
      [a.id, states],
    );
    const sboms = await latestSboms(ctx.db, releases.map((r) => r.id));
    for (const r of releases) {
      const b = sboms.get(r.id);
      (r as Record<string, unknown>).sbom = b ? { format: b.format, specVersion: b.specVersion, origin: b.origin, components: b.components, note: b.note, createdAt: b.createdAt } : null;
    }
    if (manage) {
      const scans = await scanSummaries(ctx, releases.map((r) => r.id));
      for (const r of releases) (r as Record<string, unknown>).scan = scans.get(r.id) ?? null;
    }
    const latest = releases.find((r) => r.state === "published");
    const client = clientOf(req);
    const match = latest ? pickArtifact(latest.files, client) : undefined;
    const screenshots = await ctx.db.query<{ id: string; caption: string | null }>(
      "SELECT id, caption FROM screenshots WHERE app_id = $1 ORDER BY position, created_at",
      [a.id],
    );
    const ratings = await ctx.db.query<{ rating: number; n: number }>(
      "SELECT rating, count(*)::int AS n FROM reviews WHERE app_id = $1 GROUP BY rating",
      [a.id],
    );
    const histogram = [5, 4, 3, 2, 1].map((star) => ({ star, count: ratings.find((r) => Number(r.rating) === star)?.n ?? 0 }));
    const ratingCount = histogram.reduce((s, h) => s + h.count, 0);
    const downloads = await ctx.db.one<{ total: number; last30: number }>(
      `SELECT count(*)::int AS total, count(*) FILTER (WHERE at > now() - interval '30 days')::int AS last30 FROM downloads WHERE app_id = $1`,
      [a.id],
    );
    const daily = await ctx.db.query<{ day: string; n: number }>(
      `SELECT to_char(d::date, 'YYYY-MM-DD') AS day,
              (SELECT count(*)::int FROM downloads x WHERE x.app_id = $1 AND x.at >= d AND x.at < d + interval '1 day') AS n
         FROM generate_series(date_trunc('day', now()) - interval '29 days', date_trunc('day', now()), interval '1 day') d`,
      [a.id],
    );
    const likes = await ctx.db.one<{ n: number; mine: boolean }>(
      "SELECT count(*)::int AS n, coalesce(bool_or(user_id = $2), false) AS mine FROM likes WHERE app_id = $1",
      [a.id, user?.id ?? null],
    );
    const myReview = user
      ? await ctx.db.one("SELECT rating, body, updated_at AS \"updatedAt\" FROM reviews WHERE app_id = $1 AND user_id = $2", [a.id, user.id])
      : undefined;
    return {
      id: a.id,
      slug: a.slug,
      type: a.type,
      category: a.category,
      homepage: a.homepage,
      name: listing?.title,
      summary: listing?.short_description,
      description: listing?.description,
      publisher: owner ? owner.name ?? owner.email : null,
      iconUrl: a.icon_key ? `/media/icon/${a.slug}` : null,
      screenshots: screenshots.map((s) => ({ id: s.id, caption: s.caption, url: `/media/screenshot/${s.id}` })),
      client,
      match: match ? { ...match, url: `/download/${match.id}` } : null,
      latest: latest ?? null,
      releases,
      rating: { average: ratingCount ? histogram.reduce((s, h) => s + h.star * h.count, 0) / ratingCount : 0, count: ratingCount, histogram },
      downloads: { total: downloads?.total ?? 0, last30Days: downloads?.last30 ?? 0, daily },
      likes: { count: likes?.n ?? 0, likedByMe: likes?.mine ?? false },
      myReview: myReview ?? null,
      visibility: a.visibility === "teams" || a.visibility === "request" ? a.visibility : "everyone",
      teams,
      canManage: manage,
      isOwner: !!user && user.id === a.owner_id,
      promoted: (await ctx.db.one<{ p: boolean; headline: string | null; tone: number }>("SELECT promoted_at IS NOT NULL AS p, promo_headline AS headline, promo_tone AS tone FROM apps WHERE id = $1", [a.id])) ?? null,
    };
  });

  /* ---------- promotion (admins) ---------- */
  app.put<{ Params: { slug: string } }>("/api/v1/apps/:slug/promote", async (req) => {
    requirePermission(req, "apps.manage");
    const a = await loadApp(ctx, req.params.slug);
    const body = z.object({ headline: z.string().trim().max(120).optional(), tone: z.number().int().min(0).max(7).default(0) }).parse(req.body ?? {});
    await ctx.db.query("UPDATE apps SET promoted_at = coalesce(promoted_at, now()), promo_headline = $2, promo_tone = $3 WHERE id = $1", [a.id, body.headline || null, body.tone]);
    return { ok: true };
  });
  app.delete<{ Params: { slug: string } }>("/api/v1/apps/:slug/promote", async (req) => {
    requirePermission(req, "apps.manage");
    const a = await loadApp(ctx, req.params.slug);
    await ctx.db.query("UPDATE apps SET promoted_at = NULL, promo_headline = NULL WHERE id = $1", [a.id]);
    return { ok: true };
  });

  app.patch<{ Params: { slug: string } }>("/api/v1/apps/:slug", async (req) => {
    const a = await loadApp(ctx, req.params.slug);
    requireManage(req, a);
    const body = AppPatch.parse(req.body);
    await ctx.db.tx(async (db) => {
      const raw = (req.body ?? {}) as Record<string, unknown>;
      if ("category" in raw) await db.query("UPDATE apps SET category = $2 WHERE id = $1", [a.id, body.category || null]);
      if ("homepage" in raw) await db.query("UPDATE apps SET homepage = $2 WHERE id = $1", [a.id, body.homepage ?? null]);
      if (body.visibility) {
        const u = req.user!;
        const ids = body.visibility === "everyone" ? [] : [...new Set(body.teamIds ?? [])];
        if (body.visibility === "teams" && !ids.length) throw new HttpError(422, "Choose at least one team", "Or make the app visible to everyone.");
        // Publishers can only share with teams they belong to; admins can use any.
        const ok = ids.length
          ? await db.query<{ id: string }>(
              `SELECT t.id FROM teams t WHERE t.store_id = $1 AND t.id = ANY($2::uuid[]) AND ($4 OR EXISTS (SELECT 1 FROM team_members m WHERE m.team_id = t.id AND m.user_id = $3))`,
              [a.store_id, ids, u.id, u.role === "admin" || can(u, "teams.manage")])
          : [];
        if (ok.length !== ids.length) throw new HttpError(422, "You can only choose teams you belong to");
        await db.query("UPDATE apps SET visibility = $2 WHERE id = $1", [a.id, body.visibility === "everyone" ? "org" : body.visibility]);
        await db.query("DELETE FROM app_teams WHERE app_id = $1", [a.id]);
        for (const id of ids) await db.query("INSERT INTO app_teams (app_id, team_id) VALUES ($1, $2)", [a.id, id]);
      }
      await db.query(
        `UPDATE listings SET title = coalesce($2, title), short_description = coalesce($3, short_description),
                description = coalesce($4, description), updated_at = now() WHERE app_id = $1 AND locale = 'en'`,
        [a.id, body.name ?? null, body.summary ?? null, body.description ?? null],
      );
    });
    return { ok: true };
  });

  app.delete<{ Params: { slug: string } }>("/api/v1/apps/:slug", async (req) => {
    const a = await loadApp(ctx, req.params.slug);
    requireManage(req, a);
    await ctx.db.query("UPDATE apps SET archived_at = now() WHERE id = $1", [a.id]);
    return { ok: true };
  });

  /* ---------- icon and screenshots ---------- */

  app.post<{ Params: { slug: string } }>("/api/v1/apps/:slug/icon", async (req) => {
    const a = await loadApp(ctx, req.params.slug);
    requireManage(req, a);
    const file = await req.file();
    if (!file) throw new HttpError(422, "Attach an image");
    const img = await storeImage(ctx, file);
    await ctx.db.query("UPDATE apps SET icon_key = $2 WHERE id = $1", [a.id, `${img.key}:${img.contentType}`]);
    return { iconUrl: `/media/icon/${a.slug}` };
  });

  app.post<{ Params: { slug: string } }>("/api/v1/apps/:slug/screenshots", async (req, reply) => {
    const a = await loadApp(ctx, req.params.slug);
    requireManage(req, a);
    const count = (await ctx.db.one<{ n: number }>("SELECT count(*)::int AS n FROM screenshots WHERE app_id = $1", [a.id]))!.n;
    const added: Array<{ id: string; url: string }> = [];
    let position = count;
    for await (const part of req.parts()) {
      if (part.type !== "file") continue;
      if (position >= MAX_SCREENSHOTS) throw new HttpError(422, `An app can have at most ${MAX_SCREENSHOTS} screenshots`);
      const img = await storeImage(ctx, part);
      const row = await ctx.db.one<{ id: string }>(
        "INSERT INTO screenshots (store_id, app_id, storage_key, content_type, position) VALUES ($1, $2, $3, $4, $5) RETURNING id",
        [a.store_id, a.id, img.key, img.contentType, position++],
      );
      added.push({ id: row!.id, url: `/media/screenshot/${row!.id}` });
    }
    if (!added.length) throw new HttpError(422, "Attach at least one image");
    return reply.code(201).send({ items: added });
  });

  app.delete<{ Params: { slug: string; id: string } }>("/api/v1/apps/:slug/screenshots/:id", async (req) => {
    const a = await loadApp(ctx, req.params.slug);
    requireManage(req, a);
    await ctx.db.query("DELETE FROM screenshots WHERE id = $1 AND app_id = $2", [req.params.id, a.id]);
    return { ok: true };
  });

  const sendStored = async (reply: FastifyReply, key: string, contentType: string) => {
    const { stream, size } = await ctx.storage.open(key);
    return reply
      .type(contentType)
      .header("content-length", size)
      .header("cache-control", "private, max-age=86400")
      .header("x-content-type-options", "nosniff")
      .send(stream);
  };

  app.get<{ Params: { id: string } }>("/media/screenshot/:id", async (req, reply) => {
    await viewer(ctx, req);
    if (!/^[0-9a-f-]{36}$/.test(req.params.id)) throw new HttpError(404, "Not found");
    const s = await ctx.db.one<{ storage_key: string; content_type: string; app_id: string; visibility: string; owner_id: string | null }>(
      "SELECT s.storage_key, s.content_type, a.id AS app_id, a.visibility, a.owner_id FROM screenshots s JOIN apps a ON a.id = s.app_id WHERE s.id = $1", [req.params.id]);
    if (!s || !(await hasAccess(ctx, req.user, { id: s.app_id, visibility: s.visibility, owner_id: s.owner_id }))) throw new HttpError(404, "Not found");
    return sendStored(reply, s.storage_key, s.content_type);
  });

  app.get<{ Params: { slug: string } }>("/media/icon/:slug", async (req, reply) => {
    await viewer(ctx, req);
    const a = await loadApp(ctx, req.params.slug, req, { listingOnly: true });
    if (!a.icon_key) throw new HttpError(404, "Not found");
    const [key, type] = a.icon_key.split(":");
    return sendStored(reply, key!, type!);
  });

  /* ---------- releases ---------- */

  app.post<{ Params: { slug: string } }>("/api/v1/apps/:slug/releases", async (req, reply) => {
    const a = await loadApp(ctx, req.params.slug);
    const u = requireManage(req, a);
    const store = (await ctx.store())!;
    const policy = policyOf(store);
    const fields: Record<string, string> = {};
    const files: Array<StoredFile & { fileName: string; contentType: string; os?: string; arch?: string }> = [];
    let sourceArchive: (StoredFile & { fileName: string }) | undefined;
    let sbom: { file: StoredFile; parsed: ParsedSbom } | undefined;

    for await (const part of req.parts()) {
      if (part.type === "field") {
        fields[part.fieldname] = String(part.value).slice(0, 10_000);
        continue;
      }
      // The source code as a zip travels with the installers but isn't one of them.
      if (part.fieldname === "sourceArchive") {
        if (sourceArchive) throw new HttpError(422, "Send one source code zip");
        try { sourceArchive = { ...(await ctx.storage.put(part.file, policy.maxUploadBytes)), fileName: safeName(part.filename) }; } catch (err) {
          if (err instanceof FileTooLargeError) throw new HttpError(413, `Source code can be at most ${Math.round(policy.maxUploadBytes / 1024 ** 2)} MB`);
          throw err;
        }
        continue;
      }
      // So is the SBOM: it describes the release, and every file in it.
      if (part.fieldname === "sbom") {
        if (sbom) throw new HttpError(422, "Send one SBOM");
        sbom = await readSbom(part.file);
        continue;
      }
      if (!fields.version) throw new HttpError(422, "Send the version field before the files");
      const fileName = safeName(part.filename);
      if (files.some((f) => f.fileName === fileName)) throw new HttpError(422, `Two files are named ${fileName}`);
      try {
        const stored = await ctx.storage.put(part.file, policy.maxUploadBytes);
        files.push({ ...stored, fileName, contentType: part.mimetype || "application/octet-stream", os: fields[`os:${part.filename}`], arch: fields[`arch:${part.filename}`] });
      } catch (err) {
        if (err instanceof FileTooLargeError) throw new HttpError(413, `Files can be at most ${Math.round(policy.maxUploadBytes / 1024 ** 2)} MB`);
        throw err;
      }
    }

    const version = (fields.version ?? "").trim();
    if (!VERSION.test(version)) throw new HttpError(422, "Version must be like 1.2.3 (letters, numbers, dots, dashes)");
    if (!files.length) throw new HttpError(422, "Attach at least one file");
    const channel = /^[a-z][a-z0-9-]{0,20}$/.test(fields.channel ?? "") ? fields.channel! : "stable";
    const forcedOs = (OS_VALUES as readonly string[]).includes(fields.os ?? "") ? fields.os : undefined;
    const forcedArch = (ARCH_VALUES as readonly string[]).includes(fields.arch ?? "") ? fields.arch : undefined;
    const via = u.via === "token" ? (["ci", "cli", "mcp"].includes(fields.source ?? "") ? fields.source! : "ci") : "web";

    const hasPublished = !!(await ctx.db.one("SELECT 1 FROM releases WHERE app_id = $1 AND state = 'published'", [a.id]));
    const flow = await flowForRelease(ctx.db, store, a.type, u, hasPublished);
    const details = flow ? checkDetails(flow, Object.fromEntries(Object.entries(fields).filter(([k]) => k.startsWith("detail:")).map(([k, v]) => [k.slice(7), v]))) : null;

    // Source code: required when the store asks for it, scanned before review when scanning is on.
    const sourceSettings = sourceSettingsOf(store.settings);
    const sourceReq = sourceRequestOf(fields, sourceArchive);
    if (!sourceReq && sourceSettings.requireSource) throw new HttpError(422, "This store needs the source code with every release: pick it from GitLab or SVN, or attach a zip", { source: true });
    const scanner = sourceReq ? await scanningOn(ctx) : undefined;
    if (await ctx.db.one("SELECT 1 FROM releases WHERE app_id = $1 AND version = $2", [a.id, version])) {
      throw new HttpError(409, `Version ${version} already exists. Published versions can't be replaced; use a new version number.`);
    }
    const source = sourceReq ? await fetchSource(ctx, u, sourceReq) : undefined;
    const state = scanner ? "scanning" : flow ? "in_review" : "published";

    const release = await ctx.db.tx(async (db) => {
      if (await db.one("SELECT 1 FROM releases WHERE app_id = $1 AND version = $2", [a.id, version])) {
        throw new HttpError(409, `Version ${version} already exists. Published versions can't be replaced; use a new version number.`);
      }
      const r = await db.one<{ id: string }>(
        `INSERT INTO releases (store_id, app_id, version, channel, state, notes, source, created_by, published_at, approval_flow, approval_stage, details)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, CASE WHEN $5 = 'published' THEN now() END, $9, $10, $11) RETURNING id`,
        [a.store_id, a.id, version, channel, state, fields.notes?.trim() || null, via, u.id,
          flow ? JSON.stringify(flow) : null, flow ? 0 : null, details ? JSON.stringify(details) : null],
      );
      const artifactIds: string[] = [];
      for (const f of files) {
        const pick = <T extends string>(explicit: string | undefined, values: readonly T[], fallback: T) =>
          explicit && (values as readonly string[]).includes(explicit) ? (explicit as T) : fallback;
        const row = await db.one<{ id: string }>(
          `INSERT INTO artifacts (store_id, release_id, file_name, size, sha256, os, arch, storage_key, content_type, scan_state)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'not-scanned') RETURNING id`,
          [a.store_id, r!.id, f.fileName, f.size, f.sha256,
            pick(f.os, OS_VALUES, (forcedOs as Os) ?? detectOs(f.fileName)),
            pick(f.arch, ARCH_VALUES, (forcedArch as Arch) ?? detectArch(f.fileName)),
            f.key, f.contentType],
        );
        artifactIds.push(row!.id);
      }
      await queueStaticChecks(db, a.store_id, artifactIds);
      if (sbom) await saveSbom(db, { storeId: a.store_id, releaseId: r!.id, slug: a.slug, version, userId: u.id }, sbom.file, sbom.parsed, "publisher", null);
      if (source) {
        const snapshot = await saveSnapshot(db, a.store_id, r!.id, u.id, source);
        if (scanner) await queueScan(db, a.store_id, r!.id, snapshot, scanner.provider);
      }
      await db.query(
        "INSERT INTO audit_events (store_id, actor_id, source, action, target, details, hash) VALUES ($1, $2, $3, 'release.create', $4, $5, md5($4 || now()::text))",
        [a.store_id, u.id, via, `${a.slug}@${version}`, { state, files: files.length, flow: flow?.name, source: source ? { kind: source.kind, revision: source.revision } : undefined }],
      );
      return r!;
    });
    runNetworkChecks(ctx);
    if (!sbom) queueSbom(ctx, release.id);
    if (scanner) runScans(ctx);
    if (flow && !scanner) {
      const name = (await ctx.db.one<{ title: string }>("SELECT title FROM listings WHERE app_id = $1 AND locale = 'en'", [a.id]))?.title ?? a.slug;
      notifyStage(ctx, a.store_id, { id: release.id, version, app_name: name, slug: a.slug, flow, stage: 0, created_by: u.id });
    }
    return reply.code(201).send({
      id: release.id, version, state, url: `/apps/${a.slug}`,
      sbom: sbom ? { origin: "publisher", format: sbom.parsed.format, components: sbom.parsed.components.length } : { origin: "kofra" },
      ...(source ? { source: { kind: source.kind, repo: source.repo, ref: source.ref, revision: source.revision } } : {}),
      ...(flow ? { approval: { flow: flow.name, stages: flow.stages.map((s) => s.name) } } : {}),
    });
  });

  app.get<{ Querystring: { state?: string } }>("/api/v1/releases", async (req) => {
    const u = requirePermission(req, "releases.review");
    const state = req.query.state ?? "in_review";
    return {
      items: await ctx.db.query(
        `SELECT r.id, r.version, r.channel, r.state, r.notes, r.source, r.created_at AS "createdAt",
                a.slug, a.type, l.title AS name, coalesce(u.name, u.email) AS "createdBy",
                (SELECT json_agg(json_build_object('id', f.id, 'fileName', f.file_name, 'os', f.os, 'arch', f.arch, 'size', f.size, 'sha256', f.sha256))
                   FROM artifacts f WHERE f.release_id = r.id) AS files,
                NOT EXISTS (SELECT 1 FROM releases p WHERE p.app_id = a.id AND p.state = 'published') AS "firstRelease"
           FROM releases r JOIN apps a ON a.id = r.app_id JOIN listings l ON l.app_id = a.id AND l.locale = 'en'
           LEFT JOIN users u ON u.id = r.created_by
          WHERE r.store_id = $1 AND r.state = $2 ORDER BY r.created_at`,
        [u.storeId, state],
      ),
    };
  });

  /* ---------- software bill of materials ---------- */

  const readSbom = async (stream: NodeJS.ReadableStream): Promise<{ file: StoredFile; parsed: ParsedSbom }> => {
    const buf = await readSbomPart(stream);
    const parsed = parseSbom(buf);
    return { file: await ctx.storage.put(Readable.from([buf]), MAX_SBOM_BYTES), parsed };
  };

  /** A release whose SBOM this person may read: anyone who can use the app for published versions; its publisher,
   * admins and the people approving it for the rest. Everything else looks like it doesn't exist. */
  const sbomRelease = async (req: FastifyRequest<{ Params: { slug: string; version: string } }>) => {
    const user = await viewer(ctx, req);
    const a = await loadApp(ctx, req.params.slug);
    const r = await ctx.db.one<{ id: string; state: string; flow: FlowSnapshot | null }>(
      "SELECT id, state, approval_flow AS flow FROM releases WHERE app_id = $1 AND version = $2", [a.id, req.params.version]);
    const missing = new HttpError(404, "Release not found");
    if (!r) throw missing;
    const approver = r.state === "in_review" && !!user && (can(user, "releases.review") || (await Promise.all(
      (r.flow ?? STORE_REVIEW).stages.map((st) => stageAccess(ctx.db, user, st, { adminsOverride: false })))).some((x) => x.ok));
    const privileged = canManage(user, a) || approver || (!!user && can(user, "releases.review"));
    if (!privileged && !(["published", "deprecated"].includes(r.state) && (await hasAccess(ctx, user, a)))) throw missing;
    return { a, r };
  };

  app.get<{ Params: { slug: string; version: string } }>("/api/v1/apps/:slug/releases/:version/sbom", async (req, reply) => {
    const { r } = await sbomRelease(req);
    const b = await latestSbom(ctx.db, r.id);
    if (!b) throw new HttpError(404, "This release has no SBOM yet");
    const { stream, size } = await ctx.storage.open(b.storageKey);
    return reply
      .type(b.format === "cyclonedx" ? "application/vnd.cyclonedx+json" : "application/spdx+json")
      .header("content-length", size)
      .header("content-disposition", `attachment; filename="${b.fileName}"`)
      .header("x-content-type-options", "nosniff")
      .send(stream);
  });

  app.get<{ Params: { slug: string; version: string }; Querystring: { q?: string; page?: string } }>("/api/v1/apps/:slug/releases/:version/sbom/components", async (req) => {
    const { r } = await sbomRelease(req);
    const b = await latestSbom(ctx.db, r.id);
    if (!b) throw new HttpError(404, "This release has no SBOM yet");
    const page = Math.max(0, Math.min(10_000, Number.parseInt(req.query.page ?? "0", 10) || 0));
    const { list, storageKey: _key, ...view } = b;
    return { sbom: view, ...searchComponents(list, req.query.q?.slice(0, 200), page) };
  });

  // A publisher can send (or replace) the SBOM later, for any version, without changing the release itself.
  app.post<{ Params: { slug: string; version: string } }>("/api/v1/apps/:slug/releases/:version/sbom", async (req, reply) => {
    const a = await loadApp(ctx, req.params.slug);
    const u = requireManage(req, a);
    const r = await ctx.db.one<{ id: string }>("SELECT id FROM releases WHERE app_id = $1 AND version = $2", [a.id, req.params.version]);
    if (!r) throw new HttpError(404, "Release not found");
    let sent: { file: StoredFile; parsed: ParsedSbom } | undefined;
    for await (const part of req.parts()) {
      if (part.type === "field") continue;
      if (part.fieldname !== "sbom" || sent) { part.file.resume(); throw new HttpError(422, "Send one file, in a field named sbom"); }
      sent = await readSbom(part.file);
    }
    if (!sent) throw new HttpError(422, "Attach the SBOM file, in a field named sbom");
    const { file, parsed } = sent;
    await ctx.db.tx((db) => saveSbom(db, { storeId: a.store_id, releaseId: r.id, slug: a.slug, version: req.params.version, userId: u.id }, file, parsed, "publisher", null));
    return reply.code(201).send({ format: parsed.format, specVersion: parsed.specVersion, components: parsed.components.length });
  });

  /* ---------- downloads ---------- */

  // The optional file name lets tools that read the name from the address (pip) see it.
  const downloadFile = (req: FastifyRequest<{ Params: { id: string } }>, reply: FastifyReply) => serveArtifact(ctx, req, reply, req.params.id);
  app.get<{ Params: { id: string } }>("/download/:id/:name", downloadFile);
  app.get<{ Params: { id: string } }>("/download/:id", downloadFile);

  /* ---------- ratings, reviews, likes ---------- */

  app.get<{ Params: { slug: string }; Querystring: { page?: string } }>("/api/v1/apps/:slug/reviews", async (req) => {
    await viewer(ctx, req);
    const a = await loadApp(ctx, req.params.slug, req);
    const page = Math.max(1, Number(req.query.page) || 1);
    const items = await ctx.db.query(
      `SELECT v.id, v.rating, v.body, v.version, v.updated_at AS "updatedAt", coalesce(u.name, split_part(u.email, '@', 1)) AS author,
              v.user_id = $4 AS mine
         FROM reviews v JOIN users u ON u.id = v.user_id
        WHERE v.app_id = $1 ORDER BY (v.body <> '') DESC, v.updated_at DESC LIMIT $2 OFFSET $3`,
      [a.id, 20, (page - 1) * 20, req.user?.id ?? null],
    );
    return { items, page };
  });

  app.put<{ Params: { slug: string } }>("/api/v1/apps/:slug/review", async (req) => {
    const u = requireUser(req);
    const a = await loadApp(ctx, req.params.slug, req);
    if (u.id === a.owner_id) throw new HttpError(403, "You can't review your own app");
    const body = ReviewBody.parse(req.body);
    const latest = await ctx.db.one<{ version: string }>(
      "SELECT version FROM releases WHERE app_id = $1 AND state = 'published' ORDER BY published_at DESC LIMIT 1",
      [a.id],
    );
    await ctx.db.query(
      `INSERT INTO reviews (store_id, app_id, user_id, rating, body, version) VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (app_id, user_id) DO UPDATE SET rating = EXCLUDED.rating, body = EXCLUDED.body, version = EXCLUDED.version, updated_at = now()`,
      [a.store_id, a.id, u.id, body.rating, body.body, latest?.version ?? null],
    );
    return { ok: true };
  });

  app.delete<{ Params: { slug: string } }>("/api/v1/apps/:slug/review", async (req) => {
    const u = requireUser(req);
    const a = await loadApp(ctx, req.params.slug, req);
    await ctx.db.query("DELETE FROM reviews WHERE app_id = $1 AND user_id = $2", [a.id, u.id]);
    return { ok: true };
  });

  app.delete<{ Params: { id: string } }>("/api/v1/reviews/:id", async (req) => {
    const u = requirePermission(req, "apps.manage");
    await ctx.db.query("DELETE FROM reviews WHERE id = $1 AND store_id = $2", [req.params.id, u.storeId]);
    return { ok: true };
  });

  app.put<{ Params: { slug: string } }>("/api/v1/apps/:slug/like", async (req) => {
    const u = requireUser(req);
    const a = await loadApp(ctx, req.params.slug, req);
    await ctx.db.query("INSERT INTO likes (app_id, user_id, store_id) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING", [a.id, u.id, a.store_id]);
    return { liked: true };
  });

  app.delete<{ Params: { slug: string } }>("/api/v1/apps/:slug/like", async (req) => {
    const u = requireUser(req);
    const a = await loadApp(ctx, req.params.slug, req);
    await ctx.db.query("DELETE FROM likes WHERE app_id = $1 AND user_id = $2", [a.id, u.id]);
    return { liked: false };
  });

  /* ---------- store-wide statistics (admins) ---------- */

  app.get("/api/v1/stats", async (req) => {
    const u = requirePermission(req, "insights.view");
    const s = u.storeId;
    const totals = await ctx.db.one(
      `SELECT (SELECT count(*)::int FROM apps WHERE store_id = $1 AND archived_at IS NULL) AS apps,
              (SELECT count(*)::int FROM users WHERE store_id = $1 AND status = 'active') AS users,
              (SELECT count(*)::int FROM releases WHERE store_id = $1 AND state = 'published') AS releases,
              (SELECT count(*)::int FROM releases WHERE store_id = $1 AND state = 'in_review') AS "pendingReview",
              (SELECT count(*)::int FROM downloads WHERE store_id = $1) AS downloads,
              (SELECT count(*)::int FROM downloads WHERE store_id = $1 AND at > now() - interval '30 days') AS "downloads30d"`,
      [s],
    );
    const daily = await ctx.db.query(
      `SELECT to_char(d::date, 'YYYY-MM-DD') AS day,
              (SELECT count(*)::int FROM downloads x WHERE x.store_id = $1 AND x.at >= d AND x.at < d + interval '1 day') AS n
         FROM generate_series(date_trunc('day', now()) - interval '29 days', date_trunc('day', now()), interval '1 day') d`,
      [s],
    );
    const topApps = await ctx.db.query(
      `SELECT a.slug, l.title AS name, a.type, count(d.id)::int AS downloads
         FROM apps a JOIN listings l ON l.app_id = a.id AND l.locale = 'en'
         LEFT JOIN downloads d ON d.app_id = a.id AND d.at > now() - interval '30 days'
        WHERE a.store_id = $1 AND a.archived_at IS NULL GROUP BY a.slug, l.title, a.type ORDER BY downloads DESC LIMIT 10`,
      [s],
    );
    const byOs = await ctx.db.query(
      `SELECT coalesce(os, 'unknown') AS os, count(*)::int AS downloads FROM downloads
        WHERE store_id = $1 AND at > now() - interval '30 days' GROUP BY 1 ORDER BY 2 DESC`,
      [s],
    );
    return { totals, daily, topApps, byOs };
  });
}
