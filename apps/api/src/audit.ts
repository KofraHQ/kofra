import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import type { Db } from "./db.js";
import { type Ctx, requirePermission } from "./http.js";

/*
 * The audit log: who changed what in the store, and every sign-in.
 *
 * Most changes are recorded here, in one place, from a table of routes: when a request to one of them
 * succeeds, an event is written with the person, the route's action and what it changed. The target is
 * looked up before the handler runs, so a deleted team or announcement is still named. A few routes
 * record their own, richer events (releases, approvals, roles, settings for scanning); those are marked
 * "own". Every route that changes something must be in one of the two tables, and a test checks it, so
 * a new route can't be left out of the log by accident.
 *
 * Secrets never reach the log: settings changes record the names of the settings, not their values.
 */

export interface AuditEvent {
  storeId: string;
  actorId?: string | null;
  source?: string;
  action: string;
  target?: string | null;
  details?: Record<string, unknown>;
}

/** "web" for a signed-in browser, "api" for an API token. */
export const sourceOf = (req?: FastifyRequest) => (req?.user?.via === "token" ? "api" : "web");

export async function recordAudit(db: Pick<Db, "query">, e: AuditEvent) {
  const details = e.details ? Object.fromEntries(Object.entries(e.details).filter(([, v]) => v !== undefined)) : {};
  await db.query(
    "INSERT INTO audit_events (store_id, actor_id, source, action, target, details, hash) VALUES ($1, $2, $3, $4, $5, $6, md5(coalesce($5, '') || now()::text))",
    [e.storeId, e.actorId ?? null, e.source ?? "web", e.action, e.target ?? null, details],
  );
}

type Req = FastifyRequest<{ Params: Record<string, string>; Body: Record<string, unknown> | undefined }>;
interface Rule {
  action: string;
  /** Names what the request changed, looked up before the handler runs. */
  target?: (req: Req, db: Db) => Promise<string | undefined> | string | undefined;
  /** Facts worth keeping, never secrets. */
  details?: (req: Req) => Record<string, unknown> | undefined;
}

const body = (req: Req) => (req.body && typeof req.body === "object" ? req.body : {}) as Record<string, unknown>;
const keys = (req: Req) => ({ changed: Object.keys(body(req)).sort() });
const one = async (db: Db, sql: string, params: unknown[]) => Object.values((await db.one<Record<string, string>>(sql, params)) ?? {})[0];
const userEmail = (id: string, db: Db) => one(db, "SELECT email FROM users WHERE id = $1", [id]);
const teamName = (req: Req, db: Db) => one(db, "SELECT name FROM teams WHERE id = $1", [req.params.id]);
const announcementTitle = (req: Req, db: Db) => one(db, "SELECT title FROM announcements WHERE id = $1", [req.params.id]);
const releaseName = (req: Req, db: Db) => one(db, "SELECT a.slug || '@' || r.version FROM releases r JOIN apps a ON a.id = r.app_id WHERE r.id = $1", [req.params.id]);
const accessRequest = (req: Req, db: Db) => one(db, "SELECT a.slug || ': ' || u.email FROM access_requests x JOIN apps a ON a.id = x.app_id JOIN users u ON u.id = x.user_id WHERE x.id = $1", [req.params.id]);
const slug = (req: Req) => req.params.slug;
const valid = (id: string | undefined) => !!id && /^[0-9a-f-]{36}$/i.test(id);

