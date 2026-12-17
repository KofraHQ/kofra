import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { type Ctx, type CurrentUser, HttpError, requirePermission, requireUser } from "./http.js";
import { Mailer, inBackground } from "./mail.js";
import { safeName } from "./catalogue.js";
import { FileTooLargeError } from "./storage.js";
import { policyOf } from "./store.js";

/*
 * Developer access. Everyone starts as a member (browse, download, review). Someone who wants
 * to publish fills in the application form; an admin approves, which makes them a publisher, or
 * sends it back with a note. Applicants and admins are told by email when email is set up.
 *
 * Admins choose what the form asks in Settings: turn questions on or off, make them required,
 * reword them, or add their own, including a link to the source code or the source as a file.
 */

export const FIELD_TYPES = ["text", "textarea", "url", "email", "select", "multi", "file"] as const;
export type FieldType = (typeof FIELD_TYPES)[number];

export const FormField = z.object({
  id: z.string().regex(/^[a-z][a-zA-Z0-9]{0,31}$/, "Question ids are letters and numbers, starting with a lowercase letter"),
  label: z.string().trim().min(1, "Every question needs a label").max(120),
  type: z.enum(FIELD_TYPES),
  required: z.boolean().default(false),
  enabled: z.boolean().default(true),
  help: z.string().trim().max(300).optional(),
  placeholder: z.string().trim().max(160).optional(),
  options: z.array(z.string().trim().min(1).max(60)).max(20).optional(),
});
export type FormField = z.infer<typeof FormField>;

const PLATFORMS = ["Windows", "macOS", "Linux", "Android", "iOS", "Web", "VS Code", "Browser", "Firmware", "Other"];

/** What a new store asks. "reason" is always asked: it's the summary admins and emails show. */
export const DEFAULT_FORM: FormField[] = [
  { id: "appName", label: "App or tool name", type: "text", required: true, enabled: true, placeholder: "e.g. Fleet Flasher" },
  { id: "reason", label: "What does it do, and who is it for?", type: "textarea", required: true, enabled: true, help: "A few sentences are enough. An admin reads this before deciding.", placeholder: "e.g. It flashes firmware to many boards at once. The production line and the lab use it every day." },
  { id: "team", label: "Team that owns it", type: "text", required: true, enabled: true },
  { id: "platforms", label: "Where does it run?", type: "multi", required: true, enabled: true, options: PLATFORMS },
  { id: "sourceUrl", label: "Source code repository", type: "url", required: true, enabled: true, help: "A link reviewers can open, for example on your Git server.", placeholder: "https://git.example.com/team/app" },
  { id: "sourceArchive", label: "Source code as a file", type: "file", required: false, enabled: false, help: "A .zip or .tar.gz of the source, when there's no repository to link to." },
  { id: "contact", label: "Support contact", type: "email", required: false, enabled: true, help: "Who people should write to about the app. Leave empty to use your own email." },
];

const MAX_FIELDS = 15;
export const FormConfig = z.array(FormField).min(1).max(MAX_FIELDS).superRefine((fields, c) => {
  const ids = new Set<string>();
  for (const f of fields) {
    if (ids.has(f.id)) c.addIssue({ code: "custom", message: `Two questions have the id ${f.id}` });
    ids.add(f.id);
    if ((f.type === "select" || f.type === "multi") && (f.options?.length ?? 0) < 2) c.addIssue({ code: "custom", message: `"${f.label}" needs at least two choices` });
  }
  const reason = fields.find((f) => f.id === "reason");
  if (!reason || reason.type !== "textarea" || !reason.enabled || !reason.required) {
    c.addIssue({ code: "custom", message: "The summary question (what it does and who it's for) is always asked" });
  }
});

export function formOf(settings: Record<string, unknown> | undefined): FormField[] {
  const parsed = FormConfig.safeParse(settings?.publisherForm);
  return parsed.success ? parsed.data : DEFAULT_FORM;
}

const ARCHIVE = /\.(zip|tar|tgz|tar\.gz|tar\.bz2|tar\.xz|7z)$/i;

type StoredAnswer = { id: string; label: string; type: FieldType; value: string | string[] | { name: string; size: number; key: string; sha256: string } };

