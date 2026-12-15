import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { type Ctx, type CurrentUser, HttpError, can, requirePublisherOr, requireUser } from "./http.js";
import { Mailer, inBackground } from "./mail.js";
import { hasAccess } from "./teams.js";

/*
 * Asking to use a private app. An app set to "Visible to everyone, access on request" shows up in the
 * store as a locked listing. Someone outside its teams can ask for access with a short note. The app's
 * owner or an admin approves (the person can then see and install it) or sends it back with a reason.
 * Both sides are told by email when email is set up.
 */

const Ask = z.object({ note: z.string().trim().max(500).default("") });
const Decision = z.object({ note: z.string().trim().max(1000).optional() });
const realEmail = (e: string) => !e.endsWith("@ldap.local");

const REQUEST = `
  SELECT r.id, r.note, r.status, r.decision_note AS "decisionNote", r.created_at AS "createdAt", r.decided_at AS "decidedAt",
         json_build_object('id', u.id, 'name', u.name, 'email', u.email) AS "user",
         json_build_object('slug', a.slug, 'name', l.title, 'type', a.type, 'ownerId', a.owner_id) AS "app",
         (SELECT coalesce(d.name, d.email) FROM users d WHERE d.id = r.decided_by) AS "decidedBy"
    FROM access_requests r
    JOIN users u ON u.id = r.user_id
    JOIN apps a ON a.id = r.app_id
    JOIN listings l ON l.app_id = a.id AND l.locale = 'en'`;

