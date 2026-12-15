import { createHash } from "node:crypto";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { Client } from "ldapts";
import { z } from "zod";
import type { LdapConfig } from "./config.js";
import type { Db } from "./db.js";
import { type Ctx, type CurrentUser, HttpError, type Role, requireUser } from "./http.js";
import { hashPassword, newToken, verifyPassword } from "./passwords.js";
import { resetAvailable } from "./password.js";

export const SESSION_COOKIE = "kofra_session";
const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

/* ---------------- sessions ---------------- */

export async function createSession(ctx: Ctx, reply: FastifyReply, req: FastifyRequest, user: { id: string; store_id: string }) {
  const token = newToken(32);
  const expires = new Date(Date.now() + ctx.config.sessionDays * 86_400_000);
  await ctx.db.query(
    "INSERT INTO sessions (id, store_id, user_id, user_agent, expires_at) VALUES ($1, $2, $3, $4, $5)",
    [sha256(token), user.store_id, user.id, String(req.headers["user-agent"] ?? "").slice(0, 300), expires],
  );
  await ctx.db.query("UPDATE users SET last_login_at = now() WHERE id = $1", [user.id]);
  const secure = ctx.config.publicUrl?.startsWith("https://") || req.protocol === "https";
  reply.setCookie(SESSION_COOKIE, token, { path: ctx.config.basePath || "/", httpOnly: true, sameSite: "lax", secure, expires });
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
    const row = await ctx.db.one<UserRow & { session_id: string }>(
      `SELECT u.id, u.store_id, u.email, u.name, u.role, u.status, s.id AS session_id
         FROM sessions s JOIN users u ON u.id = s.user_id
        WHERE s.id = $1 AND s.expires_at > now()`,
      [sha256(token)],
    );
    if (row && row.status === "active") {
      req.user = { id: row.id, storeId: row.store_id, email: row.email, name: row.name, role: row.role, via: "session", sessionId: row.session_id };
    }
  });

  // Cookie-authenticated writes must come from this site (CSRF protection on top of SameSite).
  app.addHook("preHandler", async (req) => {
    // A token that can only read must not change anything, whatever route it reaches.
    // Two exceptions: the gallery's search is a POST, and a token may always delete itself (signing an app out).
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

/* ---------------- LDAP / Active Directory ---------------- */

/** RFC 4515 escaping for values placed in a search filter. */
export function escapeLdap(value: string): string {
  return value.replace(/[\\*()\0]/g, (c) => "\\" + c.charCodeAt(0).toString(16).padStart(2, "0"));
}

export interface LdapIdentity {
  dn: string;
  email: string;
  name: string | null;
  groups: string[];
}

export async function ldapAuthenticate(cfg: LdapConfig, username: string, password: string): Promise<LdapIdentity | undefined> {
  if (!password) return undefined; // an empty password would be an anonymous bind
  const tls = cfg.url.startsWith("ldaps://") ? { tlsOptions: { rejectUnauthorized: cfg.tlsRejectUnauthorized } } : {};
  const connect = () => new Client({ url: cfg.url, timeout: 8000, connectTimeout: 8000, ...tls });
  const first = (v: unknown) => (Array.isArray(v) ? v[0] : v) as string | undefined;
  const service = connect();
  try {
    if (cfg.bindDn) await service.bind(cfg.bindDn, cfg.bindPassword ?? "");
    const filter = cfg.userFilter.replaceAll("{{username}}", escapeLdap(username));
    const { searchEntries } = await service.search(cfg.baseDn, {
      scope: "sub",
      filter,
      attributes: ["dn", "uid", cfg.emailAttribute, cfg.nameAttribute, "cn", "memberOf"],
      sizeLimit: 2,
    });
    if (searchEntries.length !== 1) return undefined;
    const entry = searchEntries[0]!;

    // Verify the password by binding as the user on a separate connection.
    const user = connect();
    try {
      await user.bind(entry.dn, password);
    } catch {
      return undefined;
    } finally {
      await user.unbind().catch(() => {});
    }

    // memberOf when the directory provides it (Active Directory, OpenLDAP with the overlay);
    // otherwise look the user up in each configured group.
    const groups = ([] as unknown[]).concat(entry.memberOf ?? []).map(String);
    const lower = new Set(groups.map((g) => g.toLowerCase()));
    for (const group of [cfg.adminGroup, cfg.publisherGroup]) {
      if (!group || lower.has(group.toLowerCase())) continue;
      const uid = first(entry.uid) ?? username;
      const check = `(|(member=${escapeLdap(entry.dn)})(uniqueMember=${escapeLdap(entry.dn)})(memberUid=${escapeLdap(uid)}))`;
      const found = await service.search(group, { scope: "base", filter: check, attributes: ["dn"] }).catch(() => ({ searchEntries: [] }));
      if (found.searchEntries.length) groups.push(group);
    }

    const email = first(entry[cfg.emailAttribute]) ?? (username.includes("@") ? username : `${username}@ldap.local`);
    return { dn: entry.dn, email: String(email).toLowerCase(), name: first(entry[cfg.nameAttribute]) ?? first(entry.cn) ?? null, groups };
  } finally {
    await service.unbind().catch(() => {});
  }
}

export function roleFromGroups(cfg: LdapConfig, groups: string[], current: Role | undefined): Role {
  const has = (g?: string) => !!g && groups.some((x) => x.toLowerCase() === g.toLowerCase());
  if (!cfg.adminGroup && !cfg.publisherGroup) return current ?? "member";
  if (has(cfg.adminGroup)) return "admin";
  if (has(cfg.publisherGroup)) return "publisher";
  return "member";
}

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
  const name = username.toLowerCase();
  const key = `${req.ip}|${name}`;
  throttle(key, name);

  const local = await ctx.db.one<UserRow & { password_hash: string | null; auth_source: string }>(
    "SELECT id, store_id, email, name, role, status, password_hash, auth_source FROM users WHERE store_id = $1 AND lower(email) = lower($2)",
    [store.id, username],
  );
  let user: (UserRow & { auth_source?: string }) | undefined;
  if (local?.auth_source === "local" && local.password_hash && (await verifyPassword(password, local.password_hash))) {
    user = local;
  } else if (ctx.config.ldap && (!local || local.auth_source === "ldap")) {
    const id = await ldapAuthenticate(ctx.config.ldap, username, password).catch((err) => {
      req.log.warn({ err: String(err) }, "LDAP sign-in failed");
      return undefined;
    });
    if (id) user = await upsertLdapUser(ctx.db, store.id, ctx.config.ldap, id);
  }
  if (!user || user.status !== "active") {
    recordFailure(key, name);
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
const NewToken = z.object({
  name: z.string().trim().min(1).max(80),
  scopes: z.array(z.enum(["publish", "read"])).min(1).default(["publish"]),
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
  }));

  app.post("/api/v1/auth/login", async (req, reply) => {
    const { username, password } = Login.parse(req.body);
    const user = await verifyLogin(ctx, req, username, password);
    await createSession(ctx, reply, req, user);
    return { user: publicUser(user) };
  });

  app.post("/api/v1/auth/logout", async (req, reply) => {
    if (req.user?.sessionId) await ctx.db.query("DELETE FROM sessions WHERE id = $1", [req.user.sessionId]);
    reply.clearCookie(SESSION_COOKIE, { path: ctx.config.basePath || "/" });
    return { ok: true };
  });

  /** Like /me, but answers 200 with null when signed out, for pages that check quietly. */
  app.get("/api/v1/auth/session", async (req) => {
    if (!req.user) return { user: null };
    const row = await ctx.db.one<{ auth_source: string }>("SELECT auth_source FROM users WHERE id = $1", [req.user.id]);
    return { user: publicUser({ ...req.user, auth_source: row?.auth_source }) };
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
  if (existing) {
    return (await db.one<UserRow>(
      "UPDATE users SET name = coalesce($2, name), role = $3, external_id = $4, auth_source = 'ldap' WHERE id = $1 RETURNING id, store_id, email, name, role, status, auth_source",
      [existing.id, id.name, role, id.dn],
    ))!;
  }
  return (await db.one<UserRow>(
    `INSERT INTO users (store_id, email, name, role, auth_source, external_id) VALUES ($1, $2, $3, $4, 'ldap', $5)
     RETURNING id, store_id, email, name, role, status, auth_source`,
    [storeId, id.email, id.name, role, id.dn],
  ))!;
}

export async function newLocalUser(db: Db, storeId: string, u: { email: string; name?: string; password: string; role: Role }) {
  return db.one<UserRow>(
    `INSERT INTO users (store_id, email, name, password_hash, role, auth_source) VALUES ($1, lower($2), $3, $4, $5, 'local')
     RETURNING id, store_id, email, name, role, status, auth_source`,
    [storeId, u.email, u.name ?? null, await hashPassword(u.password), u.role],
  );
}

export type { CurrentUser };
