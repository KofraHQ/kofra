import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { Db } from "./db.js";
import { type Ctx, type CurrentUser, HttpError, can, requirePermission, requireUser } from "./http.js";
import { Mailer, inBackground } from "./mail.js";
import { networkFor, releaseNetwork } from "./netcheck.js";
import { policyOf } from "./store.js";

/*
 * Approval flows. An admin defines flows of ordered stages and assigns them to app types: for example Windows and
 * macOS apps go through Security, then IT. Each stage is approved by the store's reviewers, a team or a custom
 * role, and needs one or more approvals. A flow can ask the publisher questions (vendor, business reason…) that
 * approvers see. Every decision is recorded.
 *
 * Without a flow for an app's type, the store's review setting applies as before: one stage for its reviewers.
 * A release keeps a copy of its flow as it was when submitted, so editing a flow never changes one under way.
 */

export const Approvers = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("reviewers") }),
  z.object({ kind: z.literal("team"), id: z.uuid() }),
  z.object({ kind: z.literal("role"), id: z.uuid() }),
]);
export type Approvers = z.infer<typeof Approvers>;

const Stage = z.object({
  name: z.string().trim().min(1, "Name each stage").max(60),
  approvers: Approvers,
  required: z.number().int().min(1).max(20).default(1),
});
export type Stage = z.infer<typeof Stage>;

const FIELD_KINDS = ["text", "textarea", "url", "select"] as const;
const Field = z.object({
  key: z.string().regex(/^[a-z][a-z0-9_]{0,39}$/, "Use lowercase letters, digits and _ for a question's key"),
  label: z.string().trim().min(1).max(80),
  help: z.string().trim().max(200).default(""),
  kind: z.enum(FIELD_KINDS).default("text"),
  required: z.boolean().default(false),
  options: z.array(z.string().trim().min(1).max(80)).max(30).default([]),
}).refine((f) => f.kind !== "select" || f.options.length >= 2, "A choice question needs at least two options");
export type Field = z.infer<typeof Field>;

const FlowBody = z.object({
  name: z.string().trim().min(1, "Give the flow a name").max(60),
  description: z.string().trim().max(300).default(""),
  appTypes: z.array(z.string().regex(/^[a-z][a-z0-9-]{1,40}$/)).max(50).default([]),
  isDefault: z.boolean().default(false),
  appliesTo: z.enum(["new-apps", "every-release"]).default("new-apps"),
  includeAdmins: z.boolean().default(false),
  adminsOverride: z.boolean().default(true),
  stages: z.array(Stage).min(1, "Add at least one stage").max(10),
  fields: z.array(Field).max(20).default([])
    .refine((list) => new Set(list.map((f) => f.key)).size === list.length, "Two questions have the same key"),
});
export type FlowBody = z.infer<typeof FlowBody>;

/** What a release carries while it waits: its flow as it was when submitted. */
export interface FlowSnapshot {
  id: string | null;
  name: string;
  stages: Stage[];
  fields: Field[];
  adminsOverride: boolean;
}

interface FlowRow {
  id: string; name: string; description: string; app_types: string[]; is_default: boolean;
  applies_to: "new-apps" | "every-release"; include_admins: boolean; admins_override: boolean; stages: Stage[]; fields: Field[];
}

/** The store's own review, used when no flow covers an app's type: one stage for its reviewers. */
export const STORE_REVIEW: FlowSnapshot = {
  id: null,
  name: "Store review",
  stages: [{ name: "Review", approvers: { kind: "reviewers" }, required: 1 }],
  fields: [],
  adminsOverride: true,
};

const snapshotOf = (f: FlowRow): FlowSnapshot => ({ id: f.id, name: f.name, stages: f.stages, fields: f.fields, adminsOverride: f.admins_override });

/**
 * Which flow a new release of this app goes through, or none when it publishes straight away.
 * hasPublished: whether the app already has a published release.
 */