/** Checks answers against the form and returns them in the form's order, each with its label. */
export function checkAnswers(form: FormField[], given: Record<string, unknown>, files: Record<string, StoredAnswer["value"]>): StoredAnswer[] {
  const out: StoredAnswer[] = [];
  const problems: string[] = [];
  for (const f of form.filter((x) => x.enabled)) {
    let value: StoredAnswer["value"] | undefined;
    const raw = given[f.id];
    if (f.type === "file") value = files[f.id];
    else if (f.type === "multi") {
      const list = (Array.isArray(raw) ? raw : raw == null || raw === "" ? [] : [raw]).map(String);
      if (list.some((v) => !f.options!.includes(v))) problems.push(`Pick "${f.label}" from the list`);
      value = [...new Set(list)];
      if (!value.length) value = undefined;
    } else {
      const text = typeof raw === "string" ? raw.trim() : raw == null ? "" : String(raw).trim();
      const max = f.type === "textarea" ? 2000 : f.type === "url" ? 500 : 200;
      if (text.length > max) problems.push(`"${f.label}" can be at most ${max} characters`);
      if (text && f.type === "url" && !/^https?:\/\/[^\s]+$/i.test(text)) problems.push(`"${f.label}" must be a link starting with https:// or http://`);
      if (text && f.type === "email" && !z.email().safeParse(text).success) problems.push(`"${f.label}" must be an email address`);
      if (text && f.type === "select" && !f.options!.includes(text)) problems.push(`Pick "${f.label}" from the list`);
      if (f.id === "reason" && text && text.length < 10) problems.push("Tell us a little about what you want to publish (at least 10 characters)");
      value = text || undefined;
    }
    if (value === undefined) {
      if (f.required) problems.push(`Answer "${f.label}"`);
      continue;
    }
    out.push({ id: f.id, label: f.label, type: f.type, value });
  }
  if (problems.length) throw new HttpError(422, problems[0]!, problems.length > 1 ? problems.slice(1).join(". ") : undefined);
  return out;
}

/** The answers as the browser sees them: files become a name, a size and a link. */
const publicAnswers = (requestId: string, answers: StoredAnswer[] | null) =>
  (answers ?? []).map((a) => (a.type === "file" && a.value && typeof a.value === "object" && !Array.isArray(a.value)
    ? { ...a, value: { name: a.value.name, size: a.value.size, url: `/api/v1/developer-requests/${requestId}/files/${a.id}` } }
    : a));

const Decision = z.object({ note: z.string().trim().max(1000).optional() });

const REQUEST = `
  SELECT r.id, r.reason, r.answers, r.status, r.decision_note AS "decisionNote", r.created_at AS "createdAt", r.decided_at AS "decidedAt",
         json_build_object('id', u.id, 'name', u.name, 'email', u.email, 'role', u.role, 'username', u.username, 'team', u.team) AS "user",
         (SELECT coalesce(d.name, d.email) FROM users d WHERE d.id = r.decided_by) AS "decidedBy"
    FROM publisher_requests r JOIN users u ON u.id = r.user_id`;

const realEmail = (e: string) => !e.endsWith("@ldap.local");