export function accessRequestRoutes(app: FastifyInstance, ctx: Ctx) {
  async function appOf(storeId: string, slug: string) {
    const a = await ctx.db.one<{ id: string; slug: string; visibility: string; owner_id: string | null; name: string }>(
      `SELECT a.id, a.slug, a.visibility, a.owner_id, l.title AS name FROM apps a JOIN listings l ON l.app_id = a.id AND l.locale = 'en'
        WHERE a.store_id = $1 AND a.slug = $2 AND a.archived_at IS NULL`, [storeId, slug]);
    if (!a) throw new HttpError(404, "App not found");
    return a;
  }

  /** Owners decide on their own apps; admins on any. */
  function mayDecide(u: CurrentUser, ownerId: string | null) {
    return can(u, "access.review") || (ownerId !== null && ownerId === u.id);
  }

  app.post<{ Params: { slug: string } }>("/api/v1/apps/:slug/access-requests", async (req, reply) => {
    const u = requireUser(req);
    const a = await appOf(u.storeId, req.params.slug);
    if (a.visibility !== "request") throw new HttpError(404, "App not found");
    if (await hasAccess(ctx, u, a)) throw new HttpError(409, "You can already use this app");
    const { note } = Ask.parse(req.body ?? {});
    let id: string;
    try {
      id = (await ctx.db.one<{ id: string }>("INSERT INTO access_requests (store_id, app_id, user_id, note) VALUES ($1, $2, $3, $4) RETURNING id", [u.storeId, a.id, u.id, note]))!.id;
    } catch (err) {
      if (String((err as Error).message).includes("access_requests_one_pending")) throw new HttpError(409, "You've already asked for access. It's waiting for a decision.");
      throw err;
    }
    const mailer = await Mailer.of(ctx);
    if (mailer) {
      inBackground((async () => {
        const deciders = await ctx.db.query<{ email: string }>(
          "SELECT email FROM users WHERE store_id = $1 AND status = 'active' AND (role = 'admin' OR id = $2) AND id <> $3", [u.storeId, a.owner_id, u.id]);
        const who = u.name ? `${u.name} (${u.email})` : u.email;
        const mail = mailer.compose({ heading: `Access requested for ${a.name}`, paragraphs: [`${who} would like to use ${a.name}.`, ...(note ? [`Their note:\n${note}`] : [])], button: { label: "Review the request", path: "/admin/access-requests" } });
        await mailer.sendAll(deciders.filter((d) => realEmail(d.email)).map((d) => ({ to: d.email, subject: `${u.name || u.email} asked for access to ${a.name}`, ...mail })));
      })());
    }
    return reply.code(201).send({ id });
  });

  app.delete<{ Params: { slug: string } }>("/api/v1/apps/:slug/access-requests/mine", async (req) => {
    const u = requireUser(req);
    const a = await appOf(u.storeId, req.params.slug);
    const r = await ctx.db.query("UPDATE access_requests SET status = 'withdrawn', decided_at = now() WHERE app_id = $1 AND user_id = $2 AND status = 'pending' RETURNING id", [a.id, u.id]);
    if (!r.length) throw new HttpError(404, "You have no open request for this app");
    return { ok: true };
  });

  /** Requests waiting for a decision: all of them for admins, the ones for their own apps for publishers. */
  app.get<{ Querystring: { status?: string; app?: string } }>("/api/v1/access-requests", async (req) => {
    const u = requirePublisherOr(req, "access.review");
    const all = req.query.status === "all";
    const params: unknown[] = [u.storeId, u.id, can(u, "access.review")];
    let where = `r.store_id = $1 AND (a.owner_id = $2 OR $3) AND ${all ? "r.status <> 'withdrawn'" : "r.status = 'pending'"}`;
    if (req.query.app) { params.push(req.query.app); where += ` AND a.slug = $${params.length}`; }
    const items = await ctx.db.query(`${REQUEST} WHERE ${where} ORDER BY (r.status = 'pending') DESC, coalesce(r.decided_at, r.created_at) DESC LIMIT 200`, params);
    const pending = (await ctx.db.one<{ n: number }>(
      "SELECT count(*)::int AS n FROM access_requests r JOIN apps a ON a.id = r.app_id WHERE r.store_id = $1 AND r.status = 'pending' AND (a.owner_id = $2 OR $3)", [u.storeId, u.id, can(u, "access.review")]))!.n;
    return { items, pending };
  });

  async function decide(req: FastifyRequest<{ Params: { id: string } }>, approve: boolean) {
    const u = requireUser(req, "publisher");
    const { note } = Decision.parse(req.body ?? {});
    if (!approve && !note) throw new HttpError(422, "Add a short reason so they know why");
    const r = await ctx.db.one<{ id: string; app_id: string; user_id: string; status: string; owner_id: string | null; email: string; app_name: string; slug: string }>(
      `SELECT r.id, r.app_id, r.user_id, r.status, a.owner_id, u.email, l.title AS app_name, a.slug
         FROM access_requests r JOIN apps a ON a.id = r.app_id JOIN users u ON u.id = r.user_id JOIN listings l ON l.app_id = a.id AND l.locale = 'en'
        WHERE r.id = $1 AND r.store_id = $2`, [req.params.id, u.storeId]);
    if (!r || !mayDecide(u, r.owner_id)) throw new HttpError(404, "Request not found");
    if (r.status !== "pending") throw new HttpError(409, "This request has already been decided");
    await ctx.db.tx(async (db) => {
      await db.query("UPDATE access_requests SET status = $2, decision_note = $3, decided_by = $4, decided_at = now() WHERE id = $1", [r.id, approve ? "approved" : "rejected", note || null, u.id]);
      if (approve) await db.query("INSERT INTO app_access (app_id, user_id, granted_by) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING", [r.app_id, r.user_id, u.id]);
    });
    const mailer = realEmail(r.email) ? await Mailer.of(ctx) : undefined;
    if (mailer) {
      const heading = approve ? `You can use ${r.app_name}` : `About your request for ${r.app_name}`;
      const paragraphs = approve
        ? [`Your request for access to ${r.app_name} was approved. You can open it and install it now.`, ...(note ? [`Note from the approver:\n${note}`] : [])]
        : [`Your request for access to ${r.app_name} wasn't approved.`, `Reason:\n${note}`];
      inBackground(mailer.trySend({ to: r.email, subject: heading, ...mailer.compose({ heading, paragraphs, button: { label: approve ? `Open ${r.app_name}` : "Open the store", path: approve ? `/apps/${r.slug}` : "/" } }) }));
    }
    return { ok: true };
  }
  app.post<{ Params: { id: string } }>("/api/v1/access-requests/:id/approve", (req) => decide(req, true));
  app.post<{ Params: { id: string } }>("/api/v1/access-requests/:id/reject", (req) => decide(req, false));

  /* ---------- people let in one by one ---------- */

  app.get<{ Params: { slug: string } }>("/api/v1/apps/:slug/access", async (req) => {
    const u = requireUser(req, "publisher");
    const a = await appOf(u.storeId, req.params.slug);
    if (!mayDecide(u, a.owner_id)) throw new HttpError(403, "Only the app's owner or an admin can see this");
    return {
      items: await ctx.db.query(
        `SELECT p.id, p.email, p.name, x.created_at AS "since", (SELECT coalesce(g.name, g.email) FROM users g WHERE g.id = x.granted_by) AS "grantedBy"
           FROM app_access x JOIN users p ON p.id = x.user_id WHERE x.app_id = $1 ORDER BY x.created_at DESC`, [a.id]),
    };
  });

  app.delete<{ Params: { slug: string; userId: string } }>("/api/v1/apps/:slug/access/:userId", async (req) => {
    const u = requireUser(req, "publisher");
    const a = await appOf(u.storeId, req.params.slug);
    if (!mayDecide(u, a.owner_id)) throw new HttpError(403, "Only the app's owner or an admin can do this");
    await ctx.db.query("DELETE FROM app_access WHERE app_id = $1 AND user_id = $2", [a.id, req.params.userId]);
    return { ok: true };
  });
}