export async function flowForRelease(
  db: Db, store: { id: string; policy: Record<string, unknown> }, appType: string, user: CurrentUser, hasPublished: boolean,
): Promise<FlowSnapshot | undefined> {
  const flows = await db.query<FlowRow>(
    "SELECT * FROM approval_flows WHERE store_id = $1 AND ($2 = ANY(app_types) OR is_default) ORDER BY ($2 = ANY(app_types)) DESC LIMIT 1",
    [store.id, appType],
  );
  const flow = flows[0];
  if (flow) {
    if (user.role === "admin" && !flow.include_admins) return undefined;
    if (flow.applies_to === "new-apps" && hasPublished) return undefined;
    return snapshotOf(flow);
  }
  const mode = policyOf(store as never).reviewMode;
  if (user.role === "admin" || mode === "auto" || (mode === "new-apps" && hasPublished)) return undefined;
  return STORE_REVIEW;
}

/** Checks the publisher's answers against the flow's questions; returns the answers to keep. */
export function checkDetails(flow: FlowSnapshot, raw: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  const missing: string[] = [];
  for (const f of flow.fields) {
    const v = (raw[f.key] ?? "").trim().slice(0, f.kind === "textarea" ? 4000 : 500);
    if (!v) { if (f.required) missing.push(f.label); continue; }
    if (f.kind === "url" && !/^https?:\/\/\S+$/i.test(v)) throw new HttpError(422, `${f.label}: enter an address starting with https://`);
    if (f.kind === "select" && !f.options.includes(v)) throw new HttpError(422, `${f.label}: choose one of the options`);
    out[f.key] = v;
  }
  if (missing.length) throw new HttpError(422, `The "${flow.name}" approval needs these details: ${missing.join(", ")}`, { missing });
  return out;
}

/** Whether this person may decide this stage, and whether only because they are an admin. */
export async function stageAccess(db: Db, user: CurrentUser | undefined, stage: Stage, flow: Pick<FlowSnapshot, "adminsOverride">): Promise<{ ok: boolean; asAdmin: boolean }> {
  if (!user || user.via === "token") return { ok: false, asAdmin: false };
  const a = stage.approvers;
  let own = false;
  if (a.kind === "reviewers") own = can(user, "releases.review");
  else if (a.kind === "team") own = !!(await db.one("SELECT 1 FROM team_members WHERE team_id = $1 AND user_id = $2", [a.id, user.id]));
  else own = !!(await db.one("SELECT 1 FROM user_roles WHERE role_id = $1 AND user_id = $2", [a.id, user.id]));
  if (own) return { ok: true, asAdmin: false };
  if (user.role === "admin" && flow.adminsOverride) return { ok: true, asAdmin: true };
  return { ok: false, asAdmin: false };
}

/** The people who approve a stage, for emails. */
async function approverEmails(db: Db, storeId: string, stage: Stage): Promise<string[]> {
  const a = stage.approvers;
  const sql = a.kind === "team"
    ? "SELECT u.email FROM team_members m JOIN users u ON u.id = m.user_id WHERE m.team_id = $2 AND u.store_id = $1 AND u.status = 'active'"
    : a.kind === "role"
      ? "SELECT u.email FROM user_roles r JOIN users u ON u.id = r.user_id WHERE r.role_id = $2 AND u.store_id = $1 AND u.status = 'active'"
      : `SELECT u.email FROM users u WHERE u.store_id = $1 AND u.status = 'active' AND (u.role = 'admin' OR EXISTS (
           SELECT 1 FROM user_roles ur JOIN roles r ON r.id = ur.role_id WHERE ur.user_id = u.id AND 'releases.review' = ANY(r.permissions)))`;
  return (await db.query<{ email: string }>(sql, a.kind === "reviewers" ? [storeId] : [storeId, a.id])).map((r) => r.email);
}

/** Who approves a stage, in words. */
async function approverLabel(db: Db, a: Approvers): Promise<string> {
  if (a.kind === "reviewers") return "Store reviewers";
  const row = await db.one<{ name: string }>(a.kind === "team" ? "SELECT name FROM teams WHERE id = $1" : "SELECT name FROM roles WHERE id = $1", [a.id]);
  return row ? `${a.kind === "team" ? "Team" : "Role"}: ${row.name}` : `A ${a.kind} that no longer exists (admins can decide)`;
}

