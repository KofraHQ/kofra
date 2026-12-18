import { createHash } from "node:crypto";
import rateLimit from "@fastify/rate-limit";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import type { LdapConfig } from "./config.js";
import type { Db } from "./db.js";
import { ensureUsername, setAccountUsername } from "./profile.js";
import { isApprover } from "./approvals.js";
import { type Ctx, type CurrentUser, HttpError, PERMISSION_KEYS, type Permission, type Role, can, requireUser } from "./http.js";
import { hashPassword, newToken, verifyPassword } from "./passwords.js";
import { resetAvailable } from "./password.js";
import { domainFor, type LdapIdentity, ldapSignIn, parseLogin, roleFromGroups } from "./ldap.js";
import { recordAudit } from "./audit.js";
import { limiterOptions } from "./rate-limit.js";

export const SESSION_COOKIE = "kofra_session";
const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

/* ---------------- sessions ---------------- */

/** How someone signed in, for the audit log. */
export type SignInMethod = "password" | "ldap" | "oidc" | "saml" | "setup";

export async function createSession(ctx: Ctx, reply: FastifyReply, req: FastifyRequest, user: { id: string; store_id: string; email?: string }, method: SignInMethod) {
  const token = newToken(32);
  const expires = new Date(Date.now() + ctx.config.sessionDays * 86_400_000);
  await ctx.db.query(
    "INSERT INTO sessions (id, store_id, user_id, user_agent, expires_at) VALUES ($1, $2, $3, $4, $5)",
    [sha256(token), user.store_id, user.id, String(req.headers["user-agent"] ?? "").slice(0, 300), expires],
  );
  await ctx.db.query("UPDATE users SET last_login_at = now() WHERE id = $1", [user.id]);
  await ensureUsername(ctx.db, user.store_id, user.id);
  await auditSignIn(ctx, req, user, method);
  const secure = ctx.config.publicUrl?.startsWith("https://") || req.protocol === "https";
  reply.setCookie(SESSION_COOKIE, token, { path: ctx.config.basePath || "/", httpOnly: true, sameSite: "lax", secure, expires });
}

/** Records a sign-in. Never blocks one: a failed write is only logged. */
export async function auditSignIn(ctx: Ctx, req: FastifyRequest, user: { id: string; store_id: string; email?: string }, method: string, client?: string) {
  try {
    await recordAudit(ctx.db, { storeId: user.store_id, actorId: user.id, source: client ? "app" : "web", action: "auth.sign_in", target: user.email ?? null,
      details: { method, client, ip: req.ip, userAgent: String(req.headers["user-agent"] ?? "").slice(0, 200) || undefined } });
  } catch (err) { req.log.warn({ err: String(err) }, "could not record a sign-in"); }
}

/** Records a failed sign-in: the name that was tried and why, never the password. */
export async function auditSignInFailure(ctx: Ctx, req: FastifyRequest, f: { storeId: string; userId?: string | null; name: string; method: string; reason: string }) {
  try {
    await recordAudit(ctx.db, { storeId: f.storeId, actorId: f.userId ?? null, source: "web", action: "auth.sign_in_failed", target: f.name.slice(0, 254),
      details: { method: f.method, reason: f.reason, ip: req.ip } });
  } catch (err) { req.log.warn({ err: String(err) }, "could not record a failed sign-in"); }
}

export interface UserRow {
  id: string;
  store_id: string;
  email: string;
  name: string | null;
  role: Role;
  status: string;
}

