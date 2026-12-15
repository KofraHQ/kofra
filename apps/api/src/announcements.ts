import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { type Ctx, HttpError, requirePermission, requireUser } from "./http.js";
import { Mailer, inBackground } from "./mail.js";
import { mustSignIn } from "./store.js";
import { visibleSql } from "./teams.js";

/*
 * Announcements: admins write news or app updates, choose who sees them and when, and each
 * person sees one as a popup once. Closing it records a read, so it doesn't come back.
 */

const Kind = z.enum(["news", "update", "important"]);
const Audience = z.enum(["everyone", "publishers", "admins"]);
/** Links may be another page of the store (/apps/…) or an http(s) address. */
const Link = z.string().trim().max(500).refine((v) => v.startsWith("/") || /^https?:\/\//i.test(v), "Use an address starting with https:// or a store path like /apps/my-tool");
const When = z.union([z.string().datetime({ offset: true }), z.null()]);

const Fields = z.object({
  kind: Kind.default("news"),
  title: z.string().trim().min(1).max(120),
  body: z.string().max(4000).default(""),
  app: z.string().max(80).nullable().optional(),
  ctaLabel: z.string().trim().max(40).nullable().optional(),
  ctaUrl: Link.nullable().optional(),
  audience: Audience.default("everyone"),
  startsAt: When.optional(),
  endsAt: When.optional(),
  /** On create only: also email it to the audience, right away. */
  email: z.boolean().optional(),
});

const ROLE_AUDIENCES: Record<string, string[]> = {
  anonymous: ["everyone"],
  member: ["everyone"],
  publisher: ["everyone", "publishers"],
  admin: ["everyone", "publishers", "admins"],
};

const SELECT = `
  SELECT n.id, n.kind, n.title, n.body, n.cta_label AS "ctaLabel", n.cta_url AS "ctaUrl", n.audience,
         n.starts_at AS "startsAt", n.ends_at AS "endsAt", n.created_at AS "createdAt", n.updated_at AS "updatedAt", n.emailed_at AS "emailedAt", n.email_recipients AS "emailRecipients",
         CASE WHEN a.id IS NULL THEN NULL ELSE json_build_object(
           'slug', a.slug, 'name', l.title, 'summary', l.short_description, 'type', a.type,
           'iconUrl', CASE WHEN a.icon_key IS NULL THEN NULL ELSE '/media/icon/' || a.slug END,
           'version', (SELECT r.version FROM releases r WHERE r.app_id = a.id AND r.state = 'published' ORDER BY r.published_at DESC LIMIT 1)
         ) END AS app
    FROM announcements n
    LEFT JOIN apps a ON a.id = n.app_id AND a.archived_at IS NULL
    LEFT JOIN listings l ON l.app_id = a.id AND l.locale = 'en'`;

const statusOf = (n: { startsAt: string | Date; endsAt: string | Date | null }, now = Date.now()) =>
  new Date(n.startsAt).getTime() > now ? "scheduled" : n.endsAt && new Date(n.endsAt).getTime() <= now ? "ended" : "live";

export function announcementRoutes(app: FastifyInstance, ctx: Ctx) {
  async function appId(storeId: string, slug: string | null | undefined) {
    if (!slug) return null;
    const a = await ctx.db.one<{ id: string }>("SELECT id FROM apps WHERE store_id = $1 AND slug = $2 AND archived_at IS NULL", [storeId, slug]);
    if (!a) throw new HttpError(422, `No app with the short name "${slug}"`);
    return a.id;
  }

  function checkCta(ctaLabel?: string | null, ctaUrl?: string | null) {
    if (!!ctaLabel !== !!ctaUrl) throw new HttpError(422, "A button needs both a label and a link");
  }

  function checkWindow(startsAt: Date, endsAt: Date | null) {
    if (endsAt && endsAt <= startsAt) throw new HttpError(422, "The end must be after the start");
  }

  const ROLES_FOR: Record<string, string[]> = { everyone: ["member", "publisher", "admin"], publishers: ["publisher", "admin"], admins: ["admin"] };
  const KIND_LABEL: Record<string, string> = { news: "News", update: "Update", important: "Important" };

  /** Emails a live announcement to its audience, once. Returns how many people it goes to. */
  async function emailAnnouncement(storeId: string, id: string, authorId: string): Promise<number> {
    const mailer = await Mailer.of(ctx);
    if (!mailer) throw new HttpError(409, "Email isn't set up. An admin can add the mail server in Settings.");
    const n = await ctx.db.one<{ kind: string; title: string; body: string; ctaLabel: string | null; ctaUrl: string | null; audience: string; startsAt: string; endsAt: string | null; emailedAt: string | null; app: { slug: string; name: string; version: string | null } | null }>(
      `${SELECT} WHERE n.id = $1 AND n.store_id = $2`, [id, storeId]);
    if (!n) throw new HttpError(404, "Announcement not found");
    if (n.emailedAt) throw new HttpError(409, "This announcement has already been emailed.");
    const status = statusOf(n);
    if (status !== "live") throw new HttpError(409, status === "scheduled" ? "Email it once it goes live; email is sent straight away." : "This announcement has ended.");
    // An announcement about an app limited to some teams only goes to the people who can see it.
    const forApp = n.app ? (await ctx.db.one<{ id: string }>("SELECT id FROM apps WHERE store_id = $1 AND slug = $2", [storeId, n.app.slug]))?.id ?? null : null;
    const people = await ctx.db.query<{ email: string }>(
      `SELECT u.email FROM users u WHERE u.store_id = $1 AND u.status = 'active' AND u.email_updates AND u.role = ANY($2) AND u.id <> $3 AND u.email NOT LIKE '%@ldap.local'
          AND ($4::uuid IS NULL OR u.role = 'admin' OR EXISTS (SELECT 1 FROM apps a WHERE a.id = $4 AND (a.visibility <> 'teams' OR a.owner_id = u.id
               OR EXISTS (SELECT 1 FROM app_teams t JOIN team_members m ON m.team_id = t.team_id WHERE t.app_id = a.id AND m.user_id = u.id))))`,
      [storeId, ROLES_FOR[n.audience]!, authorId, forApp],
    );
    const claimed = await ctx.db.query("UPDATE announcements SET emailed_at = now(), email_recipients = $2 WHERE id = $1 AND emailed_at IS NULL RETURNING id", [id, people.length]);
    if (!claimed.length) throw new HttpError(409, "This announcement has already been emailed.");

    const button = n.ctaLabel && n.ctaUrl
      ? { label: n.ctaLabel, ...(n.ctaUrl.startsWith("/") ? { path: n.ctaUrl } : { url: n.ctaUrl }) }
      : n.app ? { label: `View ${n.app.name}`, path: `/apps/${n.app.slug}` } : undefined;
    const paragraphs = [
      ...(n.app ? [`${n.app.name}${n.app.version ? ` ${n.app.version}` : ""}`] : []),
      ...n.body.split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean),
    ];
    const account = mailer.link("/account");
    const mail = mailer.compose({
      heading: n.title, paragraphs, button,
      footer: `You get store updates by email. Turn them off under Account${account ? `: ${account}` : "."}`,
    });
    inBackground(mailer.sendAll(people.map((p) => ({ to: p.email, subject: `${KIND_LABEL[n.kind] ?? "News"}: ${n.title}`, ...mail }))));
    return people.length;
  }

  /* ---------- for everyone ---------- */

  /** Announcements this person should see now, most important first. */
  app.get("/api/v1/announcements/current", async (req) => {
    const store = await ctx.store();
    if (!store) return { items: [] };
    if (!req.user && mustSignIn(ctx, store)) requireUser(req);
    const audiences = ROLE_AUDIENCES[req.user?.role ?? "anonymous"]!;
    const params: unknown[] = [store.id, audiences];
    let sql = `${SELECT}
      WHERE n.store_id = $1 AND n.audience = ANY($2) AND n.starts_at <= now() AND (n.ends_at IS NULL OR n.ends_at > now())`;
    if (req.user) {
      params.push(req.user.id);
      sql += ` AND NOT EXISTS (SELECT 1 FROM announcement_reads r WHERE r.announcement_id = n.id AND r.user_id = $3)`;
    }
    // Don't announce an app this person can't see.
    sql += ` AND (n.app_id IS NULL OR (a.id IS NOT NULL${visibleSql(req.user, params)}))`;
    sql += ` ORDER BY (n.kind = 'important') DESC, n.starts_at DESC LIMIT 5`;
    return { items: await ctx.db.query(sql, params) };
  });

  /** Marks an announcement as seen so it doesn't pop up again for this person. */
  app.post<{ Params: { id: string } }>("/api/v1/announcements/:id/read", async (req, reply) => {
    const u = requireUser(req);
    const n = await ctx.db.one("SELECT 1 FROM announcements WHERE id = $1 AND store_id = $2", [req.params.id, u.storeId]);
    if (!n) throw new HttpError(404, "Announcement not found");
    await ctx.db.query(
      "INSERT INTO announcement_reads (announcement_id, user_id) VALUES ($1, $2) ON CONFLICT DO NOTHING",
      [req.params.id, u.id],
    );
    return reply.code(204).send();
  });

  /* ---------- for admins ---------- */

  app.get("/api/v1/announcements", async (req) => {
    const u = requirePermission(req, "announcements.manage");
    const withStats = SELECT.replace(
      "FROM announcements n",
      `, (SELECT count(*) FROM announcement_reads r WHERE r.announcement_id = n.id)::int AS reads,
         (SELECT coalesce(c.name, c.email) FROM users c WHERE c.id = n.created_by) AS "createdBy"
    FROM announcements n`,
    );
    const rows = await ctx.db.query<Record<string, unknown> & { id: string; startsAt: string; endsAt: string | null }>(
      `${withStats} WHERE n.store_id = $1 ORDER BY n.starts_at DESC`,
      [u.storeId],
    );
    // How many people each audience reaches, to put the read count in context.
    const people = await ctx.db.one<{ everyone: number; publishers: number; admins: number }>(
      `SELECT count(*)::int AS everyone,
              count(*) FILTER (WHERE role IN ('publisher', 'admin'))::int AS publishers,
              count(*) FILTER (WHERE role = 'admin')::int AS admins
         FROM users WHERE store_id = $1 AND status = 'active'`,
      [u.storeId],
    );
    return { items: rows.map((r) => ({ ...r, status: statusOf(r) })), people };
  });

  app.post("/api/v1/announcements", async (req, reply) => {
    const u = requirePermission(req, "announcements.manage");
    const b = Fields.parse(req.body ?? {});
    checkCta(b.ctaLabel, b.ctaUrl);
    const startsAt = b.startsAt ? new Date(b.startsAt) : new Date();
    const endsAt = b.endsAt ? new Date(b.endsAt) : null;
    checkWindow(startsAt, endsAt);
    if (b.email) {
      if (!(await Mailer.of(ctx))) throw new HttpError(409, "Email isn't set up. An admin can add the mail server in Settings.");
      if (startsAt.getTime() > Date.now() + 60_000) throw new HttpError(422, "Email goes out straight away, so it can't be combined with a later start time");
    }
    const row = await ctx.db.one<{ id: string }>(
      `INSERT INTO announcements (store_id, kind, title, body, app_id, cta_label, cta_url, audience, starts_at, ends_at, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) RETURNING id`,
      [u.storeId, b.kind, b.title, b.body, await appId(u.storeId, b.app), b.ctaLabel || null, b.ctaUrl || null, b.audience, startsAt, endsAt, u.id],
    );
    // The author has just seen it in the preview; it shouldn't pop up for them as well.
    await ctx.db.query("INSERT INTO announcement_reads (announcement_id, user_id) VALUES ($1, $2)", [row!.id, u.id]);
    const recipients = b.email ? await emailAnnouncement(u.storeId, row!.id, u.id) : undefined;
    return reply.code(201).send({ id: row!.id, emailed: recipients });
  });

  app.post<{ Params: { id: string } }>("/api/v1/announcements/:id/email", async (req, reply) => {
    const u = requirePermission(req, "announcements.manage");
    return reply.code(202).send({ recipients: await emailAnnouncement(u.storeId, req.params.id, u.id) });
  });

  app.patch<{ Params: { id: string } }>("/api/v1/announcements/:id", async (req) => {
    const u = requirePermission(req, "announcements.manage");
    const cur = await ctx.db.one<{ kind: string; title: string; body: string; app_id: string | null; cta_label: string | null; cta_url: string | null; audience: string; starts_at: Date; ends_at: Date | null }>(
      "SELECT kind, title, body, app_id, cta_label, cta_url, audience, starts_at, ends_at FROM announcements WHERE id = $1 AND store_id = $2",
      [req.params.id, u.storeId],
    );
    if (!cur) throw new HttpError(404, "Announcement not found");
    const b = Fields.partial().parse(req.body ?? {});
    const ctaLabel = b.ctaLabel !== undefined ? b.ctaLabel || null : cur.cta_label;
    const ctaUrl = b.ctaUrl !== undefined ? b.ctaUrl || null : cur.cta_url;
    checkCta(ctaLabel, ctaUrl);
    const startsAt = b.startsAt !== undefined ? (b.startsAt ? new Date(b.startsAt) : new Date()) : new Date(cur.starts_at);
    const endsAt = b.endsAt !== undefined ? (b.endsAt ? new Date(b.endsAt) : null) : cur.ends_at && new Date(cur.ends_at);
    checkWindow(startsAt, endsAt);
    await ctx.db.query(
      `UPDATE announcements SET kind = $2, title = $3, body = $4, app_id = $5, cta_label = $6, cta_url = $7, audience = $8,
              starts_at = $9, ends_at = $10, updated_at = now() WHERE id = $1`,
      [req.params.id, b.kind ?? cur.kind, b.title ?? cur.title, b.body ?? cur.body,
        b.app !== undefined ? await appId(u.storeId, b.app) : cur.app_id, ctaLabel, ctaUrl, b.audience ?? cur.audience, startsAt, endsAt],
    );
    return { ok: true };
  });

  app.delete<{ Params: { id: string } }>("/api/v1/announcements/:id", async (req) => {
    const u = requirePermission(req, "announcements.manage");
    await ctx.db.query("DELETE FROM announcements WHERE id = $1 AND store_id = $2", [req.params.id, u.storeId]);
    return { ok: true };
  });
}