/** Whether this person approves anything: a reviewer, or named in a stage of some flow through a team or role. */
export async function isApprover(db: Db, u: CurrentUser): Promise<boolean> {
  if (u.via === "token") return false;
  if (can(u, "releases.review")) return true;
  return !!(await db.one(
    `SELECT 1 FROM approval_flows f, jsonb_array_elements(f.stages) s
      WHERE f.store_id = $1 AND (
        (s->'approvers'->>'kind' = 'team' AND EXISTS (SELECT 1 FROM team_members m WHERE m.team_id::text = s->'approvers'->>'id' AND m.user_id = $2)) OR
        (s->'approvers'->>'kind' = 'role' AND EXISTS (SELECT 1 FROM user_roles r WHERE r.role_id::text = s->'approvers'->>'id' AND r.user_id = $2)))
      LIMIT 1`,
    [u.storeId, u.id],
  ));
}

interface Pending {
  id: string; version: string; app_name: string; slug: string; flow: FlowSnapshot; stage: number; created_by: string | null;
}

/** Emails the approvers of the stage a release has reached. Fire and forget. */
export function notifyStage(ctx: Ctx, storeId: string, r: Pending) {
  inBackground((async () => {
    const mailer = await Mailer.of(ctx);
    const stage = r.flow.stages[r.stage];
    if (!mailer || !stage) return;
    const to = await approverEmails(ctx.db, storeId, stage);
    const step = r.flow.stages.length > 1 ? ` (step ${r.stage + 1} of ${r.flow.stages.length}: ${stage.name})` : "";
    const body = mailer.compose({
      heading: `${r.app_name} ${r.version} is waiting for your approval`,
      paragraphs: [`${r.flow.name}${step}. Check the files and the details the publisher gave, then approve it or send it back.`],
      button: { label: "Open the review queue", path: "/console/review" },
    });
    await mailer.sendAll(to.map((email) => ({ to: email, subject: `Approval needed: ${r.app_name} ${r.version}`, ...body })));
  })());
}

function notifyPublisher(ctx: Ctx, r: Pending, published: boolean, note?: string | null) {
  inBackground((async () => {
    const mailer = await Mailer.of(ctx);
    if (!mailer || !r.created_by) return;
    const who = await ctx.db.one<{ email: string }>("SELECT email FROM users WHERE id = $1 AND status = 'active'", [r.created_by]);
    if (!who) return;
    await mailer.trySend({
      to: who.email,
      subject: published ? `${r.app_name} ${r.version} is published` : `${r.app_name} ${r.version} was sent back`,
      ...mailer.compose(published
        ? { heading: `${r.app_name} ${r.version} is published`, paragraphs: ["It passed every approval step and is in the store now."], button: { label: "Open the app", path: `/apps/${r.slug}` } }
        : { heading: `${r.app_name} ${r.version} was sent back`, paragraphs: [note ? `The reason given: ${note}` : "No reason was given.", "Fix it and upload a new version."], button: { label: "Manage the app", path: `/manage/${r.slug}` } }),
    });
  })());
}

const DecideBody = z.object({ comment: z.string().trim().max(1000).optional(), note: z.string().trim().max(1000).optional() });

/**
 * Records a decision on a release's current stage. Approving the last approval a stage needs moves it on; the last
 * stage publishes it. Sending back at any stage rejects it.
 */
