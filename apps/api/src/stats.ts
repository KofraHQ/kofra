import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { type Ctx, HttpError, can, requirePermission, requireUser } from "./http.js";

/**
 * Install statistics: per app for its owner, and store-wide for people who can see every app's insights.
 * Ranges are 24 hours (per hour), 7, 30 and 90 days (per day) and a year (per week, so the chart stays
 * readable). They match the telemetry ranges, so the Insights page has one time switch for both.
 */

export const RANGES = {
  "24h": { days: 1, step: "hour", label: "last 24 hours" },
  "7d": { days: 7, step: "day", label: "last 7 days" },
  "30d": { days: 30, step: "day", label: "last 30 days" },
  "90d": { days: 90, step: "day", label: "last 90 days" },
  "1y": { days: 365, step: "week", label: "last 12 months" },
} as const;
export type Range = keyof typeof RANGES;

const RangeQuery = z.object({ range: z.enum(["24h", "7d", "30d", "90d", "1y"]).default("30d") });

/** The first moment counted, and the buckets of the series, for a range. */
function window(range: Range) {
  const r = RANGES[range];
  // Days start at midnight (server time) so today is a whole bucket; weeks start on Monday.
  const first = r.step === "hour" ? `date_trunc('hour', now()) - interval '23 hours'`
    : r.step === "day" ? `date_trunc('day', now()) - interval '${r.days - 1} days'` : `date_trunc('week', now() - interval '${r.days - 1} days')`;
  return { first, step: `1 ${r.step}`, trunc: r.step };
}

/** Installs per bucket, with a zero for every empty one. `filter` limits downloads (x) with $1 and $2... */
async function series(ctx: Ctx, range: Range, filter: string, params: unknown[]) {
  const w = window(range);
  return ctx.db.query<{ day: string; n: number }>(
    `SELECT to_char(b.d, '${w.trunc === "hour" ? 'YYYY-MM-DD"T"HH24:00' : "YYYY-MM-DD"}') AS day, coalesce(c.n, 0)::int AS n
       FROM generate_series(${w.first}, date_trunc('${w.trunc}', now()), interval '${w.step}') b(d)
       LEFT JOIN (SELECT date_trunc('${w.trunc}', x.at) AS d, count(*) AS n FROM downloads x
                   WHERE ${filter} AND x.at >= ${w.first} GROUP BY 1) c ON c.d = b.d
      ORDER BY b.d`,
    params,
  );
}

const csvCell = (v: unknown) => {
  let s = v === null || v === undefined ? "" : String(v);
  // A cell that a spreadsheet would read as a formula (an app name like "=1+1") is kept as text.
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
};
const csv = (header: string[], rows: unknown[][]) => [header, ...rows].map((r) => r.map(csvCell).join(",")).join("\r\n") + "\r\n";

async function ownedApp(ctx: Ctx, req: FastifyRequest, slug: string) {
  const u = requireUser(req, "member");
  const store = await ctx.store();
  const a = await ctx.db.one<{ id: string; slug: string; owner_id: string | null }>(
    "SELECT id, slug, owner_id FROM apps WHERE store_id = $1 AND slug = $2 AND archived_at IS NULL",
    [store?.id, slug],
  );
  if (!a) throw new HttpError(404, "App not found");
  if (u.id !== a.owner_id && !can(u, "insights.view") && !can(u, "apps.manage")) throw new HttpError(403, "Only the app's owner or an admin can see its install statistics");
  return a;
}

