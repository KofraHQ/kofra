import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { type Ctx, HttpError, requireUser } from "./http.js";

/*
 * AI assistant over any OpenAI-compatible chat completions endpoint (OpenAI, Azure OpenAI,
 * Ollama, vLLM, LM Studio, llama.cpp server...). It only drafts: people review everything
 * before it is saved.
 */

export interface AiSettings {
  baseUrl: string;
  model: string;
  visionModel?: string;
  apiKeySealed?: string;
}

type Part = { type: "text"; text: string } | { type: "image_url"; image_url: { url: string } };
interface Message {
  role: "system" | "user" | "assistant";
  content: string | Part[];
}

export class AiClient {
  constructor(private readonly s: AiSettings, private readonly apiKey?: string, private readonly timeoutMs = 60_000) {}

  async chat(messages: Message[], opts: { vision?: boolean; maxTokens?: number; temperature?: number } = {}): Promise<string> {
    const url = `${this.s.baseUrl.replace(/\/+$/, "")}/chat/completions`;
    const res = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json", ...(this.apiKey ? { authorization: `Bearer ${this.apiKey}` } : {}) },
      body: JSON.stringify({
        model: opts.vision ? this.s.visionModel || this.s.model : this.s.model,
        messages,
        temperature: opts.temperature ?? 0.4,
        max_tokens: opts.maxTokens ?? 900,
      }),
      signal: AbortSignal.timeout(this.timeoutMs),
    });
    const text = await res.text();
    if (!res.ok) throw new HttpError(502, `The AI endpoint returned ${res.status}`, text.slice(0, 400));
    let data: { choices?: Array<{ message?: { content?: string } }> };
    try {
      data = JSON.parse(text);
    } catch {
      throw new HttpError(502, "The AI endpoint did not return JSON");
    }
    const content = data.choices?.[0]?.message?.content;
    if (typeof content !== "string") throw new HttpError(502, "The AI endpoint returned no message");
    return content.replace(/<think>[\s\S]*?<\/think>/g, "").trim();
  }

  /** Asks for JSON and parses the first object in the reply, which tolerates chatty models. */
  async json<T>(schema: z.ZodType<T>, messages: Message[], opts?: Parameters<AiClient["chat"]>[1]): Promise<T> {
    const reply = await this.chat(messages, opts);
    const start = reply.indexOf("{");
    const end = reply.lastIndexOf("}");
    if (start < 0 || end < start) throw new HttpError(502, "The AI reply wasn't in the expected format. Try again.");
    try {
      return schema.parse(JSON.parse(reply.slice(start, end + 1)));
    } catch {
      throw new HttpError(502, "The AI reply wasn't in the expected format. Try again.");
    }
  }
}

export function aiSettingsOf(settings: Record<string, unknown>): AiSettings | undefined {
  const ai = settings.ai as AiSettings | undefined;
  return ai?.baseUrl && ai.model ? ai : undefined;
}

export async function aiClient(ctx: Ctx): Promise<AiClient | undefined> {
  const store = await ctx.store();
  const s = store && aiSettingsOf(store.settings);
  if (!s) return undefined;
  return new AiClient(s, s.apiKeySealed ? ctx.secrets.decrypt(s.apiKeySealed) : undefined);
}

async function requireAi(ctx: Ctx): Promise<AiClient> {
  const ai = await aiClient(ctx);
  if (!ai) throw new HttpError(409, "The AI assistant isn't connected. An admin can connect it in Settings.");
  return ai;
}

const SYSTEM = `You help people publish software in an internal app store. Write plainly and concretely for the people who will install the app. No marketing language, no exclamation marks, no emoji. Never invent features that the input doesn't support.`;

const Settings = z.object({
  baseUrl: z.url().max(300),
  model: z.string().trim().min(1).max(120),
  visionModel: z.string().trim().max(120).optional().or(z.literal("").transform(() => undefined)),
  apiKey: z.string().max(400).optional(),
});
const ListingInput = z.object({
  name: z.string().trim().min(1).max(80),
  type: z.string().max(40),
  summary: z.string().max(400).optional(),
  description: z.string().max(10_000).optional(),
  notes: z.string().max(4000).optional(),
  fileNames: z.array(z.string().max(200)).max(20).optional(),
});
const ListingOut = z.object({
  summary: z.string().max(200),
  description: z.string().max(6000),
  category: z.string().max(40).optional(),
});
const NotesInput = z.object({
  name: z.string().max(80),
  version: z.string().max(64),
  changes: z.string().min(1).max(12_000),
  previous: z.string().max(4000).optional(),
});
const InsightsOut = z.object({
  headline: z.string().max(300),
  insights: z.array(z.object({
    title: z.string().max(160),
    detail: z.string().max(800),
    kind: z.enum(["opportunity", "risk", "info"]).catch("info"),
    action: z.string().max(200).optional(),
  })).max(8),
});

