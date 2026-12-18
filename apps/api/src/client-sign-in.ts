import { createHash, randomInt } from "node:crypto";
import rateLimit from "@fastify/rate-limit";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { auditSignIn, issueToken, publicUser, verifyLogin } from "./auth.js";
import { type Ctx, HttpError, requireUser } from "./http.js";
import { newToken } from "./passwords.js";
import { limiterOptions } from "./rate-limit.js";

/*
 * Sign-in for apps such as the VS Code extension, so people never have to copy an API token by hand.
 *
 * - Username and password (local accounts and LDAP): POST /api/v1/auth/token answers with a read-only token.
 * - Anything else, single sign-on included: the app asks for a code (POST /api/v1/auth/device), opens
 *   /connect?code=… in the browser, the person signs in there the usual way and approves, and the app
 *   collects its token (POST /api/v1/auth/device/token). This is the OAuth device flow (RFC 8628) in spirit.
 *
 * Tokens made here can only read, so an app signed in this way can list and download what the person may
 * see, and nothing more. Each shows up under Account → API tokens with the app's name and can be revoked.
 */

const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");
const TOKEN_DAYS = 180;
const CODE_MINUTES = 10;
const POLL_SECONDS = 3;
// No vowels (no words), no look-alikes such as 0/O or 1/I.
const ALPHABET = "BCDFGHJKLMNPQRSTVWXZ";

const Client = z.string().trim().min(1).max(60).regex(/^[^\r\n<>]+$/, "Use a plain name for the app");
const PasswordSignIn = z.object({ username: z.string().trim().min(1).max(254), password: z.string().min(1).max(512), client: Client.default("App") });
const DeviceStart = z.object({ client: Client.default("App") });
const DevicePoll = z.object({ deviceCode: z.string().min(20).max(200) });
const DeviceDecision = z.object({ userCode: z.string().min(1).max(20), approve: z.boolean() });

export const normalizeUserCode = (code: string) => code.toUpperCase().replace(/[^A-Z]/g, "");
const formatUserCode = (code: string) => `${code.slice(0, 4)}-${code.slice(4)}`;
const newUserCode = () => Array.from({ length: 8 }, () => ALPHABET[randomInt(ALPHABET.length)]).join("");

/** Pending device codes started from one address, to stop one client from filling the table. */
const starts = new Map<string, { count: number; until: number }>();
function limitStarts(ip: string) {
  const now = Date.now();
  const s = starts.get(ip);
  if (s && s.until > now) {
    if (s.count >= 20) throw new HttpError(429, "Too many sign-in attempts. Try again in a few minutes.");
    s.count++;
  } else starts.set(ip, { count: 1, until: now + 10 * 60_000 });
  if (starts.size > 10_000) for (const [k, v] of starts) if (v.until <= now) starts.delete(k);
}