/** Routes recorded here, by method and path. */
export const AUDITED: Record<string, Rule> = {
  "POST /api/v1/auth/logout": { action: "auth.sign_out" },
  "POST /api/v1/auth/device/approve": { action: "auth.device", details: (r) => ({ approved: body(r).approve === true }) },
  "POST /api/v1/me/password": { action: "account.password" },
  "POST /api/v1/tokens": { action: "token.create", target: (r) => String(body(r).name ?? ""), details: (r) => ({ scopes: body(r).scopes, days: body(r).expiresInDays }) },
  "DELETE /api/v1/tokens/current": { action: "token.revoke", target: () => "the token in use" },
  "DELETE /api/v1/tokens/:id": { action: "token.revoke", target: (r, db) => (valid(r.params.id) ? one(db, "SELECT name FROM api_tokens WHERE id = $1", [r.params.id]) : undefined) },

  "POST /api/v1/setup": { action: "store.setup", target: () => "store" },
  "PATCH /api/v1/store": { action: "store.settings", target: () => "store", details: keys },
  "POST /api/v1/store/logo": { action: "store.logo", target: () => "store" },
  "DELETE /api/v1/store/logo": { action: "store.logo_remove", target: () => "store" },
  "PUT /api/v1/store/home": { action: "store.home", target: () => "store" },
  "POST /api/v1/store/banner-image": { action: "store.banner_image", target: () => "store" },
  "PUT /api/v1/server-settings": { action: "settings.server", target: () => "server",
    details: (r) => ({ changed: Object.keys((body(r).values as object) ?? {}).sort(), reset: body(r).reset }) },
  "POST /api/v1/server-settings/restart": { action: "server.restart", target: () => "server" },
  "PUT /api/v1/admin/smtp": { action: "settings.smtp", target: () => "email", details: (r) => ({ host: body(r).host }) },
  "DELETE /api/v1/admin/smtp": { action: "settings.smtp_remove", target: () => "email" },
  "PUT /api/v1/ai/settings": { action: "settings.ai", target: () => "AI assistant", details: (r) => ({ baseUrl: body(r).baseUrl, model: body(r).model }) },
  "DELETE /api/v1/ai/settings": { action: "settings.ai_remove", target: () => "AI assistant" },
  "PUT /api/v1/developer-requests/form": { action: "settings.developer_form", target: () => "developer request form" },

  "POST /api/v1/users": { action: "user.create", target: (r) => String(body(r).email ?? ""), details: (r) => ({ role: body(r).role }) },
  "PATCH /api/v1/users/:id": { action: "user.update", target: (r, db) => (valid(r.params.id) ? userEmail(r.params.id!, db) : undefined),
    details: (r) => ({ role: body(r).role, status: body(r).status, password: body(r).password ? "changed" : undefined }) },
  "POST /api/v1/teams": { action: "team.create", target: (r) => String(body(r).name ?? "") },
  "PATCH /api/v1/teams/:id": { action: "team.update", target: (r, db) => (valid(r.params.id) ? teamName(r, db) : undefined), details: (r) => ({ name: body(r).name }) },
  "DELETE /api/v1/teams/:id": { action: "team.delete", target: (r, db) => (valid(r.params.id) ? teamName(r, db) : undefined) },
  "POST /api/v1/teams/:id/members": { action: "team.member_add", target: (r, db) => (valid(r.params.id) ? teamName(r, db) : undefined), details: (r) => ({ person: body(r).email ?? body(r).userId }) },
  "DELETE /api/v1/teams/:id/members/:userId": { action: "team.member_remove", target: (r, db) => (valid(r.params.id) ? teamName(r, db) : undefined) },

  "POST /api/v1/apps": { action: "app.create", target: (r) => String(body(r).slug ?? "") },
  "PATCH /api/v1/apps/:slug": { action: "app.update", target: slug, details: (r) => ({ ...keys(r), visibility: body(r).visibility }) },
  "DELETE /api/v1/apps/:slug": { action: "app.archive", target: slug },
  "PUT /api/v1/apps/:slug/promote": { action: "app.feature", target: slug },
  "DELETE /api/v1/apps/:slug/promote": { action: "app.unfeature", target: slug },
  "POST /api/v1/apps/:slug/icon": { action: "app.icon", target: slug },
  "POST /api/v1/apps/:slug/screenshots": { action: "app.screenshot_add", target: slug },
  "DELETE /api/v1/apps/:slug/screenshots/:id": { action: "app.screenshot_remove", target: slug },
  "POST /api/v1/apps/:slug/telemetry/key": { action: "app.telemetry_key", target: slug },
  "PUT /api/v1/apps/:slug/telemetry/alerts": { action: "app.telemetry_alerts", target: slug },
  "DELETE /api/v1/reviews/:id": { action: "review.remove", target: (r, db) => (valid(r.params.id) ? one(db, "SELECT a.slug || ': ' || u.email FROM reviews v JOIN apps a ON a.id = v.app_id JOIN users u ON u.id = v.user_id WHERE v.id = $1", [r.params.id]) : undefined) },
  "POST /api/v1/releases/:id/yank": { action: "release.withdraw", target: (r, db) => (valid(r.params.id) ? releaseName(r, db) : undefined) },
  "POST /api/v1/releases/:id/rescan": { action: "release.rescan", target: (r, db) => (valid(r.params.id) ? releaseName(r, db) : undefined) },

  "POST /api/v1/apps/:slug/access-requests": { action: "access.request", target: slug },
  "DELETE /api/v1/apps/:slug/access-requests/mine": { action: "access.withdraw", target: slug },
  "POST /api/v1/access-requests/:id/approve": { action: "access.approve", target: (r, db) => (valid(r.params.id) ? accessRequest(r, db) : undefined) },
  "POST /api/v1/access-requests/:id/reject": { action: "access.reject", target: (r, db) => (valid(r.params.id) ? accessRequest(r, db) : undefined) },
  "DELETE /api/v1/apps/:slug/access/:userId": { action: "access.revoke", target: async (r, db) => `${r.params.slug}: ${valid(r.params.userId) ? (await userEmail(r.params.userId!, db)) ?? "" : ""}` },
  "DELETE /api/v1/developer-requests/mine": { action: "developer.withdraw" },

  "POST /api/v1/imports/sources": { action: "import.source_save", details: (r) => ({ kind: body(r).kind, secret: body(r).secret ? "changed" : undefined }) },
  "PATCH /api/v1/imports/sources/:id": { action: "import.source_update", target: (r, db) => (valid(r.params.id) ? one(db, "SELECT path FROM import_sources WHERE id = $1", [r.params.id]) : undefined),
    details: (r) => ({ watch: body(r).watch, review: body(r).review }) },
  "DELETE /api/v1/imports/sources/:id": { action: "import.source_remove", target: (r, db) => (valid(r.params.id) ? one(db, "SELECT path FROM import_sources WHERE id = $1", [r.params.id]) : undefined) },

  "POST /api/v1/announcements": { action: "announcement.create", target: (r) => String(body(r).title ?? ""), details: (r) => ({ audience: body(r).audience }) },
  "PATCH /api/v1/announcements/:id": { action: "announcement.update", target: (r, db) => (valid(r.params.id) ? announcementTitle(r, db) : undefined) },
  "DELETE /api/v1/announcements/:id": { action: "announcement.delete", target: (r, db) => (valid(r.params.id) ? announcementTitle(r, db) : undefined) },
  "POST /api/v1/announcements/:id/email": { action: "announcement.email", target: (r, db) => (valid(r.params.id) ? announcementTitle(r, db) : undefined) },
};

