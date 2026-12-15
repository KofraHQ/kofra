import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { type Ctx, type CurrentUser, HttpError, can, requirePermission, requirePublisherOr, requireUser } from "./http.js";

/*
 * Teams and private apps. An admin creates teams and puts people in them. An app set to "Only
 * chosen teams" is then visible to its owner, admins, and members of those teams, and to nobody
 * else: it doesn't appear in lists or search, and its page, files, icon and screenshots answer
 * "not found".
 */

/*
 * Three levels of access to an app:
 *   everyone  - anyone who can sign in
 *   request   - listed for everyone, but only usable by the owner, admins, chosen teams and people who were approved
 *   teams     - hidden from everyone but the owner, admins and chosen teams (and anyone let in one by one)
 */
const IN_TEAM = (a: string, n: string) => `EXISTS (SELECT 1 FROM app_teams t JOIN team_members m ON m.team_id = t.team_id WHERE t.app_id = ${a}.id AND m.user_id = ${n})`;
const LET_IN = (a: string, n: string) => `EXISTS (SELECT 1 FROM app_access x WHERE x.app_id = ${a}.id AND x.user_id = ${n})`;

/** SQL that is true when this person may use the app (download it, read reviews, see screenshots). Adds its own parameters. */
export function accessSql(user: CurrentUser | undefined, params: unknown[], alias = "a"): string {
  const open = `${alias}.visibility NOT IN ('teams', 'request')`;
  if (!user) return open;
  if (user.role === "admin" || can(user, "apps.manage")) return "true";
  params.push(user.id);
  const n = `$${params.length}`;
  return `(${open} OR ${alias}.owner_id = ${n} OR ${IN_TEAM(alias, n)} OR ${LET_IN(alias, n)})`;
}

/** SQL that keeps an app list to what this person may see: hidden apps drop out, requestable ones stay (locked). */
export function visibleSql(user: CurrentUser | undefined, params: unknown[], alias = "a"): string {
  if (user?.role === "admin" || can(user, "apps.manage")) return "";
  return ` AND (${alias}.visibility <> 'teams' OR ${accessSql(user, params, alias)})`;
}

type AppAccess = { id: string; visibility: string; owner_id: string | null };

/** Whether this person may use the app. */
export async function hasAccess(ctx: Ctx, user: CurrentUser | undefined, app: AppAccess): Promise<boolean> {
  if (!["teams", "request"].includes(app.visibility)) return true;
  if (!user) return false;
  if (user.role === "admin" || can(user, "apps.manage") || user.id === app.owner_id) return true;
  return !!(await ctx.db.one(
    `SELECT 1 WHERE EXISTS (SELECT 1 FROM app_teams t JOIN team_members m ON m.team_id = t.team_id WHERE t.app_id = $1 AND m.user_id = $2)
                 OR EXISTS (SELECT 1 FROM app_access WHERE app_id = $1 AND user_id = $2)`,
    [app.id, user.id],
  ));
}

/** Whether this person may know the app exists (its name, summary and icon). Hidden apps are not shown. */
export async function canSeeApp(ctx: Ctx, user: CurrentUser | undefined, app: AppAccess): Promise<boolean> {
  return app.visibility !== "teams" || (await hasAccess(ctx, user, app));
}

const TeamBody = z.object({ name: z.string().trim().min(1, "Give the team a name").max(60) });
const Members = z.object({ email: z.string().trim().toLowerCase().max(254) });

