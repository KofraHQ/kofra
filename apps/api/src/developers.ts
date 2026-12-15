import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { type Ctx, HttpError, requirePermission, requireUser } from "./http.js";
import { Mailer, inBackground } from "./mail.js";

/*
 * Developer access. Everyone starts as a member (browse, download, review). Someone who wants
 * to publish applies with a short reason; an admin approves, which makes them a publisher, or
 * sends it back with a note. Applicants and admins are told by email when email is set up.
 */

const Apply = z.object({ reason: z.string().trim().min(10, "Tell us a little about what you want to publish (at least 10 characters)").max(1000) });
const Decision = z.object({ note: z.string().trim().max(1000).optional() });

const REQUEST = `
  SELECT r.id, r.reason, r.status, r.decision_note AS "decisionNote", r.created_at AS "createdAt", r.decided_at AS "decidedAt",
         json_build_object('id', u.id, 'name', u.name, 'email', u.email, 'role', u.role) AS "user",
         (SELECT coalesce(d.name, d.email) FROM users d WHERE d.id = r.decided_by) AS "decidedBy"
    FROM publisher_requests r JOIN users u ON u.id = r.user_id`;

const realEmail = (e: string) => !e.endsWith("@ldap.local");

export function developerRoutes(app: FastifyInstance, ctx: Ctx) {
  const audit = (storeId: string, actor: string, action: string, target: string) =>
    ctx.db.query("INSERT INTO audit_events (store_id, actor_id, source, action, target, details, hash) VALUES ($1, $2, 'web', $3, $4, '{}', md5($4 || now()::text))", [storeId, actor, action, target]);

  /** My latest application, and whether I can make one. */
  app.get("/api/v1/developer-requests/mine", async (req) => {
    const u = requireUser(req);
    const request = await ctx.db.one(`${REQUEST} WHERE r.user_id = $1 AND r.status <> 'withdrawn' ORDER BY r.created_at DESC LIMIT 1`, [u.id]);
    return { role: u.role, canApply: u.role === "member" && (!request || (request as { status: string }).status !== "pending"), request: request ?? null };
  });

  app.post("/api/v1/developer-requests", async (req, reply) => {
    const u = requireUser(req);
    if (u.via === "token") throw new HttpError(403, "Apply from the store, signed in");
    if (u.role !== "member") throw new HttpError(409, "You already have developer access");
    const { reason } = Apply.parse(req.body);
    if (await ctx.db.one("SELECT 1 FROM publisher_requests WHERE user_id = $1 AND status = 'pending'", [u.id])) throw new HttpError(409, "You've already applied. An admin will review it soon.");
    const row = await ctx.db.one<{ id: string }>("INSERT INTO publisher_requests (store_id, user_id, reason) VALUES ($1, $2, $3) RETURNING id", [u.storeId, u.id, reason]);
    await audit(u.storeId, u.id, "developer.apply", u.email);

    const mailer = await Mailer.of(ctx);
    if (mailer) {
      inBackground((async () => {
        const admins = await ctx.db.query<{ email: string }>("SELECT email FROM users WHERE store_id = $1 AND role = 'admin' AND status = 'active'", [u.storeId]);
        const who = u.name ? `${u.name} (${u.email})` : u.email;
        const mail = mailer.compose({ heading: "Developer access requested", paragraphs: [`${who} would like to publish apps.`, `Their reason:\n${reason}`], button: { label: "Review the request", path: "/admin/developers" } });
        await mailer.sendAll(admins.filter((a) => realEmail(a.email)).map((a) => ({ to: a.email, subject: `Developer access requested by ${u.name || u.email}`, ...mail })));
      })());
    }
    return reply.code(201).send({ id: row!.id });
  });

  /** Withdraws my open application. */
  app.delete("/api/v1/developer-requests/mine", async (req) => {
    const u = requireUser(req);
    const r = await ctx.db.query("UPDATE publisher_requests SET status = 'withdrawn', decided_at = now() WHERE user_id = $1 AND status = 'pending' RETURNING id", [u.id]);
    if (!r.length) throw new HttpError(404, "You have no open application");
    return { ok: true };
  });

  /* ---------- admins ---------- */

  app.get<{ Querystring: { status?: string } }>("/api/v1/developer-requests", async (req) => {
    const u = requirePermission(req, "developers.review");
    const all = req.query.status === "all";
    const items = await ctx.db.query(
      `${REQUEST} WHERE r.store_id = $1 AND ${all ? "r.status <> 'withdrawn'" : "r.status = 'pending'"} ORDER BY (r.status = 'pending') DESC, coalesce(r.decided_at, r.created_at) DESC LIMIT 200`,
      [u.storeId],
    );
    const pending = (await ctx.db.one<{ n: number }>("SELECT count(*)::int AS n FROM publisher_requests WHERE store_id = $1 AND status = 'pending'", [u.storeId]))!.n;
    return { items, pending };
  });

  async function decide(req: { params: { id: string }; body: unknown; user?: ReturnType<typeof requireUser> }, approve: boolean) {
    const admin = requirePermission(req as never, "developers.review");
    const { note } = Decision.parse(req.body ?? {});
    if (!approve && !note) throw new HttpError(422, "Tell them why, so they know what to change");
    const r = await ctx.db.one<{ id: string; user_id: string; email: string; name: string | null; role: string }>(
      `SELECT r.id, r.user_id, u.email, u.name, u.role FROM publisher_requests r JOIN users u ON u.id = r.user_id
        WHERE r.id = $1 AND r.store_id = $2 AND r.status = 'pending'`,
      [req.params.id, admin.storeId],
    );
    if (!r) throw new HttpError(404, "That application isn't waiting for a decision");
    await ctx.db.tx(async (tx) => {
      await tx.query("UPDATE publisher_requests SET status = $2, decision_note = $3, decided_by = $4, decided_at = now() WHERE id = $1", [r.id, approve ? "approved" : "rejected", note || null, admin.id]);
      if (approve && r.role === "member") await tx.query("UPDATE users SET role = 'publisher' WHERE id = $1", [r.user_id]);
    });
    await audit(admin.storeId, admin.id, approve ? "developer.approve" : "developer.reject", r.email);

    const mailer = realEmail(r.email) ? await Mailer.of(ctx) : undefined;
    if (mailer) {
      const heading = approve ? "You can now publish apps" : "Your developer access request";
      const paragraphs = approve
        ? ["An admin approved your request. You now have developer access: you can publish apps, upload releases and create API tokens.", ...(note ? [`Note from the admin:\n${note}`] : [])]
        : ["An admin couldn't approve your request this time.", `Their note:\n${note}`, "You're welcome to apply again once that's sorted out."];
      inBackground(mailer.trySend({ to: r.email, subject: approve ? "Your developer access is approved" : "About your developer access request", ...mailer.compose({ heading, paragraphs, button: { label: approve ? "Publish your first app" : "Open the store", path: approve ? "/publish" : "/developer-access" } }) }));
    }
    return { ok: true };
  }

  app.post<{ Params: { id: string } }>("/api/v1/developer-requests/:id/approve", (req) => decide(req as never, true));
  app.post<{ Params: { id: string } }>("/api/v1/developer-requests/:id/reject", (req) => decide(req as never, false));
}
