import { randomBytes } from "node:crypto";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { type CacheProvider, SAML, type Profile, ValidateInResponseTo, generateServiceProviderMetadata } from "@node-saml/node-saml";
import type { SamlConfig } from "./config.js";
import type { Db } from "./db.js";
import { auditSignInFailure, createSession } from "./auth.js";
import { type Ctx, HttpError } from "./http.js";
import { upsertSsoUser } from "./oidc.js";
import { setAccountUsername } from "./profile.js";

/*
 * Single sign-on with SAML 2.0, for companies whose identity provider speaks SAML rather than OpenID
 * Connect (ADFS, Shibboleth, older Okta and Entra ID set-ups, PingFederate...).
 *
 * Kofra sends people to the provider with a sign-in request (HTTP-Redirect) and takes the answer at
 * its assertion consumer service (HTTP-POST). An answer is only accepted when:
 *  - it is signed by one of the provider's certificates set here;
 *  - it answers a request this server made in the last few minutes, from this browser (a short-lived
 *    encrypted cookie carries a nonce that must come back as the RelayState);
 *  - its audience is this store, its times are current, and its assertion hasn't been used before.
 * Requests and used assertions are kept in the database, so this works with several servers too.
 */

const COOKIE = "kofra_saml";
const WINDOW_MS = 10 * 60_000;
const safeNext = (n: unknown) => (typeof n === "string" && n.startsWith("/") && !n.startsWith("//") && !n.startsWith("/\\") ? n : "/");
interface Attempt { nonce: string; next: string; exp: number }

/** node-saml's cache, kept in the database: pending request IDs and used assertion IDs. */
export function dbCache(db: Db, ttlMs = WINDOW_MS): CacheProvider {
  const sweep = () => db.query("DELETE FROM saml_cache WHERE expires_at < now()");
  return {
    async saveAsync(key, value) {
      await sweep();
      await db.query("INSERT INTO saml_cache (key, value, expires_at) VALUES ($1, $2, now() + make_interval(secs => $3)) ON CONFLICT (key) DO UPDATE SET value = $2, expires_at = EXCLUDED.expires_at", [key, value, ttlMs / 1000]);
      return { value, createdAt: Date.now() };
    },
    async getAsync(key) {
      return (await db.one<{ value: string }>("SELECT value FROM saml_cache WHERE key = $1 AND expires_at > now()", [key]))?.value ?? null;
    },
    async removeAsync(key) {
      if (!key) return null;
      return (await db.one<{ value: string }>("DELETE FROM saml_cache WHERE key = $1 RETURNING value", [key]))?.value ?? null;
    },
    async consumeAsync(key) {
      return (await db.one<{ value: string }>("DELETE FROM saml_cache WHERE key = $1 AND expires_at > now() RETURNING value", [key]))?.value ?? null;
    },
    async saveIfAbsentAsync(key, value, expiresAtMs) {
      await sweep();
      const row = await db.one("INSERT INTO saml_cache (key, value, expires_at) VALUES ($1, $2, to_timestamp($3::double precision / 1000)) ON CONFLICT (key) DO NOTHING RETURNING key", [key, value, expiresAtMs]);
      return !!row;
    },
  };
}

/** The first value of an attribute, whether the provider sends one value or a list. */
const first = (v: unknown): string | undefined => {
  const x = Array.isArray(v) ? v[0] : v;
  return typeof x === "string" && x.trim() ? x.trim() : undefined;
};
const list = (v: unknown): string[] => (Array.isArray(v) ? v : v === undefined || v === null ? [] : [v]).filter((x): x is string => typeof x === "string");

/** Common attribute names for an email address, used when none is set. */
const EMAIL_ATTRIBUTES = ["email", "mail", "emailAddress", "urn:oid:0.9.2342.19200300.100.1.3", "http://schemas.xmlsoap.org/ws/2005/05/identity/claims/emailaddress", "http://schemas.xmlsoap.org/ws/2005/05/identity/claims/upn"];
const NAME_ATTRIBUTES = ["displayName", "name", "cn", "urn:oid:2.16.840.1.113730.3.1.241", "http://schemas.microsoft.com/identity/claims/displayname", "http://schemas.xmlsoap.org/ws/2005/05/identity/claims/name"];
const GROUP_FALLBACKS = ["http://schemas.microsoft.com/ws/2008/06/identity/claims/groups", "http://schemas.microsoft.com/ws/2008/06/identity/claims/role", "memberOf"];

/** Reads who the provider vouched for from a verified profile. */
export function identityOf(cfg: SamlConfig, p: Profile) {
  const pick = (names: string[]) => names.map((n) => first(p[n])).find(Boolean);
  const nameId = typeof p.nameID === "string" ? p.nameID.trim() : "";
  const email = (cfg.emailAttribute ? first(p[cfg.emailAttribute]) : pick(EMAIL_ATTRIBUTES)) ?? (/^[^@\s]+@[^@\s]+$/.test(nameId) ? nameId : "");
  const name = cfg.nameAttribute ? first(p[cfg.nameAttribute]) : pick(NAME_ATTRIBUTES);
  let groups = list(p[cfg.groupsAttribute]);
  if (!groups.length && cfg.groupsAttribute === "groups") groups = GROUP_FALLBACKS.flatMap((n) => list(p[n]));
  return { subject: nameId || email, email: email.toLowerCase(), name, groups, account: email || nameId };
}