export function clientSignInRoutes(app: FastifyInstance, ctx: Ctx) {
  app.register(async (scope) => {
    await scope.register(rateLimit, limiterOptions());
    const limit = { config: { rateLimit: { max: 30, timeWindow: "1 minute" } } };
    scope.post("/api/v1/auth/token", limit, async (req, reply) => {
      const { username, password, client } = PasswordSignIn.parse(req.body);
      const user = await verifyLogin(ctx, req, username, password);
      await ctx.db.query("UPDATE users SET last_login_at = now() WHERE id = $1", [user.id]);
      const t = await issueToken(ctx.db, { id: user.id, storeId: user.store_id }, client, ["read"], TOKEN_DAYS);
      await auditSignIn(ctx, req, user, user.auth_source === "ldap" ? "ldap" : "password", client);
      return reply.code(201).send({ token: t.token, tokenId: t.id, expiresAt: t.expiresAt, user: publicUser(user) });
    });
  });

  app.post("/api/v1/auth/device", async (req, reply) => {
    const { client } = DeviceStart.parse(req.body ?? {});
    const store = await ctx.store();
    if (!store) throw new HttpError(503, "Store is not set up yet");
    limitStarts(req.ip);
    await ctx.db.query("DELETE FROM device_codes WHERE expires_at < now() - interval '1 hour'");
    const deviceCode = newToken(32);
    // The code is short so people can compare it; retry on the rare clash with one still in use.
    for (let i = 0; i < 5; i++) {
      const userCode = newUserCode();
      const row = await ctx.db.one<{ id: string }>(
        `INSERT INTO device_codes (store_id, device_hash, user_code, client, expires_at)
         VALUES ($1, $2, $3, $4, now() + make_interval(mins => $5)) ON CONFLICT (user_code) DO NOTHING RETURNING id`,
        [store.id, sha256(deviceCode), userCode, client, CODE_MINUTES],
      );
      if (row) {
        return reply.code(201).send({
          deviceCode, userCode: formatUserCode(userCode), verificationPath: "/connect",
          expiresIn: CODE_MINUTES * 60, interval: POLL_SECONDS,
        });
      }
    }
    throw new HttpError(503, "Couldn't make a sign-in code. Try again.");
  });

  app.post("/api/v1/auth/device/token", async (req) => {
    const { deviceCode } = DevicePoll.parse(req.body);
    const row = await ctx.db.one<{ id: string; status: string; user_id: string | null; store_id: string; client: string; expired: boolean }>(
      "SELECT id, status, user_id, store_id, client, expires_at < now() AS expired FROM device_codes WHERE device_hash = $1",
      [sha256(deviceCode)],
    );
    if (!row || row.status === "used") return { status: "expired" };
    if (row.status === "denied") return { status: "denied" };
    if (row.expired) return { status: "expired" };
    if (row.status === "pending") return { status: "pending", interval: POLL_SECONDS };
    // Approved: hand out the token once. Marking the code used first means two polls can't both get one.
    const claimed = await ctx.db.one("UPDATE device_codes SET status = 'used' WHERE id = $1 AND status = 'approved' RETURNING id", [row.id]);
    if (!claimed) return { status: "expired" };
    const user = await ctx.db.one<{ id: string; store_id: string; email: string; name: string | null; role: string; status: string; auth_source: string }>(
      "SELECT id, store_id, email, name, role, status, auth_source FROM users WHERE id = $1", [row.user_id],
    );
    if (!user || user.status !== "active") return { status: "denied" };
    const t = await issueToken(ctx.db, { id: user.id, storeId: user.store_id }, row.client, ["read"], TOKEN_DAYS);
    return { status: "approved", token: t.token, tokenId: t.id, expiresAt: t.expiresAt, user: publicUser(user) };
  });

  /* For the approval page: which app is asking. Only for a signed-in browser. */
  app.get<{ Params: { code: string } }>("/api/v1/auth/device/:code", async (req) => {
    const u = requireUser(req);
    if (u.via !== "session") throw new HttpError(403, "Approve sign-ins from a signed-in browser");
    const row = await ctx.db.one<{ client: string; status: string; created_at: Date }>(
      "SELECT client, status, created_at FROM device_codes WHERE user_code = $1 AND store_id = $2 AND expires_at > now()",
      [normalizeUserCode(req.params.code), u.storeId],
    );
    if (!row || row.status !== "pending") throw new HttpError(404, "This code has expired or was already used. Start signing in again from the app.");
    return { client: row.client, userCode: formatUserCode(normalizeUserCode(req.params.code)), createdAt: row.created_at };
  });

  app.post("/api/v1/auth/device/approve", async (req) => {
    const u = requireUser(req);
    if (u.via !== "session") throw new HttpError(403, "Approve sign-ins from a signed-in browser");
    const { userCode, approve } = DeviceDecision.parse(req.body);
    const row = await ctx.db.one(
      `UPDATE device_codes SET status = $3, user_id = $4
        WHERE user_code = $1 AND store_id = $2 AND status = 'pending' AND expires_at > now() RETURNING id`,
      [normalizeUserCode(userCode), u.storeId, approve ? "approved" : "denied", u.id],
    );
    if (!row) throw new HttpError(404, "This code has expired or was already used. Start signing in again from the app.");
    return { ok: true };
  });
}
