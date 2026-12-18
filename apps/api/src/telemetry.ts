import { createHash, randomBytes } from "node:crypto";
import { EventEmitter } from "node:events";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { type Ctx, HttpError, can, requireUser } from "./http.js";
import { inBackground, Mailer } from "./mail.js";
import { policyOf } from "./store.js";

/*
 * App telemetry: published apps send usage events, errors and crashes with a per-app ingest
 * key (write-only, safe to embed). Errors are grouped into issues by fingerprint, and app
 * owners watch it live in the console.
 */

const MAX_BATCH = 100;
const PER_MINUTE = 1200;
const live = new EventEmitter();
live.setMaxListeners(1000);

const Event = z.object({
  type: z.enum(["session", "event", "error", "crash"]),
  name: z.string().max(200).optional(),
  message: z.string().max(4000).optional(),
  stack: z.string().max(16_000).optional(),
  version: z.string().max(64).optional(),
  os: z.string().max(40).optional(),
  arch: z.string().max(20).optional(),
  deviceId: z.string().max(80).optional(),
  sessionId: z.string().max(80).optional(),
  props: z.record(z.string(), z.unknown()).optional(),
  timestamp: z.union([z.string(), z.number()]).optional(),
});
const Batch = z.object({ events: z.array(Event).min(1).max(MAX_BATCH) });

/** Groups errors that share a type, a message without numbers and ids, and the first stack frame. */
/** A stack frame line: "at ...", "File \"...", "#3 ...", or "name(... :line". Written without a regular expression
 * that backtracks, since the stack comes from the client. */
function isFrame(l: string): boolean {
  if (l.startsWith("at ") || l.startsWith('File "') || /^#\d/.test(l)) return true;
  const open = l.indexOf("(");
  return /^\w/.test(l) && open > 0 && /:\d/.test(l.slice(open));
}

export function fingerprint(e: { type: string; name?: string; message?: string; stack?: string }): { fp: string; title: string; culprit?: string } {
  const message = (e.message ?? "").split("\n")[0]!.slice(0, 300);
  const normalized = message
    .replace(/0x[0-9a-f]+/gi, "<hex>")
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, "<uuid>")
    .replace(/\d+/g, "<n>");
  const frame = (e.stack ?? "")
    .split("\n")
    .map((l) => l.trim())
    .find((l) => isFrame(l) && !l.includes("node:internal"));
  const culprit = frame?.replace(/:\d+(:\d+)?\)?$/, "").replace(/, line \d+/, "").slice(0, 200);
  const fp = createHash("sha1").update(`${e.type}|${e.name ?? ""}|${normalized}|${culprit ?? ""}`).digest("hex");
  const title = [e.name, message].filter(Boolean).join(": ").slice(0, 300) || "Unknown error";
  return { fp, title, culprit };
}

/** Deletes raw events older than the store's retention. Returns how many went. Issues and their totals are kept. */
export async function purgeTelemetry(ctx: Ctx): Promise<number> {
  const store = await ctx.store();
  if (!store) return 0;
  const days = policyOf(store).telemetryRetentionDays;
  if (!days) return 0;
  const gone = await ctx.db.query("DELETE FROM telemetry_events WHERE store_id = $1 AND at < now() - make_interval(days => $2) RETURNING id", [store.id, days]);
  return gone.length;
}

/** Runs the purge shortly after start and then daily, until the server closes. */
export function startRetention(app: FastifyInstance, ctx: Ctx) {
  const run = () => purgeTelemetry(ctx).then((n) => n && ctx.log?.warn({ deleted: n }, "Deleted telemetry events past their retention")).catch((err) => ctx.log?.warn({ err: String(err) }, "Telemetry cleanup failed"));
  const first = setTimeout(run, 60_000);
  const daily = setInterval(run, 24 * 3600_000);
  first.unref(); daily.unref();
  app.addHook("onClose", async () => { clearTimeout(first); clearInterval(daily); });
}

const alertedAt = new Map<string, number>();
/** For tests: forget when alerts were last sent. */
export const alertedReset = () => alertedAt.clear();

