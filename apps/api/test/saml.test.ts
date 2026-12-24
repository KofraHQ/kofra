import { generateKeyPairSync, type KeyObject } from "node:crypto";
import { readFileSync } from "node:fs";
import { inflateRawSync } from "node:zlib";
import { SignedXml } from "xml-crypto";
import { beforeAll, describe, expect, it } from "vitest";
import type { SamlConfig } from "../src/config.js";
import { validate } from "../src/server-settings.js";
import { Agent, freshApp, setupStore, TOKEN } from "./helpers.js";
import { secret } from "./secrets.js";

const PUBLIC = "https://apps.example.com";
const IDP = "https://idp.example.com/saml";
const ACS = `${PUBLIC}/api/v1/auth/saml/acs`;
const ENTITY = `${PUBLIC}/api/v1/auth/saml/metadata`;

// Keys are made for each run, so no private key is kept in the repository.
let idpKey: KeyObject, idpPublic: string, otherKey: KeyObject;
beforeAll(() => {
  const pair = generateKeyPairSync("rsa", { modulusLength: 2048 });
  idpKey = pair.privateKey;
  idpPublic = pair.publicKey.export({ type: "spki", format: "pem" }).toString();
  otherKey = generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey;
});

const SAML: SamlConfig = { entryPoint: `${IDP}/sso`, idpCerts: [], idpIssuer: IDP, label: "Acme SAML", groupsAttribute: "groups", allowedDomains: [] };

async function boot(cfg: Partial<SamlConfig> = {}) {
  const { app, db } = await freshApp({ publicUrl: PUBLIC, saml: { ...SAML, idpCerts: [idpPublic], ...cfg } });
  const admin = await setupStore(app);
  return { app, db, admin };
}

const iso = (ms = 0) => new Date(Date.now() + ms).toISOString();
const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/"/g, "&quot;");

/** What a provider would answer, signed on the assertion as most providers do. */
function response(o: { inResponseTo: string; nameId: string; attrs?: Record<string, string[]>; key?: KeyObject; audience?: string; issuer?: string; assertionId?: string }) {
  const attrs = Object.entries(o.attrs ?? {}).map(([n, vs]) =>
    `<saml:Attribute Name="${esc(n)}">${vs.map((v) => `<saml:AttributeValue>${esc(v)}</saml:AttributeValue>`).join("")}</saml:Attribute>`).join("");
  const issuer = o.issuer ?? IDP;
  const xml = `<samlp:Response xmlns:samlp="urn:oasis:names:tc:SAML:2.0:protocol" xmlns:saml="urn:oasis:names:tc:SAML:2.0:assertion" ID="_r${Math.random().toString(36).slice(2)}" Version="2.0" IssueInstant="${iso()}" Destination="${ACS}" InResponseTo="${o.inResponseTo}">`
    + `<saml:Issuer>${issuer}</saml:Issuer><samlp:Status><samlp:StatusCode Value="urn:oasis:names:tc:SAML:2.0:status:Success"/></samlp:Status>`
    + `<saml:Assertion ID="${o.assertionId ?? `_a${Math.random().toString(36).slice(2)}`}" Version="2.0" IssueInstant="${iso()}"><saml:Issuer>${issuer}</saml:Issuer>`
    + `<saml:Subject><saml:NameID Format="urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress">${esc(o.nameId)}</saml:NameID>`
    + `<saml:SubjectConfirmation Method="urn:oasis:names:tc:SAML:2.0:cm:bearer"><saml:SubjectConfirmationData NotOnOrAfter="${iso(300_000)}" Recipient="${ACS}" InResponseTo="${o.inResponseTo}"/></saml:SubjectConfirmation></saml:Subject>`
    + `<saml:Conditions NotBefore="${iso(-60_000)}" NotOnOrAfter="${iso(300_000)}"><saml:AudienceRestriction><saml:Audience>${o.audience ?? ENTITY}</saml:Audience></saml:AudienceRestriction></saml:Conditions>`
    + `<saml:AuthnStatement AuthnInstant="${iso()}" SessionIndex="_s1"><saml:AuthnContext><saml:AuthnContextClassRef>urn:oasis:names:tc:SAML:2.0:ac:classes:PasswordProtectedTransport</saml:AuthnContextClassRef></saml:AuthnContext></saml:AuthnStatement>`
    + `<saml:AttributeStatement>${attrs}</saml:AttributeStatement></saml:Assertion></samlp:Response>`;
  const sig = new SignedXml({ privateKey: o.key ?? idpKey, signatureAlgorithm: "http://www.w3.org/2001/04/xmldsig-more#rsa-sha256", canonicalizationAlgorithm: "http://www.w3.org/2001/10/xml-exc-c14n#" });
  sig.addReference({ xpath: "//*[local-name(.)='Assertion']", digestAlgorithm: "http://www.w3.org/2001/04/xmlenc#sha256", transforms: ["http://www.w3.org/2000/09/xmldsig#enveloped-signature", "http://www.w3.org/2001/10/xml-exc-c14n#"] });
  sig.computeSignature(xml, { location: { reference: "//*[local-name(.)='Assertion']/*[local-name(.)='Issuer']", action: "after" } });
  return Buffer.from(sig.getSignedXml()).toString("base64");
}

