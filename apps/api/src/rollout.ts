/**
 * Staged rollouts and rollback.
 *
 * A published release can go to some people first: the teams it names and a share of everyone else. Who is in the
 * share comes from a stable hash of the person and the release, so the same people stay in as it widens from 5% to
 * 50% to everyone. People outside it keep being offered the previous version: on the app page, in app lists, in
 * Kofra Desktop and the editors' extension gallery, and in the APT, RPM and pip feeds. The app's owner always gets
 * the newest version, so they can try it.
 *
 * Rolling back to an earlier version takes every newer published version out of use (state 'rolled_back'), so the
 * earlier one is the newest again for everyone. A rolled-back version keeps its files, for the owner to look at,
 * and can be released again.
 */
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { type Ctx, type CurrentUser, HttpError, can, requirePublisherOr, requireScope } from "./http.js";

/** SQL that is true when the release `r` is offered to this person (or to nobody signed in, only when it's out to everyone). */
export function offeredSql(user: CurrentUser | undefined, params: unknown[], r = "r", owner = "a.owner_id"): string {
  const everyone = `${r}.rollout_percent >= 100`;
  if (!user) return everyone;
  params.push(user.id);
  const n = `$${params.length}`;
  return `(${everyone} OR ${owner} = ${n}
    OR EXISTS (SELECT 1 FROM team_members tm WHERE tm.user_id = ${n} AND tm.team_id = ANY(${r}.rollout_teams))
    OR ${bucketSql(n, r)} < ${r}.rollout_percent)`;
}

/** A number from 0 to 99 for this person and release. Kept in SQL alone, so every list agrees. */
const bucketSql = (user: string, r: string) => `((('x' || substr(md5(${user}::text || ':' || ${r}.id::text), 1, 8))::bit(32)::bigint) % 100)`;

/** The same rule in SQL for a published row, used where releases of several states are listed together. */
export function offeredOrOtherSql(user: CurrentUser | undefined, params: unknown[], r = "r", owner = "a.owner_id"): string {
  return `(${r}.state <> 'published' OR ${offeredSql(user, params, r, owner)})`;
}

const RolloutBody = z.object({
  percent: z.number().int().min(0).max(100),
  teams: z.array(z.string().max(200)).max(50).default([]),
});
const RollbackBody = z.object({
  version: z.string().min(1).max(64),
  reason: z.string().trim().max(2000).optional(),
});

type AppRow = { id: string; store_id: string; slug: string; owner_id: string | null };
type ReleaseRow = { id: string; app_id: string; version: string; state: string; rollout_percent: number; rollout_teams: string[]; published_at: string | null };

function requireManager(req: FastifyRequest, app: AppRow): CurrentUser {
  const u = requirePublisherOr(req, "apps.manage");
  requireScope(u, "publish");
  if (!(u.role === "admin" || can(u, "apps.manage") || u.id === app.owner_id)) throw new HttpError(403, "Only the app's owner or an admin can change it");
  return u;
}

/** Turns team ids or names into ids of this store's teams; an unknown one is an error rather than a silent miss. */
export async function resolveTeams(ctx: Ctx, storeId: string, given: string[]): Promise<string[]> {
  const wanted = [...new Set(given.map((t) => t.trim()).filter(Boolean))];
  if (!wanted.length) return [];
  const rows = await ctx.db.query<{ id: string; name: string }>("SELECT id, name FROM teams WHERE store_id = $1", [storeId]);
  return wanted.map((w) => {
    const t = rows.find((r) => r.id === w) ?? rows.find((r) => r.name.toLowerCase() === w.toLowerCase());
    if (!t) throw new HttpError(422, `No team is called ${w}`);
    return t.id;
  });
}

/** Reads the rollout fields of a release upload: `rolloutPercent` (1-100) and `rolloutTeams` (names or ids, comma separated). */
export async function rolloutOfUpload(ctx: Ctx, storeId: string, fields: Record<string, string>): Promise<{ percent: number; teams: string[] }> {
  const raw = fields.rolloutPercent?.trim().replace(/%$/, "");
  const teams = await resolveTeams(ctx, storeId, (fields.rolloutTeams ?? "").split(/[,\n]/));
  if (!raw) return { percent: teams.length ? 0 : 100, teams };
  const percent = Number(raw);
  if (!Number.isInteger(percent) || percent < 0 || percent > 100) throw new HttpError(422, "Rollout must be a whole number from 0 to 100");
  if (percent === 0 && !teams.length) throw new HttpError(422, "A rollout of 0% needs at least one team");
  return { percent, teams };
}

async function audit(ctx: Ctx, storeId: string, actor: string, action: string, target: string, details: unknown) {
  await ctx.db.query(
    "INSERT INTO audit_events (store_id, actor_id, source, action, target, details, hash) VALUES ($1, $2, 'web', $3, $4, $5, md5($4 || now()::text))",
    [storeId, actor, action, target, details],
  );
}

