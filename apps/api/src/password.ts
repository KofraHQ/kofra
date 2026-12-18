import { createHash } from "node:crypto";
import rateLimit from "@fastify/rate-limit";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { type Ctx, HttpError, requireUser } from "./http.js";
import { Mailer, inBackground } from "./mail.js";
import { hashPassword, newToken, verifyPassword } from "./passwords.js";
import { recordAudit } from "./audit.js";
import { limiterOptions } from "./rate-limit.js";

/*
 * Passwords. Anyone with a local account can change their own password, and can ask for a reset
 * link by email if the store has email and a public address set up. Reset links work once, last an
 * hour, and ending one signs the person out everywhere. Directory (AD/LDAP) accounts keep their
 * password in the directory, so none of this applies to them.
 */

const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");
const NewPassword = z.string().min(12, "Use at least 12 characters").max(256);
const RESET_MINUTES = 60;

/** Small in-memory limiter: at most `max` hits per key per window. */
function limiter(max: number, windowMs: number) {
  const hits = new Map<string, { n: number; until: number }>();
  return (key: string): boolean => {
    const now = Date.now();
    const h = hits.get(key);
    if (!h || h.until < now) {
      hits.set(key, { n: 1, until: now + windowMs });
      return true;
    }
    return ++h.n <= max;
  };
}

export async function resetAvailable(ctx: Ctx): Promise<boolean> {
  return !!ctx.config.publicUrl && !!(await Mailer.of(ctx));
}

export function passwordRoutes(app: FastifyInstance, ctx: Ctx) {
  const byIp = limiter(10, 15 * 60_000);
  const byEmail = limiter(3, 15 * 60_000);
  const byToken = limiter(20, 15 * 60_000);

  async function endSessions(userId: string, except?: string) {
    await ctx.db.query("DELETE FROM sessions WHERE user_id = $1 AND ($2::text IS NULL OR id <> $2)", [userId, except ?? null]);
  }

  /** Always answers the same way, so nobody can use it to find out who has an account. */
  app.post("/api/v1/auth/forgot", async (req) => {
    const { email } = z.object({ email: z.string().trim().toLowerCase().max(254) }).parse(req.body);
    const answer = { ok: true, message: "If that address has an account here, a reset link is on its way." };
    if (!byIp(req.ip) || !byEmail(email)) throw new HttpError(429, "Too many requests. Try again in a few minutes.");
    const store = await ctx.store();
    const mailer = await Mailer.of(ctx);
    if (!store || !mailer || !ctx.config.publicUrl) {
      req.log.warn("password reset asked for, but email or the public address isn't set up");
      return answer;
    }
    const user = await ctx.db.one<{ id: string; email: string; name: string | null }>(
      "SELECT id, email, name FROM users WHERE store_id = $1 AND lower(email) = $2 AND status = 'active' AND auth_source = 'local' AND password_hash IS NOT NULL",
      [store.id, email],
    );
    if (!user) return answer;
    const token = newToken(32);
    await ctx.db.query("DELETE FROM password_resets WHERE user_id = $1", [user.id]);
    await ctx.db.query("INSERT INTO password_resets (token_hash, user_id, expires_at) VALUES ($1, $2, now() + make_interval(mins => $3))", [sha256(token), user.id, RESET_MINUTES]);
    // The token sits after the # so it never reaches server logs or referrers.
    inBackground(mailer.trySend({
      to: user.email,
      subject: `Reset your ${store.name} password`,
      ...mailer.compose({
        heading: "Reset your password",
        paragraphs: [`Someone asked to reset the password for ${user.email}. This link works once and expires in ${RESET_MINUTES} minutes.`, "If it wasn't you, you can ignore this email. Your password won't change."],
        button: { label: "Choose a new password", path: `/reset-password#${token}` },
      }),
    }));
    return answer;
  });

  app.post("/api/v1/auth/reset", async (req) => {
    if (!byToken(req.ip)) throw new HttpError(429, "Too many attempts. Try again in a few minutes.");
    const { token, password } = z.object({ token: z.string().min(20).max(200), password: NewPassword }).parse(req.body);
    const row = await ctx.db.one<{ user_id: string; email: string }>(
      `SELECT p.user_id, u.email FROM password_resets p JOIN users u ON u.id = p.user_id
        WHERE p.token_hash = $1 AND p.used_at IS NULL AND p.expires_at > now() AND u.status = 'active' AND u.auth_source = 'local'`,
      [sha256(token)],
    );
    if (!row) throw new HttpError(400, "This reset link has expired or was already used", "Ask for a new one from the sign-in page.");
    await ctx.db.query("UPDATE users SET password_hash = $2 WHERE id = $1", [row.user_id, await hashPassword(password)]);
    await ctx.db.query("DELETE FROM password_resets WHERE user_id = $1", [row.user_id]);
    await endSessions(row.user_id);
    const store = await ctx.store();
    if (store) await recordAudit(ctx.db, { storeId: store.id, actorId: row.user_id, action: "account.password_reset", target: row.email, details: { ip: req.ip } });
    const mailer = await Mailer.of(ctx);
    if (mailer) {
      inBackground(mailer.trySend({ to: row.email, subject: "Your password was changed", ...mailer.compose({ heading: "Your password was changed", paragraphs: ["Your password was just changed with a reset link, and you were signed out everywhere.", "If this wasn't you, ask a store admin to secure your account."] }) }));
    }
    return { ok: true };
  });

  /** Change my own password. Needs the current one, and keeps this session while ending the others. */
  app.register(async (scope) => {
    await scope.register(rateLimit, limiterOptions());
    const limit = { config: { rateLimit: { max: 10, timeWindow: "1 minute" } } };
    scope.post("/api/v1/me/password", limit, async (req) => {
      const u = requireUser(req);
      if (u.via === "token") throw new HttpError(403, "Change your password from a signed-in browser");
      const { current, next } = z.object({ current: z.string().min(1).max(512), next: NewPassword }).parse(req.body);
      const row = await ctx.db.one<{ password_hash: string | null; auth_source: string }>("SELECT password_hash, auth_source FROM users WHERE id = $1", [u.id]);
      if (row?.auth_source !== "local" || !row.password_hash) throw new HttpError(400, "Your password is managed by your company directory");
      if (!byEmail(`change:${u.id}`)) throw new HttpError(429, "Too many attempts. Try again in a few minutes.");
      if (!(await verifyPassword(current, row.password_hash))) throw new HttpError(422, "Your current password isn't right");
      if (current === next) throw new HttpError(422, "Choose a password you haven't used here");
      await ctx.db.query("UPDATE users SET password_hash = $2 WHERE id = $1", [u.id, await hashPassword(next)]);
      await endSessions(u.id, u.sessionId);
      return { ok: true };
    });
  });
}