const cookiesOf = (h: string | string[] | number | undefined) => (Array.isArray(h) ? h : h ? [String(h)] : []);

/** Start → provider → back to the store, as the browser would. */
async function signIn(app: Awaited<ReturnType<typeof boot>>["app"], make: (requestId: string) => string, tweak: { relay?: string; noCookie?: boolean } = {}) {
  const start = await app.inject({ method: "GET", url: "/api/v1/auth/saml/start?next=/browse" });
  expect(start.statusCode).toBe(302);
  const to = new URL(String(start.headers.location));
  expect(to.origin + to.pathname).toBe(`${IDP}/sso`);
  const request = inflateRawSync(Buffer.from(to.searchParams.get("SAMLRequest")!, "base64")).toString("utf8");
  const requestId = /\sID="([^"]+)"/.exec(request)![1]!;
  expect(request).toContain(`AssertionConsumerServiceURL="${ACS}"`);
  const startCookie = cookiesOf(start.headers["set-cookie"]).find((c) => c.startsWith("kofra_saml="))!;
  expect(startCookie).toMatch(/SameSite=None/i);
  expect(startCookie).toMatch(/Secure/i);
  const form = new URLSearchParams({ SAMLResponse: make(requestId), RelayState: tweak.relay ?? to.searchParams.get("RelayState")! });
  const acs = await app.inject({
    method: "POST", url: "/api/v1/auth/saml/acs", payload: form.toString(),
    headers: { "content-type": "application/x-www-form-urlencoded", origin: new URL(IDP).origin, ...(tweak.noCookie ? {} : { cookie: startCookie.split(";")[0]! }) },
  });
  const session = cookiesOf(acs.headers["set-cookie"]).find((c) => c.startsWith("kofra_session=") && !c.startsWith("kofra_session=;"));
  const agent = new Agent(app);
  if (session) agent.cookie = session.split(";")[0]!;
  return { acs, agent, form, startCookie, requestId };
}