/** Routes that record their own events, or that change nothing anyone needs to audit. */
export const NOT_AUDITED_HERE: Record<string, "own" | "skip"> = {
  // Their own events: sign-ins, releases, approvals, roles, developer requests, scanning and source settings.
  "POST /api/v1/auth/login": "own",
  "POST /api/v1/auth/token": "own",
  "POST /api/v1/auth/reset": "own",
  "POST /api/v1/auth/saml/acs": "own",
  "POST /api/v1/apps/:slug/releases": "own",
  "POST /api/v1/imports/run": "own",
  "POST /api/v1/releases/:id/approve": "own",
  "POST /api/v1/releases/:id/reject": "own",
  "POST /api/v1/releases/:id/source": "own",
  "POST /api/v1/releases/:id/scan/false-alarms": "own",
  "DELETE /api/v1/releases/:id/scan/false-alarms/:key": "own",
  "POST /api/v1/approval-flows": "own",
  "PUT /api/v1/approval-flows/:id": "own",
  "DELETE /api/v1/approval-flows/:id": "own",
  "POST /api/v1/roles": "own",
  "PATCH /api/v1/roles/:id": "own",
  "DELETE /api/v1/roles/:id": "own",
  "PUT /api/v1/roles/:id/members": "own",
  "PUT /api/v1/users/:id/roles": "own",
  "POST /api/v1/developer-requests": "own",
  "POST /api/v1/developer-requests/:id/approve": "own",
  "POST /api/v1/developer-requests/:id/reject": "own",
  "PUT /api/v1/admin/source": "own",
  "PUT /api/v1/admin/scanner": "own",
  "POST /api/v1/admin/update": "own",
  "PUT /api/v1/artifacts/:id/network-report": "own",
  // Routes from other features that record their own events.
  "PUT /api/v1/releases/:id/rollout": "own",
  "POST /api/v1/apps/:slug/rollback": "own",
  "POST /api/v1/releases/:id/restore": "own",
  "POST /api/v1/apps/:slug/releases/:version/sbom": "own",
  // Changes nothing that matters for an audit: drafts, tests, people's own likes, reviews and preferences.
  "POST /api/v1/auth/device": "skip",
  "POST /api/v1/auth/device/token": "skip",
  "POST /api/v1/auth/forgot": "skip",
  "POST /api/v1/theme/preview": "skip",
  "POST /api/v1/imports/preview": "skip",
  "PUT /api/v1/me/profile": "skip",
  "PUT /api/v1/me/email": "skip",
  "PUT /api/v1/apps/:slug/review": "skip",
  "DELETE /api/v1/apps/:slug/review": "skip",
  "PUT /api/v1/apps/:slug/like": "skip",
  "DELETE /api/v1/apps/:slug/like": "skip",
  "POST /api/v1/announcements/:id/read": "skip",
  "POST /api/v1/server-settings/test/:what": "skip",
  "POST /api/v1/admin/smtp/test": "skip",
  "POST /api/v1/ai/test": "skip",
  "POST /api/v1/ai/listing": "skip",
  "POST /api/v1/ai/release-notes": "skip",
  "POST /api/v1/apps/:slug/screenshots/:id/describe": "skip",
  "POST /api/v1/admin/source/gitlab/test": "skip",
  "POST /api/v1/admin/source/svn/test": "skip",
  "POST /api/v1/admin/scanner/test": "skip",
  "DELETE /api/v1/scm/gitlab": "skip",
  "PUT /api/v1/scm/svn/credentials": "skip",
  "DELETE /api/v1/scm/svn/credentials": "skip",
  "POST /api/v1/scm/svn/resolve": "skip",
  "PATCH /api/v1/apps/:slug/issues/:id": "skip",
  "POST /ingest/v1/events": "skip",
};

