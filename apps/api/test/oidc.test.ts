import { generateKeyPair, exportJWK, SignJWT } from "jose";
import { beforeAll, describe, expect, it } from "vitest";
import { Agent, freshApp, setupStore, userAgent } from "./helpers.js";
import { secret } from "./secrets.js";

const ISSUER = "https://idp.example.com";
const PUBLIC = "https://apps.example.com";
let privateKey: CryptoKey;
let jwks: { keys: unknown[] };

beforeAll(async () => {
  const pair = await generateKeyPair("RS256");
  privateKey = pair.privateKey;
  jwks = { keys: [{ ...(await exportJWK(pair.publicKey)), kid: "k1", alg: "RS256", use: "sig" }] };
});

/** A stand-in identity provider: discovery, signing keys, and a token endpoint that mints whatever ID token the test set up. */
function idp(claims: () => Record<string, unknown>, over: { nonce?: string; audience?: string } = {}) {
  const seen: { nonce?: string; challenge?: string } = {};
  const fetcher = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    if (url === `${ISSUER}/.well-known/openid-configuration`) {
      return Response.json({ issuer: ISSUER, authorization_endpoint: `${ISSUER}/authorize`, token_endpoint: `${ISSUER}/token`, jwks_uri: `${ISSUER}/keys` });
    }
    if (url === `${ISSUER}/keys`) return Response.json(jwks);
    if (url === `${ISSUER}/token`) {
      const form = new URLSearchParams(String(init?.body));
      if (form.get("grant_type") !== "authorization_code" || !form.get("code_verifier") || form.get("client_secret") !== secret("oidc")) return new Response("bad", { status: 400 });
      const jwt = await new SignJWT({ ...claims(), nonce: over.nonce ?? seen.nonce })
        .setProtectedHeader({ alg: "RS256", kid: "k1" }).setIssuer(ISSUER).setAudience(over.audience ?? "kofra-client").setIssuedAt().setExpirationTime("5m").sign(privateKey);
      return Response.json({ id_token: jwt, access_token: "x", token_type: "Bearer" });
    }
    return new Response("not found", { status: 404 });
  }) as typeof fetch;
  return { fetcher, seen };
}

const OIDC = { issuer: ISSUER, clientId: "kofra-client", clientSecret: secret("oidc"), label: "Acme SSO", scopes: "openid email profile", groupsClaim: "groups", allowedDomains: [] as string[], adminGroup: undefined as string | undefined, publisherGroup: undefined as string | undefined };

async function boot(claims: () => Record<string, unknown>, cfg: Partial<typeof OIDC> = {}, over = {}) {
  const provider = idp(claims, over);
  const { app } = await freshApp({ publicUrl: PUBLIC, oidc: { ...OIDC, ...cfg } }, { fetch: provider.fetcher });
  const admin = await setupStore(app);
  return { app, admin, provider };
}

/** Walks the browser through start → provider → callback. */
async function signIn(app: Awaited<ReturnType<typeof boot>>["app"], provider: ReturnType<typeof idp>, tweak: { state?: string } = {}) {
  const start = await app.inject({ method: "GET", url: "/api/v1/auth/oidc/start?next=/browse" });
  expect(start.statusCode).toBe(302);
  const to = new URL(String(start.headers.location));
  expect(to.origin + to.pathname).toBe(`${ISSUER}/authorize`);
  expect(to.searchParams.get("code_challenge_method")).toBe("S256");
  expect(to.searchParams.get("redirect_uri")).toBe(`${PUBLIC}/api/v1/auth/oidc/callback`);
  provider.seen.nonce = to.searchParams.get("nonce")!;
  const cookie = (Array.isArray(start.headers["set-cookie"]) ? start.headers["set-cookie"] : [String(start.headers["set-cookie"])]).map((c) => c.split(";")[0]).join("; ");
  const cb = await app.inject({ method: "GET", url: `/api/v1/auth/oidc/callback?code=abc&state=${tweak.state ?? to.searchParams.get("state")}`, headers: { cookie } });
  const session = (Array.isArray(cb.headers["set-cookie"]) ? cb.headers["set-cookie"] : [String(cb.headers["set-cookie"] ?? "")]).find((c) => c.startsWith("kofra_session="));
  const agent = new Agent(app);
  if (session && !session.startsWith("kofra_session=;")) agent.cookie = session.split(";")[0]!;
  return { cb, agent };
}

