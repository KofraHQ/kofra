import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { type Ctx, type CurrentUser, HttpError, requireUser } from "./http.js";

/*
 * Teams and private apps. An admin creates teams and puts people in them. An app set to "Only
 * chosen teams" is then visible to its owner, admins, and members of those teams, and to nobody
 * else: it doesn't appear in lists or search, and its page, files, icon and screenshots answer
 * "not found".
 */

/** SQL that keeps an app list to what this person may see. Adds its own parameters. */
export function visibleSql(user: CurrentUser | undefined, params: unknown[], alias = "a"): string {
  if (!user) return ` AND ${alias}.visibility <> 'teams'`;
  if (user.role === "admin") return "";
  params.push(user.id);
  const n = `$${params.length}`;
  return ` AND (${alias}.visibility <> 'teams' OR ${alias}.owner_id = ${n}
             OR EXISTS (SELECT 1 FROM app_teams t JOIN team_members m ON m.team_id = t.team_id WHERE t.app_id = ${alias}.id AND m.user_id = ${n}))`;
}

/** Whether this person may see one app. */
export async function canSeeApp(ctx: Ctx, user: CurrentUser | undefined, app: { id: string; visibility: string; owner_id: string | null }): Promise<boolean> {
  if (app.visibility !== "teams") return true;
  if (!user) return false;
  if (user.role === "admin" || user.id === app.owner_id) return true;
  return !!(await ctx.db.one("SELECT 1 FROM app_teams t JOIN team_members m ON m.team_id = t.team_id WHERE t.app_id = $1 AND m.user_id = $2", [app.id, user.id]));
}

const TeamBody = z.object({ name: z.string().trim().min(1, "Give the team a name").max(60) });
const Members = z.object({ email: z.string().trim().toLowerCase().max(254) });

export function teamRoutes(app: FastifyInstance, ctx: Ctx) {
  const dupe = (err: unknown) => { if (String((err as Error).message).includes("teams_name")) throw new HttpError(409, "A team with that name already exists"); throw err; };

  /** Teams are listed for admins (everything) and publishers (their own, to choose from when making an app private). */
  app.get("/api/v1/teams", async (req) => {
    const u = requireUser(req, "publisher");
    const all = u.role === "admin";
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
    const u = requireUser(req, "admin");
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
    const u = requireUser(req, "admin");
    const body = TeamBody.parse(req.body);
    const t = await ctx.db.one<{ id: string }>("INSERT INTO teams (store_id, name) VALUES ($1, $2) RETURNING id", [u.storeId, body.name]).catch(dupe);
    return reply.code(201).send({ id: t!.id, name: body.name });
  });

  app.patch<{ Params: { id: string } }>("/api/v1/teams/:id", async (req) => {
    const u = requireUser(req, "admin");
    const body = TeamBody.parse(req.body);
    const r = await ctx.db.query("UPDATE teams SET name = $3 WHERE id = $1 AND store_id = $2 RETURNING id", [req.params.id, u.storeId, body.name]).catch(dupe);
    if (!r?.length) throw new HttpError(404, "Team not found");
    return { ok: true };
  });

  app.delete<{ Params: { id: string } }>("/api/v1/teams/:id", async (req) => {
    const u = requireUser(req, "admin");
    await ctx.db.query("DELETE FROM teams WHERE id = $1 AND store_id = $2", [req.params.id, u.storeId]);
    return { ok: true };
  });

  app.post<{ Params: { id: string } }>("/api/v1/teams/:id/members", async (req, reply) => {
    const u = requireUser(req, "admin");
    const { email } = Members.parse(req.body);
    const t = await ctx.db.one("SELECT 1 FROM teams WHERE id = $1 AND store_id = $2", [req.params.id, u.storeId]);
    if (!t) throw new HttpError(404, "Team not found");
    const who = await ctx.db.one<{ id: string }>("SELECT id FROM users WHERE store_id = $1 AND lower(email) = $2", [u.storeId, email]);
    if (!who) throw new HttpError(422, `Nobody here has the email ${email}`, "People appear after they first sign in, or when an admin adds them.");
    await ctx.db.query("INSERT INTO team_members (team_id, user_id) VALUES ($1, $2) ON CONFLICT DO NOTHING", [req.params.id, who.id]);
    return reply.code(201).send({ ok: true });
  });

  app.delete<{ Params: { id: string; userId: string } }>("/api/v1/teams/:id/members/:userId", async (req) => {
    const u = requireUser(req, "admin");
    await ctx.db.query("DELETE FROM team_members WHERE team_id = (SELECT id FROM teams WHERE id = $1 AND store_id = $3) AND user_id = $2", [req.params.id, req.params.userId, u.storeId]);
    return { ok: true };
  });
}