export function developerRoutes(app: FastifyInstance, ctx: Ctx) {
  const audit = (storeId: string, actor: string, action: string, target: string) =>
    ctx.db.query("INSERT INTO audit_events (store_id, actor_id, source, action, target, details, hash) VALUES ($1, $2, 'web', $3, $4, '{}', md5($4 || now()::text))", [storeId, actor, action, target]);

  type Row = { id: string; status: string; answers: StoredAnswer[] | null } & Record<string, unknown>;
  const shown = (r: Row) => ({ ...r, answers: publicAnswers(r.id, r.answers) });

  /** My latest application, whether I can make one, and the questions it asks. */
  app.get("/api/v1/developer-requests/mine", async (req) => {
    const u = requireUser(req);
    const request = await ctx.db.one<Row>(`${REQUEST} WHERE r.user_id = $1 AND r.status <> 'withdrawn' ORDER BY r.created_at DESC LIMIT 1`, [u.id]);
    const store = (await ctx.store())!;
    const policy = policyOf(store);
    return {
      role: u.role,
      canApply: u.role === "member" && (!request || request.status !== "pending"),
      request: request ? shown(request) : null,
      form: formOf(store.settings).filter((f) => f.enabled),
      maxFileBytes: policy.maxUploadBytes,
    };
  });

  /** The whole form, including questions that are turned off, for the admins' Settings page. */
  app.get("/api/v1/developer-requests/form", async (req) => {
    requireUser(req, "admin");
    const store = (await ctx.store())!;
    return { fields: formOf(store.settings), defaults: DEFAULT_FORM, types: FIELD_TYPES };
  });

  app.put("/api/v1/developer-requests/form", async (req) => {
    requireUser(req, "admin");
    const fields = FormConfig.parse((req.body as { fields?: unknown } | null)?.fields);
    const store = (await ctx.store())!;
    await ctx.db.query("UPDATE stores SET settings = $2 WHERE id = $1", [store.id, { ...store.settings, publisherForm: fields }]);
    ctx.invalidateStore();
    return { fields };
  });

  /**
   * Applies. Send JSON ({ answers: { id: value } }), or multipart with an "answers" field holding
   * that JSON and each file under its question's id. A plain { reason } still works when the
   * form asks for nothing else.
   */
  app.post("/api/v1/developer-requests", async (req, reply) => {
    const u = requireUser(req);
    if (u.via === "token") throw new HttpError(403, "Apply from the store, signed in");
    if (u.role !== "member") throw new HttpError(409, "You already have developer access");
    if (await ctx.db.one("SELECT 1 FROM publisher_requests WHERE user_id = $1 AND status = 'pending'", [u.id])) throw new HttpError(409, "You've already applied. An admin will review it soon.");
    const store = (await ctx.store())!;
    const form = formOf(store.settings);
    const { given, files } = await readApplication(ctx, req, form, policyOf(store).maxUploadBytes);
    const answers = checkAnswers(form, given, files);
    const reason = String(answers.find((a) => a.id === "reason")!.value);

    const row = await ctx.db.one<{ id: string }>("INSERT INTO publisher_requests (store_id, user_id, reason, answers) VALUES ($1, $2, $3, $4) RETURNING id", [u.storeId, u.id, reason, JSON.stringify(answers)]);
    await audit(u.storeId, u.id, "developer.apply", u.email);

    const mailer = await Mailer.of(ctx);
    if (mailer) {
      inBackground((async () => {
        const admins = await ctx.db.query<{ email: string }>("SELECT email FROM users WHERE store_id = $1 AND role = 'admin' AND status = 'active'", [u.storeId]);
        const who = u.name ? `${u.name} (${u.email})` : u.email;
        const lines = answers.filter((a) => a.id !== "reason" && a.type !== "file").map((a) => `${a.label}: ${Array.isArray(a.value) ? a.value.join(", ") : a.value}`);
        const mail = mailer.compose({ heading: "Developer access requested", paragraphs: [`${who} would like to publish apps.`, `Their reason:\n${reason}`, ...(lines.length ? [lines.join("\n")] : [])], button: { label: "Review the request", path: "/console/developers" } });
        await mailer.sendAll(admins.filter((a) => realEmail(a.email)).map((a) => ({ to: a.email, subject: `Developer access requested by ${u.name || u.email}`, ...mail })));
      })());
    }
    return reply.code(201).send({ id: row!.id });
  });

  /** A file attached to an application, for the applicant and the people who review them. */
  app.get<{ Params: { id: string; field: string } }>("/api/v1/developer-requests/:id/files/:field", async (req, reply) => {
    const u = requireUser(req);
    if (!/^[0-9a-f-]{36}$/.test(req.params.id)) throw new HttpError(404, "Not found");
    const r = await ctx.db.one<{ user_id: string; answers: StoredAnswer[] }>("SELECT user_id, answers FROM publisher_requests WHERE id = $1 AND store_id = $2", [req.params.id, u.storeId]);
    if (!r || (r.user_id !== u.id && !reviewer(u))) throw new HttpError(404, "Not found");
    const a = r.answers.find((x) => x.id === req.params.field && x.type === "file");
    const file = a?.value as { name: string; key: string } | undefined;
    if (!file?.key) throw new HttpError(404, "Not found");
    const { stream, size } = await ctx.storage.open(file.key);
    return reply
      .type("application/octet-stream")
      .header("content-length", size)
      .header("content-disposition", `attachment; filename="${file.name.replace(/"/g, "")}"`)
      .header("x-content-type-options", "nosniff")
      .send(stream);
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
    const items = await ctx.db.query<Row>(
      `${REQUEST} WHERE r.store_id = $1 AND ${all ? "r.status <> 'withdrawn'" : "r.status = 'pending'"} ORDER BY (r.status = 'pending') DESC, coalesce(r.decided_at, r.created_at) DESC LIMIT 200`,
      [u.storeId],
    );
    const pending = (await ctx.db.one<{ n: number }>("SELECT count(*)::int AS n FROM publisher_requests WHERE store_id = $1 AND status = 'pending'", [u.storeId]))!.n;
    return { items: (items as Row[]).map(shown), pending };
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

const reviewer = (u: CurrentUser) => u.role === "admin" || (u.permissions ?? []).includes("developers.review");

async function readApplication(ctx: Ctx, req: FastifyRequest, form: FormField[], maxBytes: number) {
  const files: Record<string, StoredAnswer["value"]> = {};
  let given: Record<string, unknown> = {};
  if (!req.isMultipart()) {
    given = ((req.body ?? {}) as { answers?: Record<string, unknown>; reason?: unknown }).answers ?? {};
    const legacy = (req.body ?? {}) as { reason?: unknown };
    if (legacy.reason !== undefined && given.reason === undefined) given = { ...given, reason: legacy.reason };
    return { given, files };
  }
  for await (const part of req.parts()) {
    if (part.type === "field") {
      if (part.fieldname === "answers") {
        try { given = JSON.parse(String(part.value)); } catch { throw new HttpError(422, "The answers couldn't be read"); }
      }
      continue;
    }
    const field = form.find((f) => f.enabled && f.type === "file" && f.id === part.fieldname);
    if (!field || files[field.id]) { part.file.resume(); continue; }
    const name = safeName(part.filename);
    if (!ARCHIVE.test(name)) { part.file.resume(); throw new HttpError(415, `Attach "${field.label}" as a .zip, .tar.gz or .7z file`); }
    try {
      const stored = await ctx.storage.put(part.file, maxBytes);
      if (!stored.size) throw new HttpError(422, `"${field.label}" is empty`);
      files[field.id] = { name, size: stored.size, key: stored.key, sha256: stored.sha256 };
    } catch (err) {
      if (err instanceof FileTooLargeError) throw new HttpError(413, `Files can be at most ${Math.round(maxBytes / 1024 ** 2)} MB`);
      throw err;
    }
  }
  return { given, files };
}