export function aiRoutes(app: FastifyInstance, ctx: Ctx) {
  app.get("/api/v1/ai/status", async (req) => {
    requireUser(req);
    const store = await ctx.store();
    const s = store && aiSettingsOf(store.settings);
    return { enabled: !!s, model: s?.model ?? null, vision: !!s };
  });

  app.get("/api/v1/ai/settings", async (req) => {
    requireUser(req, "admin");
    const s = aiSettingsOf((await ctx.store())!.settings);
    return s ? { baseUrl: s.baseUrl, model: s.model, visionModel: s.visionModel ?? "", hasApiKey: !!s.apiKeySealed } : null;
  });

  app.put("/api/v1/ai/settings", async (req) => {
    requireUser(req, "admin");
    const body = Settings.parse(req.body);
    const store = (await ctx.store())!;
    const previous = aiSettingsOf(store.settings);
    // An omitted key keeps the saved one; an empty string removes it.
    const sealed = body.apiKey === undefined ? previous?.apiKeySealed : body.apiKey ? ctx.secrets.encrypt(body.apiKey) : undefined;
    const next: AiSettings = { baseUrl: body.baseUrl, model: body.model, visionModel: body.visionModel, apiKeySealed: sealed };
    await ctx.db.query("UPDATE stores SET settings = $2 WHERE id = $1", [store.id, { ...store.settings, ai: next }]);
    ctx.invalidateStore();
    return { ok: true };
  });

  app.delete("/api/v1/ai/settings", async (req) => {
    requireUser(req, "admin");
    const store = (await ctx.store())!;
    const { ai: _ai, ...rest } = store.settings as Record<string, unknown>;
    await ctx.db.query("UPDATE stores SET settings = $2 WHERE id = $1", [store.id, rest]);
    ctx.invalidateStore();
    return { ok: true };
  });

  /** Checks an endpoint before (or after) saving it. */
  app.post("/api/v1/ai/test", async (req) => {
    requireUser(req, "admin");
    const body = Settings.partial().parse(req.body ?? {});
    const saved = aiSettingsOf((await ctx.store())!.settings);
    const s = body.baseUrl && body.model ? { baseUrl: body.baseUrl, model: body.model, visionModel: body.visionModel } : saved;
    if (!s) throw new HttpError(422, "Enter the endpoint address and model");
    const key = body.apiKey ?? (saved?.apiKeySealed ? ctx.secrets.decrypt(saved.apiKeySealed) : undefined);
    const started = Date.now();
    const reply = await new AiClient(s, key, 30_000).chat([{ role: "user", content: "Reply with the single word: ready" }], { maxTokens: 10, temperature: 0 });
    return { ok: true, reply: reply.slice(0, 80), ms: Date.now() - started };
  });

  app.post("/api/v1/ai/listing", async (req) => {
    requireUser(req, "publisher");
    const ai = await requireAi(ctx);
    const i = ListingInput.parse(req.body);
    return ai.json(ListingOut, [
      { role: "system", content: SYSTEM },
      {
        role: "user",
        content: `Draft a store listing as JSON: {"summary": one sentence under 140 characters, "description": 2-4 short paragraphs separated by blank lines covering what it does, who it's for and what's needed before installing, "category": one or two words}.

App name: ${i.name}
Type: ${i.type}
${i.summary ? `Publisher's summary: ${i.summary}\n` : ""}${i.description ? `Publisher's notes or current description:\n${i.description}\n` : ""}${i.notes ? `Release notes:\n${i.notes}\n` : ""}${i.fileNames?.length ? `Files: ${i.fileNames.join(", ")}\n` : ""}`,
      },
    ]);
  });

  app.post("/api/v1/ai/release-notes", async (req) => {
    requireUser(req, "publisher");
    const ai = await requireAi(ctx);
    const i = NotesInput.parse(req.body);
    const out = await ai.json(z.object({ notes: z.string().max(4000) }), [
      { role: "system", content: SYSTEM },
      {
        role: "user",
        content: `Turn these changes into release notes for people installing ${i.name} ${i.version}. Short bullet lines starting with "- ", most noticeable changes first, skip internal refactoring and version bumps. Reply as JSON {"notes": "..."}.

Changes:
${i.changes}`,
      },
    ]);
    return out;
  });

  app.post<{ Params: { slug: string; id: string } }>("/api/v1/apps/:slug/screenshots/:id/describe", async (req) => {
    const u = requireUser(req, "publisher");
    const ai = await requireAi(ctx);
    const shot = await ctx.db.one<{ storage_key: string; content_type: string; owner_id: string | null; title: string }>(
      `SELECT s.storage_key, s.content_type, a.owner_id, l.title FROM screenshots s JOIN apps a ON a.id = s.app_id
         JOIN listings l ON l.app_id = a.id AND l.locale = 'en' WHERE s.id = $1 AND a.slug = $2`,
      [req.params.id, req.params.slug],
    );
    if (!shot) throw new HttpError(404, "Screenshot not found");
    if (u.role !== "admin" && u.id !== shot.owner_id) throw new HttpError(403, "Only the app's owner or an admin can change it");
    const { stream } = await ctx.storage.open(shot.storage_key);
    const chunks: Buffer[] = [];
    for await (const c of stream) chunks.push(c as Buffer);
    const dataUrl = `data:${shot.content_type};base64,${Buffer.concat(chunks).toString("base64")}`;
    const out = await ai.json(z.object({ alt: z.string().max(300) }), [
      { role: "system", content: SYSTEM },
      {
        role: "user",
        content: [
          { type: "text", text: `This is a screenshot of "${shot.title}". Write alt text for people using screen readers: one sentence, under 200 characters, describing what the screen shows and what it's for. Don't start with "Screenshot of". Reply as JSON {"alt": "..."}.` },
          { type: "image_url", image_url: { url: dataUrl } },
        ],
      },
    ], { vision: true, maxTokens: 200 });
    await ctx.db.query("UPDATE screenshots SET caption = $2 WHERE id = $1", [req.params.id, out.alt]);
    return { caption: out.alt };
  });

  app.get("/api/v1/ai/insights", async (req) => {
    const u = requireUser(req, "admin");
    const ai = await requireAi(ctx);
    const facts = await storeFacts(ctx, u.storeId);
    const out = await ai.json(InsightsOut, [
      { role: "system", content: `You analyse an internal app store for its administrator. Be specific: name apps and numbers from the data. Only state what the data supports. ${SYSTEM}` },
      {
        role: "user",
        content: `Here is this store's data for the last 30 days as JSON. Give the admin 3-6 insights: what's growing or declining, apps with poor ratings or many crashes, listings that need work, platform gaps, and review backlog. Reply as JSON {"headline": one sentence, "insights": [{"title", "detail", "kind": "opportunity"|"risk"|"info", "action": short next step}]}.

${JSON.stringify(facts)}`,
      },
    ], { maxTokens: 1400, temperature: 0.3 });
    return { ...out, generatedAt: new Date().toISOString() };
  });
}

