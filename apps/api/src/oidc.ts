import { createHash, randomBytes } from "node:crypto";
import rateLimit from "@fastify/rate-limit";
import type { FastifyInstance } from "fastify";
import { createLocalJWKSet, jwtVerify } from "jose";
import { setAccountUsername } from "./profile.js";
import { type Ctx, HttpError, type Role } from "./http.js";
import { auditSignInFailure, createSession } from "./auth.js";
import { limiterOptions } from "./rate-limit.js";

/*
 * Single sign-on with OpenID Connect (authorization code flow with PKCE). Works with Microsoft
 * Entra ID, Google, Okta, Keycloak and anything else that publishes /.well-known/openid-configuration.
 *
 * Nothing about the sign-in attempt is kept on the server: the state, nonce and PKCE verifier travel
 * in a short-lived encrypted cookie. The provider's ID token is verified (signature, issuer,
 * audience, expiry, nonce) before anyone is signed in.
 */

const COOKIE = "kofra_oidc";
const WINDOW_MS = 10 * 60_000;
const b64 = (b: Buffer) => b.toString("base64url");
const sha256b64 = (s: string) => b64(createHash("sha256").update(s).digest());

interface Discovery { authorization_endpoint: string; token_endpoint: string; jwks_uri: string; issuer: string }
interface Attempt { state: string; nonce: string; verifier: string; next: string; exp: number }

const safeNext = (n: unknown) => (typeof n === "string" && n.startsWith("/") && !n.startsWith("//") && !n.startsWith("/\\") ? n : "/");

export function oidcRoutes(app: FastifyInstance, ctx: Ctx) {
  const cfg = ctx.config.oidc;
  if (!cfg) return;
  const doFetch = ctx.fetch ?? fetch;
  const cfgBase = ctx.config.basePath;
  const redirectUri = () => {
    if (!ctx.config.publicUrl) throw new HttpError(503, "Single sign-on needs the store's public address", "Set KOFRA_PUBLIC_URL to the address people use, such as https://apps.example.com.");
    return `${ctx.config.publicUrl}/api/v1/auth/oidc/callback`;
  };

  let discovery: { at: number; doc: Discovery } | undefined;
  async function discover(): Promise<Discovery> {
    if (discovery && Date.now() - discovery.at < 3_600_000) return discovery.doc;
    const res = await doFetch(`${cfg!.issuer}/.well-known/openid-configuration`, { headers: { accept: "application/json" } });
    if (!res.ok) throw new Error(`discovery failed (${res.status})`);
    const doc = (await res.json()) as Discovery;
    if (!doc.authorization_endpoint || !doc.token_endpoint || !doc.jwks_uri) throw new Error("the provider's configuration is incomplete");
    discovery = { at: Date.now(), doc };
    return doc;
  }

  let keys: { at: number; set: ReturnType<typeof createLocalJWKSet> } | undefined;
  async function keySet(uri: string, refresh = false) {
    if (!refresh && keys && Date.now() - keys.at < 600_000) return keys.set;
    const res = await doFetch(uri, { headers: { accept: "application/json" } });
    if (!res.ok) throw new Error(`could not fetch signing keys (${res.status})`);
    keys = { at: Date.now(), set: createLocalJWKSet((await res.json()) as never) };
    return keys.set;
  }

  const fail = async (req: import("fastify").FastifyRequest, reply: import("fastify").FastifyReply, code: string, name?: string) => {
    const store = await ctx.store().catch(() => undefined);
    if (store) await auditSignInFailure(ctx, req, { storeId: store.id, name: name ?? "", method: "oidc", reason: code });
    return reply.clearCookie(COOKIE, { path: cfgBase || "/" }).redirect(`/login?sso_error=${code}`);
  };

  app.get<{ Querystring: { next?: string } }>("/api/v1/auth/oidc/start", async (req, reply) => {
    let doc: Discovery;
    try { doc = await discover(); } catch (err) {
      req.log.warn({ err: String(err) }, "single sign-on provider unreachable");
      return fail(req, reply, "unreachable");
    }
    const a: Attempt = { state: b64(randomBytes(16)), nonce: b64(randomBytes(16)), verifier: b64(randomBytes(32)), next: safeNext(req.query.next), exp: Date.now() + WINDOW_MS };
    const secure = ctx.config.publicUrl?.startsWith("https://") ?? false;
    // lax so the cookie comes back when the provider sends the person to the callback.
    reply.setCookie(COOKIE, ctx.secrets.encrypt(JSON.stringify(a)), { path: `${ctx.config.basePath}/api/v1/auth/oidc`, httpOnly: true, sameSite: "lax", secure, maxAge: WINDOW_MS / 1000 });
    const u = new URL(doc.authorization_endpoint);
    u.search = new URLSearchParams({
      response_type: "code", client_id: cfg.clientId, redirect_uri: redirectUri(), scope: cfg.scopes,
      state: a.state, nonce: a.nonce, code_challenge: sha256b64(a.verifier), code_challenge_method: "S256",
    }).toString();
    return reply.redirect(u.toString());
  });

  app.register(async (scope) => {
    await scope.register(rateLimit, limiterOptions());
    const limit = { config: { rateLimit: { max: 30, timeWindow: "1 minute" } } };
    scope.get<{ Querystring: { code?: string; state?: string; error?: string } }>("/api/v1/auth/oidc/callback", limit, async (req, reply) => {
      const sealed = req.cookies?.[COOKIE];
      let a: Attempt | undefined;
      try { a = sealed ? (JSON.parse(ctx.secrets.decrypt(sealed) ?? "") as Attempt) : undefined; } catch { a = undefined; }
      if (!a || a.exp < Date.now() || !req.query.state || req.query.state !== a.state) return fail(req, reply, "expired");
      if (req.query.error || !req.query.code) return fail(req, reply, req.query.error === "access_denied" ? "denied" : "failed");

      try {
        const doc = await discover();
        const tokenRes = await doFetch(doc.token_endpoint, {
          method: "POST",
          headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
          body: new URLSearchParams({ grant_type: "authorization_code", code: req.query.code, redirect_uri: redirectUri(), client_id: cfg.clientId, client_secret: cfg.clientSecret, code_verifier: a.verifier }),
        });
        if (!tokenRes.ok) throw new Error(`token exchange failed (${tokenRes.status})`);
        const { id_token } = (await tokenRes.json()) as { id_token?: string };
        if (!id_token) throw new Error("the provider returned no ID token");
        const opts = { issuer: doc.issuer ?? cfg.issuer, audience: cfg.clientId, clockTolerance: 60 };
        let claims;
        try { claims = (await jwtVerify(id_token, await keySet(doc.jwks_uri), opts)).payload; }
        catch { claims = (await jwtVerify(id_token, await keySet(doc.jwks_uri, true), opts)).payload; } // keys may have rotated
        if (claims.nonce !== a.nonce) throw new Error("nonce mismatch");

        const email = String(claims.email ?? claims.preferred_username ?? "").trim().toLowerCase();
        if (!/^[^@\s]+@[^@\s]+$/.test(email)) throw new Error("the provider sent no email address");
        if (claims.email_verified === false) return fail(req, reply, "unverified", email);
        if (cfg.allowedDomains.length && !cfg.allowedDomains.includes(email.split("@")[1]!)) return fail(req, reply, "domain", email);

        const store = await ctx.store();
        if (!store) throw new HttpError(503, "Store is not set up yet");
        const raw = claims[cfg.groupsClaim];
        const groups = (Array.isArray(raw) ? raw : typeof raw === "string" ? [raw] : []).map(String);
        const user = await upsertSsoUser(ctx, store.id, "oidc", cfg, { subject: String(claims.sub), email, name: typeof claims.name === "string" ? claims.name : undefined, groups });
        // The username is the company account name: the part before the @ of what the provider signs them in as.
        const account = typeof claims.preferred_username === "string" && claims.preferred_username.trim() ? claims.preferred_username : email;
        await setAccountUsername(ctx.db, store.id, user.id, account);
        if (user.status !== "active") return fail(req, reply, "disabled", email);
        reply.clearCookie(COOKIE, { path: `${ctx.config.basePath}/api/v1/auth/oidc` });
        await createSession(ctx, reply, req, user, "oidc");
        return reply.redirect(a.next);
      } catch (err) {
        req.log.warn({ err: String(err) }, "single sign-on failed");
        return fail(req, reply, "failed");
      }
    });
  });

}

