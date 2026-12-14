import type { FastifyInstance } from "fastify";
import nodemailer from "nodemailer";
import { z } from "zod";
import { type Ctx, HttpError, type StoreRow, requireUser } from "./http.js";

/*
 * Email through the organisation's own SMTP server. Settings live in the database (password
 * encrypted), like the AI assistant. Nothing is sent until an admin configures and saves them.
 */

export interface SmtpSettings {
  host: string;
  port: number;
  /** tls: encrypted from the start (usually 465). starttls: upgrade after connecting (usually 587). */
  security: "tls" | "starttls" | "none";
  user?: string;
  passwordSealed?: string;
  /** Sender shown to people, e.g. `Acme Apps <apps@acme.example>`. */
  from: string;
}

export interface Message {
  to: string;
  subject: string;
  text: string;
  html?: string;
}

export interface Transport {
  sendMail(msg: { from: string; to: string; subject: string; text: string; html?: string; headers?: Record<string, string> }): Promise<unknown>;
}
export type TransportFactory = (smtp: SmtpSettings, password: string | undefined) => Transport;

const ADDRESS = /^(?:[^<>\r\n@]+<[^<>\s@]+@[^<>\s@]+>|[^\s@<>]+@[^\s@<>]+)$/;
export const SmtpBody = z.object({
  host: z.string().trim().min(1).max(253).regex(/^[A-Za-z0-9.-]+$|^\[[0-9a-fA-F:.]+\]$/, "Enter a server name or address, without https://"),
  port: z.number().int().min(1).max(65535),
  security: z.enum(["tls", "starttls", "none"]),
  user: z.string().trim().max(254).optional(),
  /** Omitted keeps the saved password; an empty string removes it. */
  password: z.string().max(512).optional(),
  from: z.string().trim().max(254).regex(ADDRESS, 'Use an address like apps@example.com or "Acme Apps <apps@example.com>"'),
});

export function smtpOf(settings: Record<string, unknown> | undefined): SmtpSettings | undefined {
  const s = settings?.smtp as SmtpSettings | undefined;
  return s?.host && s.from ? s : undefined;
}

const defaultTransport: TransportFactory = (s, password) =>
  nodemailer.createTransport({
    host: s.host,
    port: s.port,
    secure: s.security === "tls",
    requireTLS: s.security === "starttls",
    ignoreTLS: s.security === "none",
    auth: s.user ? { user: s.user, pass: password ?? "" } : undefined,
    connectionTimeout: 10_000,
    greetingTimeout: 10_000,
    socketTimeout: 30_000,
  });

const clean = (s: string) => s.replace(/[\r\n]+/g, " ").trim();
export const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** Background sends in flight, so tests (and a clean shutdown) can wait for them. */
const jobs = new Set<Promise<unknown>>();
export const mailIdle = async () => { while (jobs.size) await Promise.allSettled([...jobs]); };
export function inBackground(p: Promise<unknown>) {
  jobs.add(p);
  void p.finally(() => jobs.delete(p));
}

export class Mailer {
  constructor(private ctx: Ctx, private store: StoreRow, private smtp: SmtpSettings) {}

  /** The mailer for this store, or undefined when email isn't set up. */
  static async of(ctx: Ctx): Promise<Mailer | undefined> {
    const store = await ctx.store();
    const smtp = smtpOf(store?.settings);
    return store && smtp ? new Mailer(ctx, store, smtp) : undefined;
  }

  private transport(smtp = this.smtp, password?: string) {
    const pw = password ?? (smtp.passwordSealed ? this.ctx.secrets.decrypt(smtp.passwordSealed) : undefined);
    return (this.ctx.mailTransport ?? defaultTransport)(smtp, pw);
  }

  /** Where links in emails point; undefined until the store's public address is set. */
  link(path: string): string | undefined {
    return this.ctx.config.publicUrl ? `${this.ctx.config.publicUrl}${path}` : undefined;
  }

  async send(msg: Message, over?: { smtp: SmtpSettings; password?: string }) {
    const smtp = over?.smtp ?? this.smtp;
    await this.transport(smtp, over?.password).sendMail({
      from: smtp.from, to: msg.to, subject: clean(msg.subject), text: msg.text, html: msg.html,
      headers: { "Auto-Submitted": "auto-generated" },
    });
  }

  /** For emails that are part of someone's own request; failures are logged, never thrown. */
  async trySend(msg: Message): Promise<boolean> {
    try {
      await this.send(msg);
      return true;
    } catch (err) {
      this.ctx.log?.warn({ err: (err as Error).message, to: msg.to }, "email failed");
      return false;
    }
  }

  /** Sends to many people a few at a time; resolves with how many were accepted. */
  async sendAll(msgs: Message[], concurrency = 4): Promise<number> {
    let ok = 0;
    let next = 0;
    await Promise.all(Array.from({ length: Math.min(concurrency, msgs.length) }, async () => {
      while (next < msgs.length) if (await this.trySend(msgs[next++]!)) ok++;
    }));
    return ok;
  }