/** Resolves the signed-in user from the session cookie or a `Bearer kfr_…` API token. */
export function installAuth(app: FastifyInstance, ctx: Ctx) {
  app.addHook("onRequest", async (req) => {
    const auth = req.headers.authorization;
    // Package managers (pip, apt) can only send a token as the password of HTTP basic auth, so accept that too.
    let raw: string | undefined;
    if (auth?.startsWith("Bearer ")) raw = auth.slice(7).trim();
    // Editors can't send headers to an extension gallery, so its addresses may carry a read-only token: /vscode/t/kfr_…/…
    let fromAddress = false;
    if (!raw && req.url.startsWith("/vscode/t/")) { raw = /^\/vscode\/t\/(kfr_[A-Za-z0-9_-]+)\//.exec(req.url)?.[1]; fromAddress = !!raw; }
    if (raw) { /* already found in the address */ }
    else if (auth?.startsWith("Basic ")) {
      const pass = Buffer.from(auth.slice(6).trim(), "base64").toString("utf8").split(":").slice(1).join(":");
      if (pass.startsWith("kfr_")) raw = pass;
    }
    if (raw) {
      const row = await ctx.db.one<UserRow & { token_id: string; scopes: string[] }>(
        `SELECT u.id, u.store_id, u.email, u.name, u.role, u.status, t.id AS token_id, t.scopes
           FROM api_tokens t JOIN users u ON u.id = t.user_id
          WHERE t.token_hash = $1 AND t.expires_at > now()`,
        [sha256(raw)],
      );
      if (!row || row.status !== "active") throw new HttpError(401, "Invalid or expired API token");
      // An address ends up in logs and history, so only a token that can do nothing but read may be put in one.
      if (fromAddress && row.scopes.includes("publish")) throw new HttpError(401, "Use a read-only token in an address");
      await ctx.db.query("UPDATE api_tokens SET last_used_at = now() WHERE id = $1", [row.token_id]);
      req.user = { id: row.id, storeId: row.store_id, email: row.email, name: row.name, role: row.role, via: "token", scopes: row.scopes, tokenId: row.token_id };
      return;
    }
    const token = req.cookies?.[SESSION_COOKIE];
    if (!token) return;
    const row = await ctx.db.one<UserRow & { session_id: string; permissions: string[] }>(
      `SELECT u.id, u.store_id, u.email, u.name, u.role, u.status, s.id AS session_id,
              (SELECT coalesce(array_agg(DISTINCT p), '{}') FROM user_roles ur JOIN roles r ON r.id = ur.role_id, unnest(r.permissions) p WHERE ur.user_id = u.id) AS permissions
         FROM sessions s JOIN users u ON u.id = s.user_id
        WHERE s.id = $1 AND s.expires_at > now()`,
      [sha256(token)],
    );
    if (row && row.status === "active") {
      req.user = { id: row.id, storeId: row.store_id, email: row.email, name: row.name, role: row.role, via: "session", sessionId: row.session_id, permissions: row.permissions ?? [] };
    }
  });

  // Cookie-authenticated writes must come from this site (CSRF protection on top of SameSite).
  app.addHook("preHandler", async (req) => {
    // A token that can only read must not change anything, whatever route it reaches.
    // Two exceptions: the gallery's search is a POST, and a token may always delete itself (signing an app out).
    // A sandbox token reports what files contacted, and does nothing else: no browsing, no publishing.
    if (req.user?.via === "token" && req.user.scopes?.includes("sandbox")) {
      if (!SANDBOX_ROUTES.test(req.url.split("?")[0]!)) throw new HttpError(403, "This token only reports sandbox results");
      return;
    }
    const readOnlyAllowed = /^\/vscode\/(t\/[^/]+\/)?gallery\/extensionquery/.test(req.url) || (req.method === "DELETE" && req.url.split("?")[0] === "/api/v1/tokens/current");
    if (req.user?.via === "token" && !req.user.scopes?.includes("publish") && !["GET", "HEAD", "OPTIONS"].includes(req.method) && !readOnlyAllowed) {
      throw new HttpError(403, "This token is read-only");
    }
    if (req.user?.via !== "session" || ["GET", "HEAD", "OPTIONS"].includes(req.method)) return;
    const origin = req.headers.origin || (req.headers.referer ? new URL(req.headers.referer).origin : undefined);
    const host = String(req.headers["x-forwarded-host"] ?? req.headers.host ?? "");
    const bare = (h: string) => h.toLowerCase().replace(/:(80|443)$/, "");
    let originHost = "";
    try {
      originHost = origin ? new URL(origin).host : "";
    } catch {
      /* malformed origin */
    }
    if (!originHost || bare(originHost) !== bare(host)) throw new HttpError(403, "Cross-site request blocked");
  });
}

/* ---------------- LDAP / Active Directory: see ldap.ts ---------------- */

export { escapeLdap, ldapAuthenticate, roleFromGroups, type LdapIdentity } from "./ldap.js";

/* ---------------- brute-force protection ---------------- */

const attempts = new Map<string, { count: number; until: number }>();
const WINDOW_MS = 15 * 60_000;
// Per address and name, and per name alone: the second holds even if someone rotates addresses.
const PER_ADDRESS = 10, PER_NAME = 50;
function throttle(key: string, name: string) {
  const now = Date.now();
  const busy = (k: string, max: number) => { const a = attempts.get(k); return !!a && a.until > now && a.count >= max; };
  if (busy(key, PER_ADDRESS) || busy(`name|${name}`, PER_NAME)) throw new HttpError(429, "Too many sign-in attempts. Try again in a few minutes.");
}
function recordFailure(key: string, name: string) {
  const now = Date.now();
  for (const k of [key, `name|${name}`]) {
    const a = attempts.get(k);
    attempts.set(k, a && a.until > now ? { count: a.count + 1, until: a.until } : { count: 1, until: now + WINDOW_MS });
  }
  // Keep the table small: forget windows that are over.
  if (attempts.size > 10_000) for (const [k, a] of attempts) if (a.until <= now) attempts.delete(k);
}

/**
 * Checks a username and password against local accounts, then the directory (LDAP). Throws 401 for wrong
 * details and 429 after too many tries from one address for one name.
 */
export async function verifyLogin(ctx: Ctx, req: FastifyRequest, username: string, password: string): Promise<UserRow & { auth_source?: string }> {
  const store = await ctx.store();
  if (!store) throw new HttpError(503, "Store is not set up yet");
  // jdoe, jdoe@corp.example.com and CORP\jdoe are one person to the directory, so they share one count.
  const ldap = ctx.config.ldap;
  const name = ((ldap && parseLogin(username, domainFor(ldap))?.upn) || username).toLowerCase();
  const key = `${req.ip}|${name}`;
  throttle(key, name);

  const local = await ctx.db.one<UserRow & { password_hash: string | null; auth_source: string }>(
    "SELECT id, store_id, email, name, role, status, password_hash, auth_source FROM users WHERE store_id = $1 AND lower(email) = lower($2)",
    [store.id, username],
  );
  let user: (UserRow & { auth_source?: string }) | undefined;
  if (local?.auth_source === "local" && local.password_hash && (await verifyPassword(password, local.password_hash))) {
    user = local;
  } else if (ctx.config.ldap) {
    // Not a local password: try the directory. A local account with the same email is then merged into the
    // directory account (see upsertLdapUser), as already happens when someone signs in with their bare name.
    const r = await ldapSignIn(ctx.config.ldap, username, password);
    if (r.ok) user = await upsertLdapUser(ctx.db, store.id, ctx.config.ldap, r.identity);
    else {
      // Wrong details are routine; anything else is worth an admin's attention. Never the password.
      const log = r.reason === "credentials" || r.reason === "not-found" ? req.log.info.bind(req.log) : req.log.warn.bind(req.log);
      log({ reason: r.reason, detail: r.message, ...(r.error ? { err: String(r.error) } : {}) }, "Directory sign-in failed");
      if (r.userMessage) {
        // Locked or expired: saying so helps the person and tells an attacker nothing they couldn't guess.
        recordFailure(key, name);
        await auditSignInFailure(ctx, req, { storeId: store.id, userId: local?.id, name: username, method: "ldap", reason: r.reason });
        throw new HttpError(401, r.userMessage);
      }
    }
  }
  if (!user || user.status !== "active") {
    recordFailure(key, name);
    await auditSignInFailure(ctx, req, { storeId: store.id, userId: (user ?? local)?.id, name: username, method: ctx.config.ldap && local?.auth_source !== "local" ? "ldap" : "password",
      reason: user ? "disabled" : local ? "wrong-password" : "unknown-name" });
    throw new HttpError(401, "Wrong username or password");
  }
  attempts.delete(key);
  return user;
}

/** Makes an API token for a person. The token itself is returned once and only its hash is kept. */
export async function issueToken(db: Db, u: { id: string; storeId: string }, name: string, scopes: string[], days: number) {
  const token = `kfr_${newToken(30)}`;
  const row = await db.one<{ id: string; expires_at: Date }>(
    `INSERT INTO api_tokens (store_id, user_id, name, token_hash, token_prefix, scopes, expires_at)
     VALUES ($1, $2, $3, $4, $5, $6, now() + make_interval(days => $7)) RETURNING id, expires_at`,
    [u.storeId, u.id, name, sha256(token), token.slice(0, 10), scopes, days],
  );
  return { id: row!.id, token, expiresAt: new Date(row!.expires_at).toISOString() };
}

/* ---------------- routes ---------------- */

const Login = z.object({ username: z.string().trim().min(1).max(254), password: z.string().min(1).max(512) });
/** What a sandbox token may reach: the files waiting for approval, their downloads, and its reports. */
const SANDBOX_ROUTES = /^(\/api\/v1\/network-checks\/queue|\/api\/v1\/artifacts\/[0-9a-f-]{36}\/network-report|\/download\/[0-9a-f-]{36}(\/[^/]*)?|\/api\/v1\/tokens\/current)$/;

const NewToken = z.object({
  name: z.string().trim().min(1).max(80),
  scopes: z.array(z.enum(["publish", "read", "sandbox"])).min(1).default(["publish"]),
  expiresInDays: z.number().int().min(1).max(366).default(90),
});

export const publicUser = (u: { id: string; email: string; name: string | null; role: string; auth_source?: string }) => ({
  id: u.id, email: u.email, name: u.name, role: u.role, authSource: u.auth_source,
});

export function authRoutes(app: FastifyInstance, ctx: Ctx) {
  app.get("/api/v1/auth/methods", async () => ({
    password: true,
    passwordReset: await resetAvailable(ctx),
    ldap: ctx.config.ldap ? { label: ctx.config.ldap.label } : null,
    oidc: ctx.config.oidc ? { label: ctx.config.oidc.label } : null,
    saml: ctx.config.saml ? { label: ctx.config.saml.label } : null,
  }));

  app.register(async (scope) => {
    await scope.register(rateLimit, limiterOptions());
    const limit = { config: { rateLimit: { max: 30, timeWindow: "1 minute" } } };
    scope.post("/api/v1/auth/login", limit, async (req, reply) => {
      const { username, password } = Login.parse(req.body);
      const user = await verifyLogin(ctx, req, username, password);
      await createSession(ctx, reply, req, user, user.auth_source === "ldap" ? "ldap" : "password");
      return { user: publicUser(user) };
    });
  });

  app.post("/api/v1/auth/logout", async (req, reply) => {
    if (req.user?.sessionId) await ctx.db.query("DELETE FROM sessions WHERE id = $1", [req.user.sessionId]);
    reply.clearCookie(SESSION_COOKIE, { path: ctx.config.basePath || "/" });
    return { ok: true };
  });

  /** Like /me, but answers 200 with null when signed out, for pages that check quietly. */
  app.get("/api/v1/auth/session", async (req) => {
    if (!req.user) return { user: null };
    const u = req.user;
    const row = await ctx.db.one<{ auth_source: string; username: string | null; team: string | null; profile_done: boolean }>(
      "SELECT auth_source, username, team, profile_done_at IS NOT NULL AS profile_done FROM users WHERE id = $1", [u.id]);
    const roles = await ctx.db.query<{ id: string; name: string }>(
      "SELECT r.id, r.name FROM user_roles ur JOIN roles r ON r.id = ur.role_id WHERE ur.user_id = $1 ORDER BY lower(r.name)", [u.id]);
    const approver = await isApprover(ctx.db, u);
    const rolePerms = (await ctx.db.one<{ p: string[] }>(
      "SELECT coalesce(array_agg(DISTINCT p), '{}') AS p FROM user_roles ur JOIN roles r ON r.id = ur.role_id, unnest(r.permissions) p WHERE ur.user_id = $1", [u.id]))?.p ?? [];
    return {
      user: {
        ...publicUser({ ...u, auth_source: row?.auth_source }),
        username: row?.username ?? null,
        team: row?.team ?? null,
        // Asked once, the first time someone signs in to the store.
        profileComplete: !!row?.profile_done,
        // What this person may do beyond their base role: every responsibility for admins, their roles' for others.
        permissions: PERMISSION_KEYS.filter((p) => can(u, p as Permission)),
        roles,
        approver,
        // Whether the console on the website opens for them. Kofra Desktop signs in with a token,
        // which carries no role permissions, so this reads their roles directly. The console checks again.
        console: u.role === "admin" || rolePerms.length > 0 || approver,
      },
    };
  });

  app.get("/api/v1/me", async (req) => {
    const u = requireUser(req);
    const row = await ctx.db.one<{ auth_source: string }>("SELECT auth_source FROM users WHERE id = $1", [u.id]);
    return { user: publicUser({ ...u, auth_source: row?.auth_source }) };
  });

  /* API tokens for CI and scripts */
  app.get("/api/v1/tokens", async (req) => {
    const u = requireUser(req);
    return {
      items: await ctx.db.query(
        `SELECT id, name, token_prefix AS prefix, scopes, expires_at AS "expiresAt", last_used_at AS "lastUsedAt", created_at AS "createdAt"
           FROM api_tokens WHERE user_id = $1 ORDER BY created_at DESC`,
        [u.id],
      ),
    };
  });
  app.post("/api/v1/tokens", async (req, reply) => {
    const u = requireUser(req);
    if (u.via === "token") throw new HttpError(403, "Create tokens from a signed-in browser session");
    const body = NewToken.parse(req.body ?? {});
    // Members can't publish, so their tokens only read: enough for pip and apt to install what they may see.
    if (u.role === "member") body.scopes = ["read"];
    // A sandbox downloads files nobody has approved yet, so only admins make one, and it does nothing else.
    if (body.scopes.includes("sandbox")) {
      if (u.role !== "admin") throw new HttpError(403, "Only admins can make a sandbox token");
      body.scopes = ["sandbox"];
    }
    const { id, token } = await issueToken(ctx.db, { id: u.id, storeId: u.storeId }, body.name, body.scopes, body.expiresInDays);
    return reply.code(201).send({ id, token, note: "Copy this token now. It will not be shown again." });
  });
  /** Signs an app out: deletes the token the request was made with. */
  app.delete("/api/v1/tokens/current", async (req) => {
    const u = requireUser(req);
    if (u.via !== "token" || !u.tokenId) throw new HttpError(400, "Send this with the API token to delete");
    await ctx.db.query("DELETE FROM api_tokens WHERE id = $1 AND user_id = $2", [u.tokenId, u.id]);
    return { ok: true };
  });
  app.delete<{ Params: { id: string } }>("/api/v1/tokens/:id", async (req) => {
    const u = requireUser(req);
    await ctx.db.query("DELETE FROM api_tokens WHERE id = $1 AND user_id = $2", [req.params.id, u.id]);
    return { ok: true };
  });
}

async function upsertLdapUser(db: Db, storeId: string, cfg: LdapConfig, id: LdapIdentity): Promise<UserRow> {
  const existing = await db.one<UserRow>(
    "SELECT id, store_id, email, name, role, status FROM users WHERE store_id = $1 AND (external_id = $2 OR lower(email) = $3)",
    [storeId, id.dn, id.email],
  );
  let role = roleFromGroups(cfg, id.groups, existing?.role);
  // An admin approved this person's developer application; directory groups don't take that back.
  if (existing && role === "member" && existing.role === "publisher" && (await db.one("SELECT 1 FROM publisher_requests WHERE user_id = $1 AND status = 'approved'", [existing.id]))) role = "publisher";
  let user: UserRow;
  if (existing) {
    // The directory's name is a starting point; once someone has confirmed their own, it stays.
    user = (await db.one<UserRow>(
      `UPDATE users SET name = CASE WHEN profile_done_at IS NULL THEN coalesce($2, name) ELSE name END, role = $3, external_id = $4, auth_source = 'ldap'
        WHERE id = $1 RETURNING id, store_id, email, name, role, status, auth_source`,
      [existing.id, id.name, role, id.dn],
    ))!;
  } else {
    user = (await db.one<UserRow>(
      `INSERT INTO users (store_id, email, name, role, auth_source, external_id) VALUES ($1, $2, $3, $4, 'ldap', $5)
       RETURNING id, store_id, email, name, role, status, auth_source`,
      [storeId, id.email, id.name, role, id.dn],
    ))!;
  }
  // The username is the directory account ID, every time, so it can't drift from the directory.
  await setAccountUsername(db, storeId, user.id, id.accountId);
  return user;
}

export async function newLocalUser(db: Db, storeId: string, u: { email: string; name?: string; password: string; role: Role }) {
  return db.one<UserRow>(
    `INSERT INTO users (store_id, email, name, password_hash, role, auth_source) VALUES ($1, lower($2), $3, $4, $5, 'local')
     RETURNING id, store_id, email, name, role, status, auth_source`,
    [storeId, u.email, u.name ?? null, await hashPassword(u.password), u.role],
  );
}

export type { CurrentUser };