export function rolloutRoutes(app: FastifyInstance, ctx: Ctx) {
  const loadApp = async (storeId: string, slug: string) => {
    const a = await ctx.db.one<AppRow>("SELECT id, store_id, slug, owner_id FROM apps WHERE store_id = $1 AND slug = $2 AND archived_at IS NULL", [storeId, slug]);
    if (!a) throw new HttpError(404, "App not found");
    return a;
  };
  const loadRelease = async (storeId: string, id: string) => {
    if (!/^[0-9a-f-]{36}$/i.test(id)) throw new HttpError(404, "Release not found");
    const r = await ctx.db.one<ReleaseRow & { slug: string; owner_id: string | null; store_id: string }>(
      `SELECT r.id, r.app_id, r.version, r.state, r.rollout_percent, r.rollout_teams, r.published_at, a.slug, a.owner_id, a.store_id
         FROM releases r JOIN apps a ON a.id = r.app_id WHERE r.id = $1 AND r.store_id = $2`, [id, storeId]);
    if (!r) throw new HttpError(404, "Release not found");
    return r;
  };
  const storeId = async () => (await ctx.store())?.id ?? "";

  /** The store's teams, for picking who gets a release first. */
  app.get<{ Params: { slug: string } }>("/api/v1/apps/:slug/rollout-teams", async (req) => {
    const a = await loadApp(await storeId(), req.params.slug);
    requireManager(req, a);
    return { items: await ctx.db.query("SELECT id, name FROM teams WHERE store_id = $1 ORDER BY lower(name)", [a.store_id]) };
  });

  /** Widen, narrow or finish a staged rollout. */
  app.put<{ Params: { id: string } }>("/api/v1/releases/:id/rollout", async (req) => {
    const r = await loadRelease(await storeId(), req.params.id);
    const u = requireManager(req, { id: r.app_id, store_id: r.store_id, slug: r.slug, owner_id: r.owner_id });
    if (!["published", "scanning", "scan_failed", "in_review"].includes(r.state)) throw new HttpError(409, "Only a release that's live or on its way can be rolled out");
    const body = RolloutBody.parse(req.body);
    const teams = await resolveTeams(ctx, r.store_id, body.teams);
    if (body.percent === 0 && !teams.length) throw new HttpError(422, "A rollout of 0% needs at least one team");
    await ctx.db.query("UPDATE releases SET rollout_percent = $2, rollout_teams = $3 WHERE id = $1", [r.id, body.percent, teams]);
    await audit(ctx, r.store_id, u.id, "release.rollout", `${r.slug}@${r.version}`, {
      from: { percent: r.rollout_percent, teams: r.rollout_teams.length }, to: { percent: body.percent, teams: teams.length },
    });
    return { percent: body.percent, teams };
  });

  /** Make an earlier version the newest again: every newer live version is taken out of use. */
  app.post<{ Params: { slug: string } }>("/api/v1/apps/:slug/rollback", async (req) => {
    const a = await loadApp(await storeId(), req.params.slug);
    const u = requireManager(req, a);
    const body = RollbackBody.parse(req.body);
    const result = await ctx.db.tx(async (db) => {
      const target = await db.one<ReleaseRow>(
        "SELECT id, app_id, version, state, rollout_percent, rollout_teams, published_at FROM releases WHERE app_id = $1 AND version = $2 FOR UPDATE",
        [a.id, body.version]);
      if (!target) throw new HttpError(404, `There is no version ${body.version}`);
      if (!["published", "deprecated"].includes(target.state) || !target.published_at) throw new HttpError(409, `Version ${body.version} was never released, so it can't be rolled back to`);
      const newer = await db.query<{ id: string; version: string }>(
        `UPDATE releases SET state = 'rolled_back', rolled_back_at = now(), rollback_note = $3
          WHERE app_id = $1 AND state = 'published' AND published_at > $2 RETURNING id, version`,
        [a.id, target.published_at, body.reason || null]);
      if (!newer.length && target.state === "published" && target.rollout_percent >= 100) {
        throw new HttpError(409, `Version ${body.version} is already the newest`);
      }
      // The version rolled back to is for everyone again, whatever its own rollout was.
      await db.query("UPDATE releases SET state = 'published', rollout_percent = 100, rollout_teams = '{}' WHERE id = $1", [target.id]);
      return newer.map((n) => n.version);
    });
    await audit(ctx, a.store_id, u.id, "release.rollback", `${a.slug}@${body.version}`, { rolledBack: result, reason: body.reason || undefined });
    return { version: body.version, rolledBack: result };
  });

  /** Release a rolled-back version again, with the rollout it had. */
  app.post<{ Params: { id: string } }>("/api/v1/releases/:id/restore", async (req) => {
    const r = await loadRelease(await storeId(), req.params.id);
    const u = requireManager(req, { id: r.app_id, store_id: r.store_id, slug: r.slug, owner_id: r.owner_id });
    if (r.state !== "rolled_back") throw new HttpError(409, "Only a rolled-back version can be released again");
    await ctx.db.query("UPDATE releases SET state = 'published', rolled_back_at = NULL, rollback_note = NULL WHERE id = $1", [r.id]);
    await audit(ctx, r.store_id, u.id, "release.restore", `${r.slug}@${r.version}`, { percent: r.rollout_percent, teams: r.rollout_teams.length });
    return { state: "published", percent: r.rollout_percent };
  });
}