const MUTATING = new Set(["POST", "PUT", "PATCH", "DELETE"]);
/** True for a route that changes something and so must be in one of the tables. */
export const isMutating = (method: string, url: string) => MUTATING.has(method) && (url.startsWith("/api/") || url.startsWith("/ingest/")) && !url.includes("/gallery/");

declare module "fastify" {
  interface FastifyRequest {
    auditTarget?: string;
  }
}

/** Every route each app registered after the audit hooks, as "METHOD /path"; the coverage test reads it. */
export const REGISTERED = new WeakMap<FastifyInstance, string[]>();

export function installAuditHooks(app: FastifyInstance, ctx: Ctx) {
  const seen: string[] = [];
  REGISTERED.set(app, seen);
  app.addHook("onRoute", (r) => { for (const m of [r.method].flat()) seen.push(`${m} ${r.url}`); });
  const ruleOf = (req: FastifyRequest) => AUDITED[`${req.method} ${req.routeOptions.url}`];
  app.addHook("preHandler", async (req) => {
    const rule = ruleOf(req);
    if (!rule?.target) return;
    try { req.auditTarget = (await rule.target(req as Req, ctx.db)) || undefined; } catch { /* a missing name never blocks the request */ }
  });
  app.addHook("onResponse", async (req, reply) => {
    const rule = ruleOf(req);
    if (!rule || reply.statusCode >= 400) return;
    const store = await ctx.store().catch(() => undefined);
    if (!store) return;
    try {
      await recordAudit(ctx.db, {
        storeId: store.id, actorId: req.user?.id ?? null, source: sourceOf(req), action: rule.action,
        target: req.auditTarget ?? (rule.target ? null : req.user?.email ?? null), details: rule.details?.(req as Req),
      });
    } catch (err) { req.log.warn({ err: String(err), action: rule.action }, "could not write an audit event"); }
  });
}

/* ---------------- reading the log ---------------- */

const Query = z.object({
  action: z.string().max(80).optional(),
  actor: z.string().max(200).optional(),
  q: z.string().max(200).optional(),
  from: z.string().date().optional(),
  to: z.string().date().optional(),
  before: z.coerce.number().int().positive().optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});

interface Row { id: string; at: string; source: string; action: string; target: string | null; details: Record<string, unknown> | null; actorId: string | null; actorEmail: string | null; actorName: string | null }