export function statsRoutes(app: FastifyInstance, ctx: Ctx) {
  /* ---------- one app ---------- */

  async function appStats(appId: string, range: Range) {
    const w = window(range);
    const totals = await ctx.db.one<{ installs: number; people: number; allTime: number }>(
      `SELECT count(*) FILTER (WHERE at >= ${w.first})::int AS installs,
              count(DISTINCT user_id) FILTER (WHERE at >= ${w.first})::int AS people,
              count(*)::int AS "allTime"
         FROM downloads WHERE app_id = $1`,
      [appId],
    );
    const versions = await ctx.db.query<{ version: string; state: string; publishedAt: string | null; installs: number; people: number }>(
      `SELECT r.version, r.state, r.published_at AS "publishedAt", count(d.id)::int AS installs, count(DISTINCT d.user_id)::int AS people
         FROM downloads d JOIN artifacts f ON f.id = d.artifact_id JOIN releases r ON r.id = f.release_id
        WHERE d.app_id = $1 AND d.at >= ${w.first}
        GROUP BY r.id, r.version, r.state, r.published_at
        ORDER BY r.published_at DESC NULLS LAST, r.version DESC`,
      [appId],
    );
    const platforms = await ctx.db.query<{ os: string; installs: number }>(
      `SELECT coalesce(os, 'unknown') AS os, count(*)::int AS installs FROM downloads
        WHERE app_id = $1 AND at >= ${w.first} GROUP BY 1 ORDER BY 2 DESC`,
      [appId],
    );
    return { range, step: RANGES[range].step, totals, series: await series(ctx, range, "x.app_id = $1", [appId]), versions, platforms };
  }

  app.get<{ Params: { slug: string } }>("/api/v1/apps/:slug/installs", async (req) => {
    const a = await ownedApp(ctx, req, req.params.slug);
    return appStats(a.id, RangeQuery.parse(req.query).range);
  });

  app.get<{ Params: { slug: string } }>("/api/v1/apps/:slug/installs.csv", async (req, reply) => {
    const a = await ownedApp(ctx, req, req.params.slug);
    const { range } = RangeQuery.parse(req.query);
    const w = window(range);
    // One row per day, version and platform, so a spreadsheet can pivot it any way.
    const rows = await ctx.db.query<{ day: string; version: string; os: string; installs: number; people: number }>(
      `SELECT to_char(date_trunc('day', d.at), 'YYYY-MM-DD') AS day, r.version, coalesce(d.os, 'unknown') AS os,
              count(*)::int AS installs, count(DISTINCT d.user_id)::int AS people
         FROM downloads d JOIN artifacts f ON f.id = d.artifact_id JOIN releases r ON r.id = f.release_id
        WHERE d.app_id = $1 AND d.at >= ${w.first}
        GROUP BY 1, 2, 3 ORDER BY 1, 2, 3`,
      [a.id],
    );
    return reply
      .header("content-type", "text/csv; charset=utf-8")
      .header("content-disposition", `attachment; filename="${a.slug}-installs-${range}.csv"`)
      .send(csv(["date", "version", "platform", "installs", "people"], rows.map((r) => [r.day, r.version, r.os, r.installs, r.people])));
  });

  /* ---------- the whole store ---------- */

  app.get("/api/v1/stats", async (req) => {
    const u = requirePermission(req, "insights.view");
    const s = u.storeId;
    const { range } = RangeQuery.parse(req.query);
    const w = window(range);
    const totals = await ctx.db.one(
      `SELECT (SELECT count(*)::int FROM apps WHERE store_id = $1 AND archived_at IS NULL) AS apps,
              (SELECT count(*)::int FROM users WHERE store_id = $1 AND status = 'active') AS users,
              (SELECT count(*)::int FROM releases WHERE store_id = $1 AND state = 'published') AS releases,
              (SELECT count(*)::int FROM releases WHERE store_id = $1 AND state = 'in_review') AS "pendingReview",
              (SELECT count(*)::int FROM downloads WHERE store_id = $1) AS downloads,
              (SELECT count(*)::int FROM downloads WHERE store_id = $1 AND at > now() - interval '30 days') AS "downloads30d",
              (SELECT count(*)::int FROM downloads WHERE store_id = $1 AND at >= ${w.first}) AS "downloadsInRange"`,
      [s],
    );
    const topApps = await ctx.db.query(
      `SELECT a.slug, l.title AS name, a.type, count(d.id)::int AS downloads
         FROM apps a JOIN listings l ON l.app_id = a.id AND l.locale = 'en'
         LEFT JOIN downloads d ON d.app_id = a.id AND d.at >= ${w.first}
        WHERE a.store_id = $1 AND a.archived_at IS NULL GROUP BY a.slug, l.title, a.type ORDER BY downloads DESC LIMIT 10`,
      [s],
    );
    const byOs = await ctx.db.query(
      `SELECT coalesce(os, 'unknown') AS os, count(*)::int AS downloads FROM downloads
        WHERE store_id = $1 AND at >= ${w.first} GROUP BY 1 ORDER BY 2 DESC`,
      [s],
    );
    // `daily` keeps its name for older callers; with the 1-year range each point is a week.
    return { range, step: RANGES[range].step, totals, daily: await series(ctx, range, "x.store_id = $1", [s]), topApps, byOs };
  });

  app.get("/api/v1/stats.csv", async (req, reply) => {
    const u = requirePermission(req, "insights.view");
    const { range } = RangeQuery.parse(req.query);
    const w = window(range);
    const rows = await ctx.db.query<{ day: string; slug: string; name: string; version: string; os: string; installs: number; people: number }>(
      `SELECT to_char(date_trunc('day', d.at), 'YYYY-MM-DD') AS day, a.slug, l.title AS name, r.version, coalesce(d.os, 'unknown') AS os,
              count(*)::int AS installs, count(DISTINCT d.user_id)::int AS people
         FROM downloads d JOIN apps a ON a.id = d.app_id
         LEFT JOIN listings l ON l.app_id = a.id AND l.locale = 'en'
         JOIN artifacts f ON f.id = d.artifact_id JOIN releases r ON r.id = f.release_id
        WHERE d.store_id = $1 AND d.at >= ${w.first}
        GROUP BY 1, 2, 3, 4, 5 ORDER BY 1, 2, 4, 5`,
      [u.storeId],
    );
    return reply
      .header("content-type", "text/csv; charset=utf-8")
      .header("content-disposition", `attachment; filename="installs-${range}.csv"`)
      .send(csv(["date", "app", "name", "version", "platform", "installs", "people"], rows.map((r) => [r.day, r.slug, r.name, r.version, r.os, r.installs, r.people])));
  });
}