export async function decide(ctx: Ctx, user: CurrentUser, releaseId: string, decision: "approved" | "rejected", comment: string | undefined) {
  if (decision === "rejected" && !comment) throw new HttpError(422, "Say why you're sending it back");
  const result = await ctx.db.tx(async (db) => {
    const r = await db.one<Pending & { state: string; store_id: string }>(
      `SELECT r.id, r.version, r.state, r.store_id, r.created_by, a.slug, l.title AS app_name,
              coalesce(r.approval_flow, $3::jsonb) AS flow, coalesce(r.approval_stage, 0) AS stage
         FROM releases r JOIN apps a ON a.id = r.app_id JOIN listings l ON l.app_id = a.id AND l.locale = 'en'
        WHERE r.id = $1 AND r.store_id = $2 FOR UPDATE OF r`,
      [releaseId, user.storeId, JSON.stringify(STORE_REVIEW)],
    );
    if (!r) throw new HttpError(404, "Release not found");
    if (r.state !== "in_review") throw new HttpError(409, "This release isn't waiting for approval any more");
    const stage = r.flow.stages[r.stage];
    if (!stage) throw new HttpError(409, "This release's approval flow is broken; ask an admin");
    const access = await stageAccess(db, user, stage, r.flow);
    if (!access.ok) throw new HttpError(403, `The "${stage.name}" step is for ${await approverLabel(db, stage.approvers)}`);
    if (decision === "approved" && r.created_by === user.id) throw new HttpError(403, "You can't approve your own release");
    // Approvers decide with the network check in front of them, so they wait for it. A failed check doesn't block.
    const network = await releaseNetwork(ctx, db, r.id);
    if (decision === "approved" && network.checking) throw new HttpError(409, "Kofra is still checking which internet addresses these files contact. Try again in a minute.");
    if (decision === "approved" && await db.one("SELECT 1 FROM release_approvals WHERE release_id = $1 AND stage_index = $2 AND user_id = $3 AND decision = 'approved'", [r.id, r.stage, user.id])) {
      throw new HttpError(409, "You've already approved this step");
    }
    await db.query(
      `INSERT INTO release_approvals (store_id, release_id, stage_index, stage_name, user_id, user_name, as_admin, decision, comment)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [r.store_id, r.id, r.stage, stage.name, user.id, user.name || user.email, access.asAdmin, decision, comment || null],
    );
    let state = "in_review";
    let next = r.stage;
    if (decision === "rejected") {
      state = "rejected";
      await db.query("UPDATE releases SET state = 'rejected', reviewed_by = $2, review_note = $3 WHERE id = $1", [r.id, user.id, comment]);
    } else {
      const got = (await db.one<{ n: number }>(
        "SELECT count(DISTINCT user_id)::int AS n FROM release_approvals WHERE release_id = $1 AND stage_index = $2 AND decision = 'approved'", [r.id, r.stage],
      ))!.n;
      if (got >= stage.required) {
        next = r.stage + 1;
        if (next >= r.flow.stages.length) {
          state = "published";
          await db.query("UPDATE releases SET state = 'published', reviewed_by = $2, published_at = now(), approval_stage = $3 WHERE id = $1", [r.id, user.id, next]);
        } else {
          await db.query("UPDATE releases SET approval_stage = $2 WHERE id = $1", [r.id, next]);
        }
      }
    }
    await db.query(
      "INSERT INTO audit_events (store_id, actor_id, source, action, target, details, hash) VALUES ($1, $2, 'web', $3, $4, $5, md5($4 || now()::text))",
      [r.store_id, user.id, decision === "approved" ? "release.approve" : "release.reject", `${r.slug}@${r.version}`,
        { stage: stage.name, flow: r.flow.name, asAdmin: access.asAdmin, comment: comment || undefined, state,
          ...(network.unlisted.length ? { unlistedHosts: network.unlisted.slice(0, 50) } : {}) }],
    );
    return { r, state, next };
  });
  const { r, state, next } = result;
  if (state === "published") notifyPublisher(ctx, r, true);
  else if (state === "rejected") notifyPublisher(ctx, r, false, comment);
  else if (next !== r.stage) notifyStage(ctx, user.storeId, { ...r, stage: next });
  return { ok: true, state, stage: next, stages: r.flow.stages.length };
}

/** The decisions on a release, oldest first. */
async function history(db: Db, releaseId: string) {
  return db.query(
    `SELECT stage_index AS "stageIndex", stage_name AS "stageName", user_name AS "by", as_admin AS "asAdmin", decision, comment, created_at AS "at"
       FROM release_approvals WHERE release_id = $1 ORDER BY created_at`,
    [releaseId],
  );
}

/** Releases waiting at a stage this person can decide (admins and reviewers see every waiting release). */
export async function approvalQueue(ctx: Ctx, user: CurrentUser) {
  const rows = await ctx.db.query<Pending & { channel: string; notes: string | null; source: string; created_at: string; type: string; created_by_name: string | null; details: Record<string, string> | null; files: unknown; first_release: boolean }>(
    `SELECT r.id, r.version, r.channel, r.notes, r.source, r.created_at, r.created_by, r.details,
            a.slug, a.type, l.title AS app_name, coalesce(u.name, u.email) AS created_by_name,
            coalesce(r.approval_flow, $2::jsonb) AS flow, coalesce(r.approval_stage, 0) AS stage,
            (SELECT json_agg(json_build_object('id', f.id, 'fileName', f.file_name, 'os', f.os, 'arch', f.arch, 'size', f.size, 'sha256', f.sha256))
               FROM artifacts f WHERE f.release_id = r.id) AS files,
            NOT EXISTS (SELECT 1 FROM releases p WHERE p.app_id = a.id AND p.state = 'published') AS first_release
       FROM releases r JOIN apps a ON a.id = r.app_id JOIN listings l ON l.app_id = a.id AND l.locale = 'en'
       LEFT JOIN users u ON u.id = r.created_by
      WHERE r.store_id = $1 AND r.state = 'in_review' ORDER BY r.created_at`,
    [user.storeId, JSON.stringify(STORE_REVIEW)],
  );
  const seeAll = can(user, "releases.review");
  const network = await networkFor(ctx, rows.flatMap((r) => ((r.files ?? []) as Array<{ id: string }>).map((f) => f.id)));
  const { scanSummaries } = await import("./scan.js");
  const scans = await scanSummaries(ctx, rows.map((r) => r.id));
  const items = [];
  for (const r of rows) {
    const stage = r.flow.stages[r.stage];
    const access = stage ? await stageAccess(ctx.db, user, stage, r.flow) : { ok: false, asAdmin: false };
    if (!seeAll && !access.ok) continue;
    const decisions = await history(ctx.db, r.id);
    items.push({
      id: r.id, version: r.version, channel: r.channel, notes: r.notes, source: r.source, createdAt: r.created_at,
      slug: r.slug, type: r.type, name: r.app_name, createdBy: r.created_by_name, firstRelease: r.first_release,
      files: ((r.files ?? []) as Array<{ id: string }>).map((f) => ({ ...f, network: network.get(f.id) ?? null })),
      flow: { name: r.flow.name, stages: await Promise.all(r.flow.stages.map(async (s) => ({ name: s.name, required: s.required, approvers: await approverLabel(ctx.db, s.approvers) }))) },
      stage: r.stage,
      details: r.flow.fields.filter((f) => r.details?.[f.key]).map((f) => ({ label: f.label, kind: f.kind, value: r.details![f.key] })),
      decisions,
      approvedHere: decisions.filter((d) => (d as { stageIndex: number; decision: string }).stageIndex === r.stage && (d as { decision: string }).decision === "approved").length,
      canDecide: access.ok,
      asAdmin: access.asAdmin,
      ownRelease: r.created_by === user.id,
      scan: scans.get(r.id) ?? null,
    });
  }
  return items;
}

export function approvalRoutes(app: FastifyInstance, ctx: Ctx) {
  const dupe = (err: unknown) => {
    const m = String((err as Error).message);
    if (m.includes("approval_flows_name")) throw new HttpError(409, "A flow with that name already exists");
    if (m.includes("approval_flows_default")) throw new HttpError(409, "Another flow is already the default");
    throw err;
  };

  /** A type belongs to one flow; teams and roles named as approvers must exist. */
  async function check(storeId: string, body: FlowBody, id?: string) {
    if (body.appTypes.length) {
      const taken = await ctx.db.query<{ name: string; t: string }>(
        "SELECT name, t FROM approval_flows, unnest(app_types) t WHERE store_id = $1 AND t = ANY($2) AND ($3::uuid IS NULL OR id <> $3)",
        [storeId, body.appTypes, id ?? null],
      );
      if (taken.length) throw new HttpError(409, `${taken.map((x) => x.t).join(", ")} already ${taken.length > 1 ? "go" : "goes"} through "${taken[0]!.name}"`);
    }
    for (const s of body.stages) {
      if (s.approvers.kind === "reviewers") continue;
      const table = s.approvers.kind === "team" ? "teams" : "roles";
      if (!(await ctx.db.one(`SELECT 1 FROM ${table} WHERE id = $1 AND store_id = $2`, [s.approvers.id, storeId]))) throw new HttpError(422, `Stage "${s.name}": that ${s.approvers.kind} doesn't exist`);
    }
  }
  const out = (f: FlowRow) => ({
    id: f.id, name: f.name, description: f.description, appTypes: f.app_types, isDefault: f.is_default, appliesTo: f.applies_to,
    includeAdmins: f.include_admins, adminsOverride: f.admins_override, stages: f.stages, fields: f.fields,
  });
  const audit = (storeId: string, actorId: string, action: string, target: string, details: object) =>
    ctx.db.query(
      "INSERT INTO audit_events (store_id, actor_id, source, action, target, details, hash) VALUES ($1, $2, 'web', $3, $4, $5, md5($4 || now()::text))",
      [storeId, actorId, action, target, details],
    );

  app.get("/api/v1/approval-flows", async (req) => {
    const u = requireUser(req, "admin");
    const rows = await ctx.db.query<FlowRow>("SELECT * FROM approval_flows WHERE store_id = $1 ORDER BY is_default, lower(name)", [u.storeId]);
    const waiting = await ctx.db.query<{ id: string; n: number }>(
      "SELECT approval_flow->>'id' AS id, count(*)::int AS n FROM releases WHERE store_id = $1 AND state = 'in_review' GROUP BY 1", [u.storeId]);
    return { items: rows.map((f) => ({ ...out(f), waiting: waiting.find((w) => w.id === f.id)?.n ?? 0 })), reviewMode: policyOf((await ctx.store())!).reviewMode };
  });

  app.post("/api/v1/approval-flows", async (req, reply) => {
    const u = requireUser(req, "admin");
    const body = FlowBody.parse(req.body);
    await check(u.storeId, body);
    const row = await ctx.db.one<FlowRow>(
      `INSERT INTO approval_flows (store_id, name, description, app_types, is_default, applies_to, include_admins, admins_override, stages, fields)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING *`,
      [u.storeId, body.name, body.description, body.appTypes, body.isDefault, body.appliesTo, body.includeAdmins, body.adminsOverride, JSON.stringify(body.stages), JSON.stringify(body.fields)],
    ).catch(dupe);
    await audit(u.storeId, u.id, "flow.create", body.name, { appTypes: body.appTypes, stages: body.stages.map((s) => s.name) });
    return reply.code(201).send(out(row!));
  });

  app.put<{ Params: { id: string } }>("/api/v1/approval-flows/:id", async (req) => {
    const u = requireUser(req, "admin");
    const body = FlowBody.parse(req.body);
    await check(u.storeId, body, req.params.id);
    const row = await ctx.db.one<FlowRow>(
      `UPDATE approval_flows SET name = $3, description = $4, app_types = $5, is_default = $6, applies_to = $7, include_admins = $8,
              admins_override = $9, stages = $10, fields = $11, updated_at = now()
        WHERE id = $1 AND store_id = $2 RETURNING *`,
      [req.params.id, u.storeId, body.name, body.description, body.appTypes, body.isDefault, body.appliesTo, body.includeAdmins, body.adminsOverride, JSON.stringify(body.stages), JSON.stringify(body.fields)],
    ).catch(dupe);
    if (!row) throw new HttpError(404, "Flow not found");
    await audit(u.storeId, u.id, "flow.update", body.name, { appTypes: body.appTypes, stages: body.stages.map((s) => s.name) });
    return out(row);
  });

  app.delete<{ Params: { id: string } }>("/api/v1/approval-flows/:id", async (req) => {
    const u = requireUser(req, "admin");
    // Releases already waiting keep their copy of the flow and finish it.
    const row = await ctx.db.one<{ name: string }>("DELETE FROM approval_flows WHERE id = $1 AND store_id = $2 RETURNING name", [req.params.id, u.storeId]);
    if (!row) throw new HttpError(404, "Flow not found");
    await audit(u.storeId, u.id, "flow.delete", row.name, {});
    return { ok: true };
  });

  /** For the publish form: whether the next release of an app needs approval, through which flow, and its questions. */
  app.get<{ Querystring: { type?: string; slug?: string } }>("/api/v1/approval-flows/preview", async (req) => {
    const u = requireUser(req, "publisher");
    const store = (await ctx.store())!;
    let type = req.query.type ?? "";
    let hasPublished = false;
    if (req.query.slug) {
      const a = await ctx.db.one<{ id: string; type: string }>("SELECT id, type FROM apps WHERE store_id = $1 AND slug = $2", [store.id, req.query.slug]);
      if (!a) throw new HttpError(404, "App not found");
      type = a.type;
      hasPublished = !!(await ctx.db.one("SELECT 1 FROM releases WHERE app_id = $1 AND state = 'published'", [a.id]));
    }
    const flow = await flowForRelease(ctx.db, store, type, u, hasPublished);
    if (!flow) return { review: false };
    return {
      review: true,
      flow: { name: flow.name, stages: await Promise.all(flow.stages.map(async (s) => ({ name: s.name, required: s.required, approvers: await approverLabel(ctx.db, s.approvers) }))), fields: flow.fields },
    };
  });

  app.get("/api/v1/approvals", async (req) => {
    const u = requireUser(req);
    if (u.via === "token") throw new HttpError(403, "API tokens can't be used for this. Sign in instead.");
    // Admins can add an address to the allowed list from the queue, so they get the list to add to.
    return { items: await approvalQueue(ctx, u), ...(u.role === "admin" ? { allowedHosts: policyOf((await ctx.store())!).allowedHosts } : {}) };
  });

  /** How many releases wait for this person, and whether they approve anything at all (for the sidebar). */
  app.get("/api/v1/approvals/summary", async (req) => {
    const u = requireUser(req);
    const items = u.via === "token" ? [] : await approvalQueue(ctx, u);
    return { waiting: items.filter((i) => i.canDecide && !i.ownRelease).length, approver: items.length > 0 || await isApprover(ctx.db, u) };
  });

  app.post<{ Params: { id: string } }>("/api/v1/releases/:id/approve", async (req) => {
    const u = requireUser(req);
    const body = DecideBody.parse(req.body ?? {});
    return decide(ctx, u, req.params.id, "approved", body.comment ?? body.note);
  });

  app.post<{ Params: { id: string } }>("/api/v1/releases/:id/reject", async (req) => {
    const u = requireUser(req);
    const body = DecideBody.parse(req.body ?? {});
    return decide(ctx, u, req.params.id, "rejected", body.note ?? body.comment);
  });

  /** A release's approval record: its flow, where it is, the publisher's answers and every decision. */
  app.get<{ Params: { id: string } }>("/api/v1/releases/:id/approvals", async (req) => {
    const u = requireUser(req);
    const r = await ctx.db.one<{ id: string; state: string; owner_id: string | null; flow: FlowSnapshot | null; stage: number | null; details: Record<string, string> | null; review_note: string | null }>(
      `SELECT r.id, r.state, a.owner_id, r.approval_flow AS flow, r.approval_stage AS stage, r.details, r.review_note
         FROM releases r JOIN apps a ON a.id = r.app_id WHERE r.id = $1 AND r.store_id = $2`,
      [req.params.id, u.storeId],
    );
    if (!r) throw new HttpError(404, "Release not found");
    const flow = r.flow ?? (r.state === "in_review" ? STORE_REVIEW : null);
    const allowed = u.id === r.owner_id || can(u, "releases.review") || can(u, "apps.manage")
      || (flow && (await Promise.all(flow.stages.map((s) => stageAccess(ctx.db, u, s, { adminsOverride: false })))).some((x) => x.ok));
    if (!allowed) throw new HttpError(404, "Release not found");
    return {
      state: r.state,
      note: r.review_note,
      flow: flow ? { name: flow.name, stages: await Promise.all(flow.stages.map(async (s) => ({ name: s.name, required: s.required, approvers: await approverLabel(ctx.db, s.approvers) }))) } : null,
      stage: r.stage ?? 0,
      details: flow ? flow.fields.filter((f) => r.details?.[f.key]).map((f) => ({ label: f.label, kind: f.kind, value: r.details![f.key] })) : [],
      decisions: await history(ctx.db, r.id),
    };
  });

  /** Withdrawing a published release: its own responsibility. */
  app.post<{ Params: { id: string } }>("/api/v1/releases/:id/yank", async (req) => {
    const u = requirePermission(req, "releases.withdraw");
    const r = await ctx.db.one<{ id: string }>(
      "UPDATE releases SET state = 'yanked', reviewed_by = $2 WHERE id = $1 AND store_id = $3 AND state = ANY($4) RETURNING id",
      [req.params.id, u.id, u.storeId, ["published", "deprecated"]],
    );
    if (!r) throw new HttpError(409, "Only releases that are published or deprecated can be withdrawn");
    return { ok: true, state: "yanked" };
  });
}