/** One email per app per ten minutes, however many new issues arrive, so a bad release can't flood an inbox. */
function alertOwner(ctx: Ctx, a: { id: string; slug: string; owner_id: string | null }, found: Array<{ title: string; kind: string; version?: string; why: "new" | "back" }>) {
  const last = alertedAt.get(a.id) ?? 0;
  if (Date.now() - last < 10 * 60_000 || !a.owner_id) return;
  alertedAt.set(a.id, Date.now());
  inBackground((async () => {
    const mailer = await Mailer.of(ctx);
    if (!mailer) return;
    const owner = await ctx.db.one<{ email: string }>("SELECT email FROM users WHERE id = $1 AND status = 'active' AND email NOT LIKE '%@ldap.local'", [a.owner_id]);
    const name = (await ctx.db.one<{ title: string }>("SELECT title FROM listings WHERE app_id = $1 AND locale = 'en'", [a.id]))?.title ?? a.slug;
    if (!owner) return;
    const shown = found.slice(0, 5);
    const lines = shown.map((f) => `${f.why === "back" ? "Back again" : f.kind === "crash" ? "New crash" : "New error"}: ${f.title}${f.version ? ` (version ${f.version})` : ""}`);
    if (found.length > shown.length) lines.push(`…and ${found.length - shown.length} more.`);
    const heading = found.length === 1 ? `${name}: ${lines[0]}` : `${name}: ${found.length} new problems reported`;
    await mailer.trySend({
      to: owner.email, subject: heading.slice(0, 150),
      ...mailer.compose({
        heading: `${name} reported something new`, paragraphs: [lines.join("\n"), "You get at most one of these emails every ten minutes per app. You can turn them off on the app's Insights page."],
        button: { label: "Open Insights", path: `/insights/${a.slug}` },
      }),
    });
  })().catch((err) => ctx.log?.warn({ err: String(err) }, "Issue alert failed")));
}

const buckets = new Map<string, { n: number; reset: number }>();
function rateLimit(key: string, n: number) {
  const now = Date.now();
  const b = buckets.get(key);
  if (!b || b.reset < now) return void buckets.set(key, { n, reset: now + 60_000 });
  b.n += n;
  if (b.n > PER_MINUTE) throw new HttpError(429, "Too many events. Batch them or send fewer.");
}

async function manageableApp(ctx: Ctx, req: FastifyRequest, slug: string) {
  const u = requireUser(req, "publisher");
  const store = await ctx.store();
  const a = await ctx.db.one<{ id: string; owner_id: string | null; ingest_key: string | null; alert_new_issues: boolean }>(
    "SELECT id, owner_id, ingest_key, alert_new_issues FROM apps WHERE store_id = $1 AND slug = $2 AND archived_at IS NULL",
    [store?.id, slug],
  );
  if (!a) throw new HttpError(404, "App not found");
  if (!can(u, "insights.view") && u.role !== "admin" && u.id !== a.owner_id) throw new HttpError(403, "Only the app's owner or an admin can see its telemetry");
  return a;
}

const RANGES: Record<string, { interval: string; step: string; points: number }> = {
  "24h": { interval: "24 hours", step: "1 hour", points: 24 },
  "7d": { interval: "7 days", step: "1 day", points: 7 },
  "30d": { interval: "30 days", step: "1 day", points: 30 },
  "90d": { interval: "90 days", step: "1 day", points: 90 },
  "1y": { interval: "365 days", step: "1 week", points: 53 },
};