describe("SAML single sign-on", () => {
  it("publishes this store's metadata and offers the button", async () => {
    const { app } = await boot();
    const meta = await app.inject({ method: "GET", url: "/api/v1/auth/saml/metadata" });
    expect(meta.statusCode).toBe(200);
    expect(meta.headers["content-type"]).toMatch(/samlmetadata\+xml/);
    expect(meta.body).toContain(`entityID="${ENTITY}"`);
    expect(meta.body).toContain(`Location="${ACS}"`);
    const methods = (await app.inject({ method: "GET", url: "/api/v1/auth/methods" })).json();
    expect(methods.saml).toEqual({ label: "Acme SAML" });
  });

  it("signs people in, sets their role from groups, and records it", async () => {
    const { app, db } = await boot({ adminGroup: "kofra-admins", publisherGroup: "kofra-publishers" });
    const { acs, agent } = await signIn(app, (id) => response({ inResponseTo: id, nameId: "jdoe@acme.com", attrs: { displayName: ["Jane Doe"], groups: ["staff", "kofra-publishers"] } }));
    expect(acs.statusCode).toBe(303);
    expect(acs.headers.location).toBe("/browse");
    const me = (await agent.get("/api/v1/auth/session")).json().user;
    expect(me).toMatchObject({ email: "jdoe@acme.com", name: "Jane Doe", role: "publisher", authSource: "saml", username: "jdoe" });
    const ev = await db.one<{ action: string; target: string; details: { method: string } }>("SELECT action, target, details FROM audit_events WHERE action = 'auth.sign_in' AND target = 'jdoe@acme.com'");
    expect(ev?.details.method).toBe("saml");

    // Signing in again finds the same account through the provider's ID, and the groups move the role.
    const again = await signIn(app, (id) => response({ inResponseTo: id, nameId: "jdoe@acme.com", attrs: { groups: ["kofra-admins"] } }));
    expect((await again.agent.get("/api/v1/auth/session")).json().user).toMatchObject({ id: me.id, role: "admin" });
  });

  it("links an existing account with the same email", async () => {
    const { app, admin } = await boot();
    const made = (await admin.post("/api/v1/users", { email: "sam@acme.com", name: "Sam", role: "publisher", password: secret("user") })).json();
    const { agent } = await signIn(app, (id) => response({ inResponseTo: id, nameId: "sam@acme.com" }));
    expect((await agent.get("/api/v1/auth/session")).json().user).toMatchObject({ id: made.user?.id ?? made.id, role: "publisher" });
  });

  it("refuses answers that aren't signed by the provider", async () => {
    const { app, db } = await boot();
    const { acs, agent } = await signIn(app, (id) => response({ inResponseTo: id, nameId: "eve@acme.com", key: otherKey }));
    expect(acs.statusCode).toBe(303);
    expect(acs.headers.location).toBe("/login?sso_error=failed");
    expect(agent.cookie).toBe("");
    expect(await db.one("SELECT 1 FROM users WHERE email = 'eve@acme.com'")).toBeUndefined();
    expect(await db.one("SELECT 1 FROM audit_events WHERE action = 'auth.sign_in_failed' AND details->>'method' = 'saml'")).toBeTruthy();
  });

  it("refuses an answer for another store, from another provider, or for a request it didn't make", async () => {
    const { app } = await boot();
    const other = await signIn(app, (id) => response({ inResponseTo: id, nameId: "a@acme.com", audience: "https://elsewhere.example.com" }));
    expect(other.acs.headers.location).toBe("/login?sso_error=failed");
    const wrongIdp = await signIn(app, (id) => response({ inResponseTo: id, nameId: "a@acme.com", issuer: "https://evil.example.com" }));
    expect(wrongIdp.acs.headers.location).toBe("/login?sso_error=failed");
    const unasked = await signIn(app, () => response({ inResponseTo: "_not-ours", nameId: "a@acme.com" }));
    expect(unasked.acs.headers.location).toBe("/login?sso_error=failed");
  });

  it("accepts each answer once, and only in the browser that asked", async () => {
    const { app } = await boot();
    const first = await signIn(app, (id) => response({ inResponseTo: id, nameId: "jo@acme.com", assertionId: "_once" }));
    expect(first.acs.headers.location).toBe("/browse");
    // The same answer posted again (someone copied it): the request was used up.
    const replay = await app.inject({ method: "POST", url: "/api/v1/auth/saml/acs", payload: first.form.toString(), headers: { "content-type": "application/x-www-form-urlencoded", cookie: first.startCookie.split(";")[0]! } });
    expect(replay.headers.location).toBe("/login?sso_error=failed");
    // Without the cookie from the start, or with someone else's RelayState: another browser's sign-in.
    const noCookie = await signIn(app, (id) => response({ inResponseTo: id, nameId: "jo@acme.com" }), { noCookie: true });
    expect(noCookie.acs.headers.location).toBe("/login?sso_error=expired");
    const relay = await signIn(app, (id) => response({ inResponseTo: id, nameId: "jo@acme.com" }), { relay: "someone-else" });
    expect(relay.acs.headers.location).toBe("/login?sso_error=expired");
  });

  it("only lets allowed email domains in, and needs an email", async () => {
    const { app } = await boot({ allowedDomains: ["acme.com"] });
    const outside = await signIn(app, (id) => response({ inResponseTo: id, nameId: "x@other.org" }));
    expect(outside.acs.headers.location).toBe("/login?sso_error=domain");
    const opaque = await signIn(app, (id) => response({ inResponseTo: id, nameId: "S-1-5-21-12345" }));
    expect(opaque.acs.headers.location).toBe("/login?sso_error=noemail");
    const byAttr = await signIn(app, (id) => response({ inResponseTo: id, nameId: "S-1-5-21-777", attrs: { "http://schemas.xmlsoap.org/ws/2005/05/identity/claims/emailaddress": ["Kim@Acme.com"] } }));
    expect(byAttr.acs.headers.location).toBe("/browse");
    expect((await byAttr.agent.get("/api/v1/auth/session")).json().user.email).toBe("kim@acme.com");
  });

  it("is set up in the settings console, which checks the certificate", async () => {
    // A certificate only (its key was thrown away), valid for a hundred years.
    const cert = readFileSync(new URL("./fixtures/saml-idp-cert.b64", import.meta.url), "utf8").trim();
    expect(validate({ KOFRA_SAML_ENTRY_POINT: "https://idp/sso" }).KOFRA_SAML_IDP_CERT).toMatch(/Needed/);
    expect(validate({ KOFRA_SAML_ENTRY_POINT: "https://idp/sso", KOFRA_SAML_IDP_CERT: "not a certificate" }).KOFRA_SAML_IDP_CERT).toMatch(/isn't a certificate/);
    expect(validate({ KOFRA_SAML_ENTRY_POINT: "https://idp/sso", KOFRA_SAML_IDP_CERT: `${cert}, ${cert}` })).toEqual({});
    const { app } = await freshApp();
    const t = { "x-setup-token": TOKEN };
    const test = await new Agent(app).req("POST", "/api/v1/server-settings/test/saml", { values: { KOFRA_PUBLIC_URL: "https://apps.example.com", KOFRA_SAML_ENTRY_POINT: "https://idp.example.com/sso", KOFRA_SAML_IDP_CERT: cert } }, t);
    expect(test.json()).toMatchObject({ ok: true });
    expect(test.json().message).toMatch(/^Certificate for idp\.example\.com is valid for \d+ more days\. Give the provider https:\/\/apps\.example\.com\/api\/v1\/auth\/saml\/metadata/);
  });
});