/** The numbers the insights are based on; also useful without AI. */
export async function storeFacts(ctx: Ctx, storeId: string) {
  const apps = await ctx.db.query(
    `SELECT l.title AS name, a.type,
            (SELECT count(*)::int FROM downloads d WHERE d.app_id = a.id AND d.at > now() - interval '30 days') AS "installs30d",
            (SELECT count(*)::int FROM downloads d WHERE d.app_id = a.id AND d.at BETWEEN now() - interval '60 days' AND now() - interval '30 days') AS "installsPrev30d",
            (SELECT round(avg(rating)::numeric, 2)::float FROM reviews v WHERE v.app_id = a.id) AS rating,
            (SELECT count(*)::int FROM reviews v WHERE v.app_id = a.id) AS ratings,
            (SELECT count(*)::int FROM screenshots s WHERE s.app_id = a.id) AS screenshots,
            length(l.description) AS "descriptionLength",
            (SELECT array_agg(DISTINCT f.os) FROM artifacts f JOIN releases r ON r.id = f.release_id WHERE r.app_id = a.id AND r.state = 'published') AS platforms,
            (SELECT count(*)::int FROM issues i WHERE i.app_id = a.id AND i.status = 'open') AS "openIssues",
            (SELECT count(*)::int FROM telemetry_events t WHERE t.app_id = a.id AND t.kind = 'crash' AND t.at > now() - interval '30 days') AS "crashes30d"
       FROM apps a JOIN listings l ON l.app_id = a.id AND l.locale = 'en'
      WHERE a.store_id = $1 AND a.archived_at IS NULL ORDER BY "installs30d" DESC LIMIT 40`,
    [storeId],
  );
  const lowReviews = await ctx.db.query(
    `SELECT l.title AS app, v.rating, left(v.body, 300) AS text FROM reviews v JOIN listings l ON l.app_id = v.app_id AND l.locale = 'en'
      WHERE v.store_id = $1 AND v.rating <= 3 AND v.body <> '' ORDER BY v.updated_at DESC LIMIT 10`,
    [storeId],
  );
  const totals = await ctx.db.one(
    `SELECT (SELECT count(*)::int FROM releases WHERE store_id = $1 AND state = 'in_review') AS "pendingReview",
            (SELECT count(*)::int FROM users WHERE store_id = $1 AND status = 'active') AS people,
            (SELECT count(DISTINCT user_id)::int FROM downloads WHERE store_id = $1 AND at > now() - interval '30 days') AS "activeInstallers30d"`,
    [storeId],
  );
  const byOs = await ctx.db.query(
    "SELECT coalesce(os, 'unknown') AS os, count(*)::int AS installs FROM downloads WHERE store_id = $1 AND at > now() - interval '30 days' GROUP BY 1",
    [storeId],
  );
  return { totals, installsByVisitorOs: byOs, apps, recentLowRatedReviews: lowReviews };
}