  /** A plain, readable email in the store's brand colour. */
  compose(o: { heading: string; paragraphs: string[]; button?: { label: string; path?: string; url?: string }; footer?: string }): Pick<Message, "text" | "html"> {
    const brand = (this.store.theme as { colors?: { primary?: string } })?.colors?.primary ?? "#D97706";
    const url = o.button && (o.button.url ?? (o.button.path ? this.link(o.button.path) : undefined));
    const footer = o.footer ?? `You're receiving this because you have an account on ${this.store.name}.`;
    const text = [o.heading, "", ...o.paragraphs.flatMap((p) => [p, ""]), ...(url ? [`${o.button!.label}: ${url}`, ""] : []), "--", footer].join("\n");
    const html = `<!doctype html><html><body style="margin:0;background:#f5f5f4;font-family:-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;color:#1c1917">
<div style="max-width:560px;margin:0 auto;padding:24px"><div style="background:#fff;border:1px solid #e7e5e4;border-radius:12px;padding:28px">
<div style="font-size:13px;font-weight:600;color:${escapeHtml(brand)};margin-bottom:12px">${escapeHtml(this.store.name)}</div>
<h1 style="font-size:20px;line-height:1.3;margin:0 0 16px">${escapeHtml(o.heading)}</h1>
${o.paragraphs.map((p) => `<p style="font-size:15px;line-height:1.6;margin:0 0 14px;white-space:pre-line">${escapeHtml(p)}</p>`).join("")}
${url ? `<p style="margin:22px 0 4px"><a href="${escapeHtml(url)}" style="display:inline-block;background:${escapeHtml(brand)};color:#fff;text-decoration:none;font-weight:600;font-size:14px;padding:10px 18px;border-radius:8px">${escapeHtml(o.button!.label)}</a></p>` : ""}
</div><p style="font-size:12px;color:#78716c;margin:14px 4px 0">${escapeHtml(footer)}</p></div></body></html>`;
    return { text, html };
  }
}

export function mailRoutes(app: FastifyInstance, ctx: Ctx) {
  const view = (s: SmtpSettings | undefined) => (s ? { host: s.host, port: s.port, security: s.security, user: s.user ?? "", from: s.from, hasPassword: !!s.passwordSealed } : null);

  app.get("/api/v1/admin/smtp", async (req) => {
    requireUser(req, "admin");
    return view(smtpOf((await ctx.store())!.settings));
  });

  app.put("/api/v1/admin/smtp", async (req) => {
    requireUser(req, "admin");
    const body = SmtpBody.parse(req.body);
    const store = (await ctx.store())!;
    const previous = smtpOf(store.settings);
    const passwordSealed = body.password === undefined ? previous?.passwordSealed : body.password ? ctx.secrets.encrypt(body.password) : undefined;
    const next: SmtpSettings = { host: body.host, port: body.port, security: body.security, user: body.user || undefined, passwordSealed: body.user ? passwordSealed : undefined, from: body.from };
    await ctx.db.query("UPDATE stores SET settings = $2 WHERE id = $1", [store.id, { ...store.settings, smtp: next }]);
    ctx.invalidateStore();
    return { ok: true };
  });

  app.delete("/api/v1/admin/smtp", async (req) => {
    requireUser(req, "admin");
    const store = (await ctx.store())!;
    const { smtp: _smtp, ...rest } = store.settings as Record<string, unknown>;
    await ctx.db.query("UPDATE stores SET settings = $2 WHERE id = $1", [store.id, rest]);
    ctx.invalidateStore();
    return { ok: true };
  });

  /** Sends a test message to the signed-in admin, with the form's values or the saved ones. */
  app.post("/api/v1/admin/smtp/test", async (req) => {
    const me = requireUser(req, "admin");
    const store = (await ctx.store())!;
    const saved = smtpOf(store.settings);
    const body = SmtpBody.partial().parse(req.body ?? {});
    const merged = body.host && body.port && body.security && body.from ? (SmtpBody.parse({ ...body }) as z.infer<typeof SmtpBody>) : undefined;
    if (!merged && !saved) throw new HttpError(422, "Enter the server, port and sender address first");
    const smtp: SmtpSettings = merged
      ? { host: merged.host, port: merged.port, security: merged.security, user: merged.user || undefined, from: merged.from }
      : saved!;
    const password = merged ? (merged.password ?? (saved?.passwordSealed ? ctx.secrets.decrypt(saved.passwordSealed) : undefined)) : undefined;
    const mailer = new Mailer(ctx, store, smtp);
    const to = me.email;
    if (to.endsWith("@ldap.local")) throw new HttpError(422, "Your account has no real email address to send the test to");
    const started = Date.now();
    try {
      await mailer.send({ to, subject: `Test email from ${store.name}`, ...mailer.compose({ heading: "Email is working", paragraphs: [`This message came from ${store.name} through ${smtp.host}. Store updates and developer-access decisions will be sent the same way.`] }) }, { smtp, password });
    } catch (err) {
      throw new HttpError(502, `The mail server refused it: ${clean((err as Error).message).slice(0, 300)}`);
    }
    return { ok: true, to, ms: Date.now() - started };
  });

  /* Whether this person wants store updates by email. */
  app.get("/api/v1/me/email", async (req) => {
    const u = requireUser(req);
    const row = await ctx.db.one<{ email_updates: boolean }>("SELECT email_updates FROM users WHERE id = $1", [u.id]);
    return { updates: row?.email_updates ?? true, available: !!smtpOf((await ctx.store())?.settings) };
  });
  app.put("/api/v1/me/email", async (req) => {
    const u = requireUser(req);
    const { updates } = z.object({ updates: z.boolean() }).parse(req.body);
    await ctx.db.query("UPDATE users SET email_updates = $2 WHERE id = $1", [u.id, updates]);
    return { updates };
  });
}