export function teamRoutes(app: FastifyInstance, ctx: Ctx) {
  const dupe = (err: unknown) => { if (String((err as Error).message).includes("teams_name")) throw new HttpError(409, "A team with that name already exists"); throw err; };

  /** Teams are listed for admins (everything) and publishers (their own, to choose from when making an app private). */
  app.get("/api/v1/teams", async (req) => {
    const u = requirePublisherOr(req, "teams.manage");
    const all = can(u, "teams.manage") || u.role === "admin";
    return {
      items: await ctx.db.query(
        `SELECT t.id, t.name, (SELECT count(*)::int FROM team_members m WHERE m.team_id = t.id) AS members,
                (SELECT count(*)::int FROM app_teams x JOIN apps a ON a.id = x.app_id AND a.archived_at IS NULL WHERE x.team_id = t.id) AS apps
           FROM teams t WHERE t.store_id = $1 AND ($3 OR EXISTS (SELECT 1 FROM team_members m WHERE m.team_id = t.id AND m.user_id = $2))
          ORDER BY lower(t.name)`,
        [u.storeId, u.id, all],
      ),
    };
  });

  app.get<{ Params: { id: string } }>("/api/v1/teams/:id", async (req) => {
    const u = requirePermission(req, "teams.manage");
    const t = await ctx.db.one<{ id: string; name: string }>("SELECT id, name FROM teams WHERE id = $1 AND store_id = $2", [req.params.id, u.storeId]);
    if (!t) throw new HttpError(404, "Team not found");
    const members = await ctx.db.query(
      `SELECT u.id, u.email, u.name FROM team_members m JOIN users u ON u.id = m.user_id WHERE m.team_id = $1 ORDER BY lower(coalesce(u.name, u.email))`, [t.id]);
    const apps = await ctx.db.query(
      `SELECT a.slug, l.title AS name FROM app_teams x JOIN apps a ON a.id = x.app_id AND a.archived_at IS NULL
         JOIN listings l ON l.app_id = a.id AND l.locale = 'en' WHERE x.team_id = $1 ORDER BY l.title`, [t.id]);
    return { ...t, members, apps };
  });

  app.post("/api/v1/teams", async (req, reply) => {
    const u = requirePermission(req, "teams.manage");
    const body = TeamBody.parse(req.body);
    const t = await ctx.db.one<{ id: string }>("INSERT INTO teams (store_id, name) VALUES ($1, $2) RETURNING id", [u.storeId, body.name]).catch(dupe);
    return reply.code(201).send({ id: t!.id, name: body.name });
  });

  app.patch<{ Params: { id: string } }>("/api/v1/teams/:id", async (req) => {
    const u = requirePermission(req, "teams.manage");
    const body = TeamBody.parse(req.body);
    const r = await ctx.db.query("UPDATE teams SET name = $3 WHERE id = $1 AND store_id = $2 RETURNING id", [req.params.id, u.storeId, body.name]).catch(dupe);
    if (!r?.length) throw new HttpError(404, "Team not found");
    return { ok: true };
  });

  app.delete<{ Params: { id: string } }>("/api/v1/teams/:id", async (req) => {
    const u = requirePermission(req, "teams.manage");
    await ctx.db.query("DELETE FROM teams WHERE id = $1 AND store_id = $2", [req.params.id, u.storeId]);
    return { ok: true };
  });

  app.post<{ Params: { id: string } }>("/api/v1/teams/:id/members", async (req, reply) => {
    const u = requirePermission(req, "teams.manage");
    const { email } = Members.parse(req.body);
    const t = await ctx.db.one("SELECT 1 FROM teams WHERE id = $1 AND store_id = $2", [req.params.id, u.storeId]);
    if (!t) throw new HttpError(404, "Team not found");
    const who = await ctx.db.one<{ id: string }>("SELECT id FROM users WHERE store_id = $1 AND lower(email) = $2", [u.storeId, email]);
    if (!who) throw new HttpError(422, `Nobody here has the email ${email}`, "People appear after they first sign in, or when an admin adds them.");
    await ctx.db.query("INSERT INTO team_members (team_id, user_id) VALUES ($1, $2) ON CONFLICT DO NOTHING", [req.params.id, who.id]);
    return reply.code(201).send({ ok: true });
  });

  app.delete<{ Params: { id: string; userId: string } }>("/api/v1/teams/:id/members/:userId", async (req) => {
    const u = requirePermission(req, "teams.manage");
    await ctx.db.query("DELETE FROM team_members WHERE team_id = (SELECT id FROM teams WHERE id = $1 AND store_id = $3) AND user_id = $2", [req.params.id, req.params.userId, u.storeId]);
    return { ok: true };
  });
}