function filters(storeId: string, f: z.infer<typeof Query>) {
  const params: unknown[] = [storeId];
  const where = ["e.store_id = $1"];
  const p = (v: unknown) => { params.push(v); return `$${params.length}`; };
  if (f.action) where.push(f.action.endsWith(".") ? `e.action LIKE ${p(`${f.action.replace(/[%_\\]/g, "\\$&")}%`)}` : `e.action = ${p(f.action)}`);
  if (f.actor) where.push(`(lower(u.email) LIKE ${p(`%${f.actor.toLowerCase().replace(/[%_\\]/g, "\\$&")}%`)} OR lower(coalesce(u.name, '')) LIKE $${params.length})`);
  if (f.q) where.push(`(lower(coalesce(e.target, '')) LIKE ${p(`%${f.q.toLowerCase().replace(/[%_\\]/g, "\\$&")}%`)} OR lower(e.action) LIKE $${params.length} OR lower(coalesce(e.details::text, '')) LIKE $${params.length})`);
  if (f.from) where.push(`e.created_at >= ${p(f.from)}::date`);
  if (f.to) where.push(`e.created_at < ${p(f.to)}::date + 1`);
  if (f.before) where.push(`e.id < ${p(f.before)}`);
  return { params, where: where.join(" AND ") };
}

const SELECT = `SELECT e.id::text, e.created_at AS at, e.source, e.action, e.target, e.details, e.actor_id AS "actorId", u.email AS "actorEmail", u.name AS "actorName"
  FROM audit_events e LEFT JOIN users u ON u.id = e.actor_id`;

const csvCell = (v: unknown) => {
  let s = v === null || v === undefined ? "" : typeof v === "object" ? JSON.stringify(v) : String(v);
  // A cell that a spreadsheet would read as a formula is kept as text.
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
};

export function auditRoutes(app: FastifyInstance, ctx: Ctx) {
  app.get("/api/v1/audit", async (req) => {
    const me = requirePermission(req, "audit.view");
    const f = Query.parse(req.query);
    const { params, where } = filters(me.storeId, f);
    params.push(f.limit + 1);
    const rows = await ctx.db.query<Row>(`${SELECT} WHERE ${where} ORDER BY e.id DESC LIMIT $${params.length}`, params);
    const more = rows.length > f.limit;
    const items = rows.slice(0, f.limit).map((r) => ({
      id: Number(r.id), at: r.at, source: r.source, action: r.action, target: r.target, details: r.details ?? {},
      actor: r.actorId ? { id: r.actorId, email: r.actorEmail, name: r.actorName } : null,
    }));
    return { items, next: more ? items.at(-1)!.id : null };
  });

  app.get("/api/v1/audit/actions", async (req) => {
    const me = requirePermission(req, "audit.view");
    const rows = await ctx.db.query<{ action: string; n: number }>("SELECT action, count(*)::int AS n FROM audit_events WHERE store_id = $1 GROUP BY action ORDER BY action", [me.storeId]);
    return { items: rows.map((r) => ({ action: r.action, count: r.n })) };
  });

  app.get("/api/v1/audit.csv", async (req, reply) => {
    const me = requirePermission(req, "audit.view");
    const f = Query.parse(req.query);
    const { params, where } = filters(me.storeId, { ...f, before: undefined });
    const rows = await ctx.db.query<Row>(`${SELECT} WHERE ${where} ORDER BY e.id DESC LIMIT 100000`, params);
    const lines = [["time", "person", "email", "source", "action", "target", "details"].join(",")];
    for (const r of rows) lines.push([new Date(r.at).toISOString(), r.actorName, r.actorEmail, r.source, r.action, r.target, r.details && Object.keys(r.details).length ? r.details : ""].map(csvCell).join(","));
    await recordAudit(ctx.db, { storeId: me.storeId, actorId: me.id, source: sourceOf(req), action: "audit.export", target: "audit log", details: { rows: rows.length, ...Object.fromEntries(Object.entries({ action: f.action, actor: f.actor, q: f.q, from: f.from, to: f.to }).filter(([, v]) => v)) } });
    return reply
      .header("content-type", "text/csv; charset=utf-8")
      .header("content-disposition", `attachment; filename="kofra-audit-${new Date().toISOString().slice(0, 10)}.csv"`)
      .send(`${lines.join("\r\n")}\r\n`);
  });
}