describe("single sign-on (OpenID Connect)", () => {
  it("signs a new person in as a member and sends them back where they were going", async () => {
    const { app, provider } = await boot(() => ({ sub: "u-1", email: "Ana@Example.com", email_verified: true, name: "Ana Diaz" }));
    expect((await app.inject({ method: "GET", url: "/api/v1/auth/methods" })).json().oidc).toEqual({ label: "Acme SSO" });
    const { cb, agent } = await signIn(app, provider);
    expect(cb.statusCode).toBe(302);
    expect(cb.headers.location).toBe("/browse");
    const me = (await agent.get("/api/v1/me")).json().user;
    expect(me).toMatchObject({ email: "ana@example.com", name: "Ana Diaz", role: "member", authSource: "oidc" });
    // Coming back again finds the same person.
    const again = await signIn(app, provider);
    expect((await again.agent.get("/api/v1/me")).json().user.id).toBe(me.id);
    // The username is the company account name and can't be changed.
    expect((await agent.get("/api/v1/auth/session")).json().user).toMatchObject({ username: "ana", profileComplete: false });
  });

  it("takes the username from the sign-in name the provider gives", async () => {
    const { app, provider } = await boot(() => ({ sub: "u-9", email: "ana.diaz@example.com", email_verified: true, preferred_username: "ADiaz@corp.example.com" }));
    const { agent } = await signIn(app, provider);
    expect((await agent.get("/api/v1/me/profile")).json()).toMatchObject({ username: "adiaz", email: "ana.diaz@example.com", authSource: "oidc" });
  });

  it("links an existing account with the same verified email and keeps its role", async () => {
    const { app, admin, provider } = await boot(() => ({ sub: "u-2", email: "pat@example.com", email_verified: true }));
    await userAgent(app, admin, "pat@example.com", "publisher");
    const { agent } = await signIn(app, provider);
    expect((await agent.get("/api/v1/me")).json().user).toMatchObject({ email: "pat@example.com", role: "publisher" });
  });

  it("maps groups to roles when group settings are given", async () => {
    const { app, provider } = await boot(() => ({ sub: "u-3", email: "root@example.com", email_verified: true, groups: ["kofra-admins"] }), { adminGroup: "kofra-admins" });
    expect((await (await signIn(app, provider)).agent.get("/api/v1/me")).json().user.role).toBe("admin");
  });

  it.each([
    ["an unverified email", { sub: "u-4", email: "x@example.com", email_verified: false }, {}, {}, "unverified"],
    ["a domain that isn't allowed", { sub: "u-5", email: "x@other.com", email_verified: true }, { allowedDomains: ["example.com"] }, {}, "domain"],
    ["a token for another app", { sub: "u-6", email: "x@example.com", email_verified: true }, {}, { audience: "someone-else" }, "failed"],
    ["a wrong nonce", { sub: "u-7", email: "x@example.com", email_verified: true }, {}, { nonce: "forged" }, "failed"],
  ])("refuses %s", async (_name, claims, cfg, over, code) => {
    const { app, provider } = await boot(() => claims, cfg, over);
    const { cb, agent } = await signIn(app, provider);
    expect(cb.headers.location).toBe(`/login?sso_error=${code}`);
    expect((await agent.get("/api/v1/me")).statusCode).toBe(401);
  });

  it("refuses a callback with the wrong state or no cookie, and disabled accounts", async () => {
    const { app, admin, provider } = await boot(() => ({ sub: "u-8", email: "dee@example.com", email_verified: true }));
    expect((await signIn(app, provider, { state: "forged" })).cb.headers.location).toBe("/login?sso_error=expired");
    expect((await app.inject({ method: "GET", url: "/api/v1/auth/oidc/callback?code=abc&state=x" })).headers.location).toBe("/login?sso_error=expired");
    const first = await signIn(app, provider);
    const id = (await first.agent.get("/api/v1/me")).json().user.id;
    await admin.patch(`/api/v1/users/${id}`, { status: "disabled" });
    expect((await signIn(app, provider)).cb.headers.location).toBe("/login?sso_error=disabled");
  });

  it("only follows relative addresses after sign-in, and requires everyone to sign in", async () => {
    const { app, provider } = await boot(() => ({ sub: "u-9", email: "eve@example.com", email_verified: true }));
    const start = await app.inject({ method: "GET", url: "/api/v1/auth/oidc/start?next=//evil.example" });
    provider.seen.nonce = new URL(String(start.headers.location)).searchParams.get("nonce")!;
    const cookie = (Array.isArray(start.headers["set-cookie"]) ? start.headers["set-cookie"] : [String(start.headers["set-cookie"])]).map((c) => c.split(";")[0]).join("; ");
    const state = new URL(String(start.headers.location)).searchParams.get("state");
    const cb = await app.inject({ method: "GET", url: `/api/v1/auth/oidc/callback?code=abc&state=${state}`, headers: { cookie } });
    expect(cb.headers.location).toBe("/");
    expect((await app.inject({ method: "GET", url: "/api/v1/apps" })).statusCode).toBe(401);
  });
});