export function telemetryRoutes(app: FastifyInstance, ctx: Ctx) {
  /* ---------- ingest (called by apps) ---------- */
  const cors = (reply: import("fastify").FastifyReply) =>
    reply
      .header("access-control-allow-origin", "*")
      .header("access-control-allow-methods", "POST, OPTIONS")
      .header("access-control-allow-headers", "content-type, x-kofra-key")
      .header("access-control-max-age", "86400");

  app.options("/ingest/v1/events", async (_req, reply) => cors(reply).code(204).send());

  app.post<{ Querystring: { key?: string } }>("/ingest/v1/events", { bodyLimit: 512 * 1024 }, async (req, reply) => {
    cors(reply);
    const key = String(req.headers["x-kofra-key"] ?? req.query.key ?? "");
    if (!/^kti_[A-Za-z0-9_-]{20,}$/.test(key)) throw new HttpError(401, "Missing or invalid ingest key");
    const a = await ctx.db.one<{ id: string; store_id: string; slug: string; owner_id: string | null; alert_new_issues: boolean }>(
      "SELECT id, store_id, slug, owner_id, alert_new_issues FROM apps WHERE ingest_key = $1 AND archived_at IS NULL", [key]);
    if (!a) throw new HttpError(401, "Missing or invalid ingest key");
    const body = typeof req.body === "string" ? JSON.parse(req.body) : req.body;
    const { events } = Batch.parse(body);
    rateLimit(a.id, events.length);

    const now = Date.now();
    const rows = events.map((e) => {
      const ts = e.timestamp ? new Date(e.timestamp).getTime() : now;
      // Clock skew: accept up to a day in the past and a minute in the future.
      const at = new Date(Number.isFinite(ts) && ts > now - 86_400_000 && ts < now + 60_000 ? ts : now);
      const isError = e.type === "error" || e.type === "crash";
      const fp = isError ? fingerprint(e) : undefined;
      return { e, at, fp };
    });

    const alerts = new Map<string, { title: string; kind: string; version?: string; why: "new" | "back" }>();
    await ctx.db.tx(async (db) => {
      for (const { e, at, fp } of rows) {
        await db.query(
          `INSERT INTO telemetry_events (store_id, app_id, kind, name, message, stack, fingerprint, version, os, arch, device_id, session_id, props, at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)`,
          [a.store_id, a.id, e.type, e.name ?? null, e.message ?? null, e.stack ?? null, fp?.fp ?? null, e.version ?? null,
            e.os ?? null, e.arch ?? null, e.deviceId ?? null, e.sessionId ?? null, e.props ?? null, at],
        );
        if (fp) {
          const before = await db.one<{ status: string }>("SELECT status FROM issues WHERE app_id = $1 AND fingerprint = $2", [a.id, fp.fp]);
          if (!before || before.status === "resolved") alerts.set(fp.fp, { title: fp.title, kind: e.type, version: e.version, why: before ? "back" : "new" });
          await db.query(
            `INSERT INTO issues (store_id, app_id, fingerprint, kind, title, culprit, stack, count, first_seen, last_seen, first_version, last_version)
             VALUES ($1, $2, $3, $4, $5, $6, $7, 1, $8, $8, $9, $9)
             ON CONFLICT (app_id, fingerprint) DO UPDATE SET
               count = issues.count + 1, last_seen = greatest(issues.last_seen, EXCLUDED.last_seen),
               last_version = coalesce(EXCLUDED.last_version, issues.last_version), stack = coalesce(EXCLUDED.stack, issues.stack),
               kind = CASE WHEN EXCLUDED.kind = 'crash' THEN 'crash' ELSE issues.kind END,
               -- A resolved issue that happens again in a newer version reopens.
               status = CASE WHEN issues.status = 'resolved' THEN 'open' ELSE issues.status END`,
            [a.store_id, a.id, fp.fp, e.type, fp.title, fp.culprit ?? null, e.stack ?? null, at, e.version ?? null],
          );
        }
      }
    });
    if (alerts.size && a.alert_new_issues) alertOwner(ctx, a, [...alerts.values()]);
    for (const { e, at } of rows) {
      live.emit(a.id, { type: e.type, name: e.name, message: e.message?.slice(0, 300), version: e.version, os: e.os, at: at.toISOString() });
    }
    return reply.code(202).send({ accepted: events.length });
  });

  /* ---------- console (app owners and admins) ---------- */
  app.get<{ Params: { slug: string } }>("/api/v1/apps/:slug/telemetry/key", async (req) => {
    const a = await manageableApp(ctx, req, req.params.slug);
    return { key: a.ingest_key };
  });

  app.post<{ Params: { slug: string } }>("/api/v1/apps/:slug/telemetry/key", async (req) => {
    const a = await manageableApp(ctx, req, req.params.slug);
    const key = `kti_${randomBytes(24).toString("base64url")}`;
    await ctx.db.query("UPDATE apps SET ingest_key = $2 WHERE id = $1", [a.id, key]);
    return { key, note: a.ingest_key ? "The previous key stops working now. Ship the new key with your next release." : undefined };
  });

  app.get<{ Params: { slug: string } }>("/api/v1/apps/:slug/telemetry/alerts", async (req) => {
    const a = await manageableApp(ctx, req, req.params.slug);
    return { email: a.alert_new_issues, mailConfigured: !!(await Mailer.of(ctx)) };
  });

  app.put<{ Params: { slug: string } }>("/api/v1/apps/:slug/telemetry/alerts", async (req) => {
    const a = await manageableApp(ctx, req, req.params.slug);
    const { email } = z.object({ email: z.boolean() }).parse(req.body);
    await ctx.db.query("UPDATE apps SET alert_new_issues = $2 WHERE id = $1", [a.id, email]);
    return { email };
  });

  app.get<{ Params: { slug: string }; Querystring: { range?: string } }>("/api/v1/apps/:slug/telemetry/summary", async (req) => {
    const a = await manageableApp(ctx, req, req.params.slug);
    const r = RANGES[req.query.range ?? "24h"] ?? RANGES["24h"]!;
    const since = `now() - interval '${r.interval}'`;
    const totals = await ctx.db.one<Record<string, number>>(
      `SELECT count(*) FILTER (WHERE kind = 'session')::int AS sessions,
              count(*) FILTER (WHERE kind = 'event')::int AS events,
              count(*) FILTER (WHERE kind = 'error')::int AS errors,
              count(*) FILTER (WHERE kind = 'crash')::int AS crashes,
              count(DISTINCT device_id)::int AS users,
              count(DISTINCT session_id) FILTER (WHERE kind = 'crash')::int AS "crashedSessions",
              count(DISTINCT device_id) FILTER (WHERE at > now() - interval '5 minutes')::int AS "activeNow"
         FROM telemetry_events WHERE app_id = $1 AND at > ${since}`,
      [a.id],
    );
    const series = await ctx.db.query(
      `SELECT to_char(b, 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS t,
              count(e.id) FILTER (WHERE e.kind = 'session')::int AS sessions,
              count(e.id) FILTER (WHERE e.kind IN ('error', 'crash'))::int AS errors,
              count(DISTINCT e.device_id)::int AS users
         FROM generate_series(date_trunc('${r.step.split(" ")[1]}', now()) - interval '${r.points - 1} ${r.step.split(" ")[1]}s',
                              date_trunc('${r.step.split(" ")[1]}', now()), interval '${r.step}') b
         LEFT JOIN telemetry_events e ON e.app_id = $1 AND e.at >= b AND e.at < b + interval '${r.step}'
        GROUP BY b ORDER BY b`,
      [a.id],
    );
    const byVersion = await ctx.db.query(
      `SELECT coalesce(version, 'unknown') AS version, count(DISTINCT device_id)::int AS users,
              count(*) FILTER (WHERE kind = 'session')::int AS sessions,
              count(*) FILTER (WHERE kind = 'crash')::int AS crashes
         FROM telemetry_events WHERE app_id = $1 AND at > ${since} GROUP BY 1 ORDER BY users DESC LIMIT 8`,
      [a.id],
    );
    const byOs = await ctx.db.query(
      `SELECT coalesce(os, 'unknown') AS os, count(DISTINCT device_id)::int AS users
         FROM telemetry_events WHERE app_id = $1 AND at > ${since} GROUP BY 1 ORDER BY users DESC`,
      [a.id],
    );
    const topEvents = await ctx.db.query(
      `SELECT name, count(*)::int AS count, count(DISTINCT device_id)::int AS users
         FROM telemetry_events WHERE app_id = $1 AND kind = 'event' AND at > ${since} GROUP BY name ORDER BY count DESC LIMIT 10`,
      [a.id],
    );
    const sessions = totals?.sessions ?? 0;
    return {
      range: req.query.range ?? "24h",
      totals,
      crashFreeSessions: sessions ? Math.max(0, 1 - (totals?.crashedSessions ?? 0) / sessions) : null,
      series,
      byVersion,
      byOs,
      topEvents,
      hasKey: !!a.ingest_key,
    };
  });

  /** How each version is doing: who runs it, and how often it crashes. */
  app.get<{ Params: { slug: string }; Querystring: { range?: string } }>("/api/v1/apps/:slug/telemetry/releases", async (req) => {
    const a = await manageableApp(ctx, req, req.params.slug);
    const range = req.query.range && RANGES[req.query.range] ? req.query.range : "7d";
    const r = RANGES[range]!;
    const rows = await ctx.db.query<{
      version: string; users: number; sessions: number; crashedSessions: number; crashedUsers: number; errors: number; crashes: number; firstSeen: string; lastSeen: string;
    }>(
      `SELECT coalesce(version, 'unknown') AS version,
              count(DISTINCT device_id)::int AS users,
              count(*) FILTER (WHERE kind = 'session')::int AS sessions,
              count(DISTINCT coalesce(session_id, id::text)) FILTER (WHERE kind = 'crash')::int AS "crashedSessions",
              count(DISTINCT device_id) FILTER (WHERE kind = 'crash')::int AS "crashedUsers",
              count(*) FILTER (WHERE kind = 'error')::int AS errors,
              count(*) FILTER (WHERE kind = 'crash')::int AS crashes,
              min(at) AS "firstSeen", max(at) AS "lastSeen"
         FROM telemetry_events WHERE app_id = $1 AND at > now() - interval '${r.interval}'
        GROUP BY 1 ORDER BY min(at) DESC LIMIT 12`,
      [a.id],
    );
    const fresh = await ctx.db.query<{ version: string; n: number }>(
      `SELECT coalesce(first_version, 'unknown') AS version, count(*)::int AS n FROM issues WHERE app_id = $1 AND first_seen > now() - interval '${r.interval}' GROUP BY 1`,
      [a.id],
    );
    const newIssues = new Map(fresh.map((f) => [f.version, f.n]));
    const allUsers = (await ctx.db.one<{ n: number }>(`SELECT count(DISTINCT device_id)::int AS n FROM telemetry_events WHERE app_id = $1 AND at > now() - interval '${r.interval}'`, [a.id]))?.n ?? 0;
    return {
      range,
      items: rows.map((v) => ({
        ...v,
        adoption: allUsers ? v.users / allUsers : 0,
        // Without session events there is nothing to divide by, so say so instead of showing 100%.
        crashFreeSessions: v.sessions ? Math.max(0, 1 - v.crashedSessions / v.sessions) : null,
        crashFreeUsers: v.users ? Math.max(0, 1 - v.crashedUsers / v.users) : null,
        newIssues: newIssues.get(v.version) ?? 0,
      })),
    };
  });

  app.get<{ Params: { slug: string }; Querystring: { status?: string } }>("/api/v1/apps/:slug/issues", async (req) => {
    const a = await manageableApp(ctx, req, req.params.slug);
    const status = ["open", "resolved", "ignored"].includes(req.query.status ?? "") ? req.query.status : "open";
    return {
      items: await ctx.db.query(
        `SELECT i.id, i.kind, i.title, i.culprit, i.status, i.count::int AS count, i.first_seen AS "firstSeen", i.last_seen AS "lastSeen",
                i.first_version AS "firstVersion", i.last_version AS "lastVersion",
                (SELECT count(DISTINCT device_id)::int FROM telemetry_events t WHERE t.app_id = i.app_id AND t.fingerprint = i.fingerprint) AS users
           FROM issues i WHERE i.app_id = $1 AND i.status = $2 ORDER BY i.last_seen DESC LIMIT 100`,
        [a.id, status],
      ),
    };
  });

  app.get<{ Params: { slug: string; id: string } }>("/api/v1/apps/:slug/issues/:id", async (req) => {
    const a = await manageableApp(ctx, req, req.params.slug);
    const issue = await ctx.db.one<{ fingerprint: string }>(
      `SELECT id, kind, title, culprit, stack, status, count::int AS count, fingerprint, first_seen AS "firstSeen", last_seen AS "lastSeen",
              first_version AS "firstVersion", last_version AS "lastVersion" FROM issues WHERE id = $1 AND app_id = $2`,
      [req.params.id, a.id],
    );
    if (!issue) throw new HttpError(404, "Issue not found");
    const recent = await ctx.db.query(
      `SELECT message, version, os, arch, device_id AS "deviceId", props, at FROM telemetry_events
        WHERE app_id = $1 AND fingerprint = $2 ORDER BY at DESC LIMIT 20`,
      [a.id, issue.fingerprint],
    );
    const byVersion = await ctx.db.query(
      `SELECT coalesce(version, 'unknown') AS version, count(*)::int AS count FROM telemetry_events
        WHERE app_id = $1 AND fingerprint = $2 GROUP BY 1 ORDER BY 2 DESC`,
      [a.id, issue.fingerprint],
    );
    return { ...issue, recent, byVersion };
  });

  app.patch<{ Params: { slug: string; id: string } }>("/api/v1/apps/:slug/issues/:id", async (req) => {
    const a = await manageableApp(ctx, req, req.params.slug);
    const { status } = z.object({ status: z.enum(["open", "resolved", "ignored"]) }).parse(req.body);
    const r = await ctx.db.query("UPDATE issues SET status = $3 WHERE id = $1 AND app_id = $2 RETURNING id", [req.params.id, a.id, status]);
    if (!r.length) throw new HttpError(404, "Issue not found");
    return { ok: true };
  });

  /** Server-sent events: every incoming event for this app, as it arrives. */
  app.get<{ Params: { slug: string } }>("/api/v1/apps/:slug/telemetry/live", async (req, reply) => {
    const a = await manageableApp(ctx, req, req.params.slug);
    reply.hijack();
    const res = reply.raw;
    res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive", "x-accel-buffering": "no" });
    res.write(": connected\n\n");
    const send = (e: unknown) => res.write(`data: ${JSON.stringify(e)}\n\n`);
    const ping = setInterval(() => res.write(": ping\n\n"), 20_000);
    live.on(a.id, send);
    req.raw.on("close", () => {
      clearInterval(ping);
      live.off(a.id, send);
    });
  });
}