/** What decides someone's role at a single sign-on provider. */
export interface GroupRoles { adminGroup?: string; publisherGroup?: string }

/** Groups decide the role when group settings exist; otherwise the person keeps the role an admin gave them. */
function roleFromGroups(cfg: GroupRoles, groups: string[], current?: Role): Role {
  if (!cfg.adminGroup && !cfg.publisherGroup) return current ?? "member";
  if (cfg.adminGroup && groups.includes(cfg.adminGroup)) return "admin";
  if (cfg.publisherGroup && groups.includes(cfg.publisherGroup)) return "publisher";
  return "member";
}

/**
 * Finds or makes the account for someone a single sign-on provider vouched for. They are matched by the
 * provider's ID for them first, then by email, so an existing account keeps its history.
 */
export async function upsertSsoUser(ctx: Ctx, storeId: string, provider: "oidc" | "saml", cfg: GroupRoles, id: { subject: string; email: string; name?: string; groups: string[] }) {
  const cols = "id, store_id, email, name, role, status, auth_source";
  type Row = { id: string; store_id: string; email: string; name: string | null; role: Role; status: string; auth_source: string };
  const byId = await ctx.db.one<Row>(`SELECT u.${cols.replaceAll(", ", ", u.")} FROM identities i JOIN users u ON u.id = i.user_id WHERE i.store_id = $1 AND i.provider = $3 AND i.subject = $2`, [storeId, id.subject, provider]);
  // An existing account with the same verified email is linked, so people keep their history.
  const existing = byId ?? (await ctx.db.one<Row>(`SELECT ${cols} FROM users WHERE store_id = $1 AND lower(email) = $2`, [storeId, id.email]));
  if (existing) {
    let role = roleFromGroups(cfg, id.groups, existing.role);
    if (role === "member" && existing.role === "publisher" && (await ctx.db.one("SELECT 1 FROM publisher_requests WHERE user_id = $1 AND status = 'approved'", [existing.id]))) role = "publisher";
    await ctx.db.query("INSERT INTO identities (user_id, store_id, provider, subject) VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING", [existing.id, storeId, provider, id.subject]);
    return (await ctx.db.one<Row>(`UPDATE users SET name = coalesce(name, $2), role = $3 WHERE id = $1 RETURNING ${cols}`, [existing.id, id.name ?? null, role]))!;
  }
  const user = (await ctx.db.one<Row>(
    `INSERT INTO users (store_id, email, name, role, auth_source, external_id) VALUES ($1, $2, $3, $4, $6, $5) RETURNING ${cols}`,
    [storeId, id.email, id.name ?? null, roleFromGroups(cfg, id.groups), id.subject, provider],
  ))!;
  await ctx.db.query("INSERT INTO identities (user_id, store_id, provider, subject) VALUES ($1, $2, $3, $4)", [user.id, storeId, provider, id.subject]);
  return user;
}