export function samlRoutes(app: FastifyInstance, ctx: Ctx) {
  const cfg = ctx.config.saml;
  if (!cfg) return;
  const base = () => {
    if (!ctx.config.publicUrl) throw new HttpError(503, "Single sign-on needs the store's public address", "Set KOFRA_PUBLIC_URL to the address people use, such as https://apps.example.com.");
    return `${ctx.config.publicUrl}/api/v1/auth/saml`;
  };
  let saml: SAML | undefined;
  const client = () => {
    if (saml) return saml;
    saml = new SAML({
      entryPoint: cfg.entryPoint,
      idpCert: cfg.idpCerts,
      idpIssuer: cfg.idpIssuer,
      issuer: cfg.entityId ?? `${base()}/metadata`,
      callbackUrl: `${base()}/acs`,
      audience: cfg.entityId ?? `${base()}/metadata`,
      identifierFormat: null,
      disableRequestedAuthnContext: true,
      // Either the whole response or the assertion must carry a valid signature; providers differ in which they sign.
      wantAuthnResponseSigned: false,
      wantAssertionsSigned: false,
      acceptedClockSkewMs: 60_000,
      validateInResponseTo: ValidateInResponseTo.always,
      requestIdExpirationPeriodMs: WINDOW_MS,
      rejectReplayedAssertions: true,
      cacheProvider: dbCache(ctx.db),
    } as ConstructorParameters<typeof SAML>[0]);
    return saml;
  };

  const cookiePath = `${ctx.config.basePath}/api/v1/auth/saml`;
  const secure = () => ctx.config.publicUrl?.startsWith("https://") ?? false;
  const fail = async (req: FastifyRequest, reply: FastifyReply, code: string, name?: string) => {
    const store = await ctx.store().catch(() => undefined);
    if (store) await auditSignInFailure(ctx, req, { storeId: store.id, name: name ?? "", method: "saml", reason: code });
    return reply.clearCookie(COOKIE, { path: cookiePath }).redirect(`/login?sso_error=${code}`, 303);
  };

  /** This store's details for the identity provider: entity ID, where answers go, and the name ID it wants. */
  app.get("/api/v1/auth/saml/metadata", async (_req, reply) => {
    const xml = generateServiceProviderMetadata({
      issuer: cfg.entityId ?? `${base()}/metadata`,
      callbackUrl: `${base()}/acs`,
      identifierFormat: "urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress",
      wantAssertionsSigned: true,
    });
    return reply.type("application/samlmetadata+xml; charset=utf-8").header("content-disposition", 'inline; filename="kofra-saml-metadata.xml"').send(xml);
  });

  app.get<{ Querystring: { next?: string } }>("/api/v1/auth/saml/start", async (req, reply) => {
    const a: Attempt = { nonce: randomBytes(16).toString("base64url"), next: safeNext(req.query.next), exp: Date.now() + WINDOW_MS };
    let url: string;
    try { url = await client().getAuthorizeUrlAsync(a.nonce, undefined, {}); } catch (err) {
      req.log.warn({ err: String(err) }, "could not start SAML sign-in");
      return fail(req, reply, "failed");
    }
    // The answer comes back as a POST from the provider's site, so the cookie must be allowed on that
    // request: SameSite=None over https. Over plain http that only works when the provider is on the same site.
    reply.setCookie(COOKIE, ctx.secrets.encrypt(JSON.stringify(a)), { path: cookiePath, httpOnly: true, sameSite: secure() ? "none" : "lax", secure: secure(), maxAge: WINDOW_MS / 1000 });
    return reply.redirect(url);
  });

  // Only this route takes form posts, so no other route starts accepting them.
  app.register(async (sub) => {
    sub.addContentTypeParser("application/x-www-form-urlencoded", { parseAs: "string", bodyLimit: 512 * 1024 }, (_req, body, done) => {
      done(null, Object.fromEntries(new URLSearchParams(body as string)));
    });
    sub.post<{ Body: Record<string, string> | undefined }>("/api/v1/auth/saml/acs", async (req, reply) => {
      const sealed = req.cookies?.[COOKIE];
      let a: Attempt | undefined;
      try { a = sealed ? (JSON.parse(ctx.secrets.decrypt(sealed) ?? "") as Attempt) : undefined; } catch { a = undefined; }
      const body = req.body ?? {};
      if (!a || a.exp < Date.now() || typeof body.SAMLResponse !== "string" || body.RelayState !== a.nonce) return fail(req, reply, "expired");

      let profile: Profile | null;
      try {
        ({ profile } = await client().validatePostResponseAsync({ SAMLResponse: body.SAMLResponse }));
      } catch (err) {
        const msg = String((err as Error)?.message ?? err);
        req.log.warn({ err: msg }, "SAML sign-in refused");
        return fail(req, reply, /Responder|AuthnFailed|RequestDenied/i.test(msg) ? "denied" : "failed");
      }
      if (!profile) return fail(req, reply, "failed");

      const id = identityOf(cfg, profile);
      if (!/^[^@\s]+@[^@\s]+$/.test(id.email)) return fail(req, reply, "noemail", id.subject);
      if (cfg.allowedDomains.length && !cfg.allowedDomains.includes(id.email.split("@")[1]!)) return fail(req, reply, "domain", id.email);
      try {
        const store = await ctx.store();
        if (!store) throw new HttpError(503, "Store is not set up yet");
        const user = await upsertSsoUser(ctx, store.id, "saml", cfg, id);
        await setAccountUsername(ctx.db, store.id, user.id, id.account);
        if (user.status !== "active") return fail(req, reply, "disabled", id.email);
        reply.clearCookie(COOKIE, { path: cookiePath });
        await createSession(ctx, reply, req, user, "saml");
        // A 303 turns the provider's POST into a GET of the page.
        return reply.redirect(a.next, 303);
      } catch (err) {
        req.log.warn({ err: String(err) }, "SAML sign-in failed");
        return fail(req, reply, "failed", id.email);
      }
    });
  });
}
