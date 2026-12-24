import { InvalidCredentialsError, UnknownStatusCodeError } from "ldapts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { LDAP_DIRECT_FILTER, LDAP_SEARCH_FILTER, type LdapConfig, ldapFromSettings } from "../src/config.js";
import {
  bindNameFor, clearLdapCache, describeBindError, escapeDn, escapeLdap, filterFor, type LdapClientLike, ldapProbe, ldapSignIn, parseLogin, roleFromGroups, useLdapConnectForTests,
} from "../src/ldap.js";
import { Agent, freshApp, setupStore } from "./helpers.js";
import { blank, secret } from "./secrets.js";

/*
 * Directory sign-in against a pretend Active Directory: a stand-in for the ldapts Client that answers binds and
 * searches the way a domain controller does, including its "data 52e" bind errors, referrals and nested groups.
 */

const BASE = "DC=corp,DC=example,DC=com";
const ADMINS = `CN=Store Admins,OU=Groups,${BASE}`;
const PUBLISHERS = `CN=Store Publishers,OU=Groups,${BASE}`;

interface Person { sam: string; upn: string; dn: string; password: string; mail?: string; name?: string; memberOf?: string[]; nestedIn?: string[]; adCode?: string }
const people: Person[] = [
  { sam: "jdoe", upn: "jdoe@corp.example.com", dn: `CN=John Doe,OU=Staff,${BASE}`, password: secret("jdoe"), mail: "John.Doe@corp.example.com", name: "John Doe", memberOf: [PUBLISHERS] },
  { sam: "boss", upn: "boss@corp.example.com", dn: `CN=The Boss,OU=Staff,${BASE}`, password: secret("boss"), name: "The Boss", nestedIn: [ADMINS] },
  { sam: "ann", upn: "ann@corp.example.com", dn: `CN=Ann Example,OU=Staff,${BASE}`, password: secret("ann"), mail: "ann@corp.example.com", name: "Ann Example" },
  { sam: "locked", upn: "locked@corp.example.com", dn: `CN=Locked Out,OU=Staff,${BASE}`, password: secret("locked"), adCode: "775" },
  { sam: "expired", upn: "expired@corp.example.com", dn: `CN=Old Password,OU=Staff,${BASE}`, password: secret("expired"), adCode: "532" },
];

interface Calls { binds: Array<{ dn: string; password?: string }>; searches: Array<{ base: string; filter?: string; scope?: string }>; unbinds: number; startTls: number; connects: number }

function adError(code: string) {
  return new InvalidCredentialsError(`80090308: LdapErr: DSID-0C090439, comment: AcceptSecurityContext error, data ${code}, v4563\u0000`);
}

/** Values in a filter, unescaped: [[attr, value], ...]. Enough of RFC 4515 for these tests. */
function terms(filter: string): Array<[string, string]> {
  return [...filter.matchAll(/\(([A-Za-z][\w.:-]*?)=((?:[^()\\]|\\[0-9a-fA-F]{2})*)\)/g)].map((m) => [m[1]!.toLowerCase(), m[2]!.replace(/\\([0-9a-f]{2})/gi, (_, h) => String.fromCharCode(parseInt(h, 16)))]);
}

function fakeDirectory(opts: { anonymousSearch?: boolean; referral?: string[]; root?: { defaultNamingContext?: string; namingContexts: string[] } } = {}) {
  const calls: Calls = { binds: [], searches: [], unbinds: 0, startTls: 0, connects: 0 };
  const root = opts.root ?? { defaultNamingContext: BASE, namingContexts: [BASE, `CN=Configuration,${BASE}`] };
  const connect = (): LdapClientLike => {
    calls.connects++;
    let who: Person | "service" | undefined;
    return {
      async bind(dn, password) {
        calls.binds.push({ dn, password });
        if (dn === "CN=svc,OU=Service,DC=corp,DC=example,DC=com" && password === secret("svc")) { who = "service"; return; }
        const p = people.find((x) => [x.upn.toLowerCase(), `corp\\${x.sam}`, x.dn.toLowerCase()].includes(dn.toLowerCase()));
        if (!p) throw adError("525");
        if (password !== p.password) throw adError("52e");
        if (p.adCode) throw adError(p.adCode);
        who = p;
      },
      async search(base, o) {
        calls.searches.push({ base, filter: o.filter, scope: o.scope });
        if (base === "" && o.scope === "base") {
          return { searchEntries: [{ dn: "", defaultNamingContext: root.defaultNamingContext ?? [], namingContexts: root.namingContexts }] };
        }
        if (!who && !opts.anonymousSearch) throw new Error("000004DC: LdapErr: DSID-0C090A5C, comment: In order to perform this operation a successful bind must be completed on the connection.");
        if (opts.referral?.some((b) => base.toLowerCase().endsWith(b.toLowerCase()))) {
          throw new UnknownStatusCodeError(10, `0000202B: RefErr: DSID-0310084A, data 0, 1 access points\n\tref 1: 'other.example.org'\n\u0000`);
        }
        const f = o.filter ?? "";
        if (o.scope === "base" && f.includes("1.2.840.113556.1.4.1941")) {
          const group = terms(f).find(([a]) => a.startsWith("memberof:"))?.[1];
          const p = people.find((x) => x.dn === base);
          return { searchEntries: p && group && p.nestedIn?.includes(group) ? [{ dn: p.dn }] : [] };
        }
        if (o.scope === "base") return { searchEntries: [] }; // OpenLDAP-style group check: AD has no member lists here
        const want = terms(f);
        const hits = people.filter((p) => want.some(([a, v]) =>
          (a === "userprincipalname" && v.toLowerCase() === p.upn.toLowerCase()) ||
          (a === "samaccountname" && v.toLowerCase() === p.sam.toLowerCase()) ||
          (a === "mail" && !!p.mail && v.toLowerCase() === p.mail.toLowerCase()) ||
          (a === "uid" && v.toLowerCase() === p.sam.toLowerCase())));
        return {
          searchEntries: hits.slice(0, o.sizeLimit ?? 1000).map((p) => ({
            dn: p.dn, sAMAccountName: p.sam, userPrincipalName: p.upn, ...(p.mail ? { mail: p.mail } : {}), ...(p.name ? { displayName: p.name } : {}), cn: p.dn.split(",")[0]!.slice(3), memberOf: p.memberOf ?? [],
          })),
        };
      },
      async startTLS() { calls.startTls++; },
      async unbind() { calls.unbinds++; },
    };
  };
  return { calls, deps: { connect } };
}

const direct = (over: Partial<LdapConfig> = {}): LdapConfig => ({
  ...ldapFromSettings((k) => ({ KOFRA_LDAP_URL: "ldap://dc.corp.example.com", KOFRA_LDAP_MODE: "direct", KOFRA_LDAP_BIND_TEMPLATE: "{{username}}@corp.example.com" } as Record<string, string>)[k])!,
  ...over,
});

beforeEach(() => clearLdapCache());
afterEach(() => useLdapConnectForTests(undefined));

describe("escaping", () => {
  it("escapes filter values (RFC 4515)", () => {
    expect(escapeLdap("a*b(c)d\\e\0f")).toBe("a\\2ab\\28c\\29d\\5ce\\00f");
    expect(escapeLdap("x,y+z=w")).toBe("x,y+z=w"); // not special in a filter
  });
  it("escapes DN values (RFC 4514)", () => {
    expect(escapeDn("Doe, John")).toBe("Doe\\, John");
    expect(escapeDn("a+b=c")).toBe("a\\+b\\=c");
    expect(escapeDn("back\\slash")).toBe("back\\\\slash");
    expect(escapeDn("nul\0")).toBe("nul\\00");
    expect(escapeDn('q"<>;')).toBe('q\\"\\<\\>\\;');
    expect(escapeDn(" lead")).toBe("\\ lead");
    expect(escapeDn("#hash")).toBe("\\#hash");
    expect(escapeDn("trail ")).toBe("trail\\ ");
    expect(escapeDn("star*(paren)")).toBe("star*(paren)"); // not special in a DN
  });
  it("puts escaped values into templates and filters", () => {
    const login = parseLogin("o,brien+x=y", "corp.example.com")!;
    expect(bindNameFor("uid={{username}},ou=people,dc=example,dc=com", login)).toBe("uid=o\\,brien\\+x\\=y,ou=people,dc=example,dc=com");
    expect(bindNameFor("{{username}}@corp.example.com", parseLogin("jdoe")!)).toBe("jdoe@corp.example.com");
    expect(bindNameFor("CORP\\{{username}}", parseLogin("jdoe@corp.example.com")!)).toBe("CORP\\jdoe");
    expect(filterFor(LDAP_DIRECT_FILTER, { username: "*)(x=*", upn: "a\\b@c.d" })).toBe("(|(userPrincipalName=a\\5cb@c.d)(sAMAccountName=\\2a\\29\\28x=\\2a)(mail=a\\5cb@c.d))");
  });
});

describe("what people type", () => {
  it("bare name, UPN and DOMAIN\\name all name the same person", () => {
    expect(parseLogin("jdoe", "corp.example.com")).toEqual({ name: "jdoe", upn: "jdoe@corp.example.com" });
    expect(parseLogin("jdoe@Corp.Example.com", "other.example.com")).toEqual({ name: "jdoe", upn: "jdoe@corp.example.com" });
    expect(parseLogin("CORP\\jdoe", "corp.example.com")).toEqual({ name: "jdoe", upn: "jdoe@corp.example.com" });
    expect(parseLogin("  jdoe  ")).toEqual({ name: "jdoe", upn: "jdoe" });
  });
  it("refuses what can't be a name", () => {
    for (const bad of ["", "   ", "a\nb", "CORP\\", "@corp.example.com", "jdoe@bad_domain!", "a\\b\\c", "x\0y"]) expect(parseLogin(bad, "corp.example.com"), JSON.stringify(bad)).toBeUndefined();
  });
});

describe("Active Directory bind errors", () => {
  it("reads the data code", () => {
    expect(describeBindError(adError("52e"))).toMatchObject({ reason: "credentials", code: "52e" });
    expect(describeBindError(adError("775"))).toMatchObject({ reason: "account", userMessage: expect.stringMatching(/locked/) });
    expect(describeBindError(adError("533"))).toMatchObject({ reason: "account", message: expect.stringMatching(/disabled/) });
    expect(describeBindError(adError("533")).userMessage).toBeUndefined(); // disabled looks like a wrong password to the person
    expect(describeBindError(adError("773")).userMessage).toMatch(/expired/);
    expect(describeBindError(new InvalidCredentialsError())).toMatchObject({ reason: "credentials" });
    expect(describeBindError(Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" }))).toMatchObject({ reason: "unavailable" });
  });
});

describe("direct sign-in", () => {
  it("signs in from a bare name, a UPN or DOMAIN\\name, with no service account", async () => {
    for (const typed of ["jdoe", "jdoe@corp.example.com", "CORP\\jdoe"]) {
      const { calls, deps } = fakeDirectory();
      const r = await ldapSignIn(direct(), typed, secret("jdoe"), deps);
      expect(r, typed).toMatchObject({ ok: true, identity: { dn: `CN=John Doe,OU=Staff,${BASE}`, email: "john.doe@corp.example.com", name: "John Doe", groups: [PUBLISHERS] } });
      expect(calls.binds).toEqual([{ dn: "jdoe@corp.example.com", password: secret("jdoe") }]); // one bind, as the person
      expect(calls.connects).toBe(1);
      expect(calls.unbinds).toBe(1);
      // The user search runs on the person's own connection, under the base read from the root DSE.
      const userSearch = calls.searches.find((s) => s.scope === "sub")!;
      expect(userSearch.base).toBe(BASE);
      expect(userSearch.filter).toBe("(|(userPrincipalName=jdoe@corp.example.com)(sAMAccountName=jdoe)(mail=jdoe@corp.example.com))");
    }
  });

  it("works with a DOMAIN\\name template", async () => {
    const { calls, deps } = fakeDirectory();
    const r = await ldapSignIn(direct({ bindTemplate: "CORP\\{{username}}", defaultDomain: "corp.example.com" }), "jdoe", secret("jdoe"), deps);
    expect(r.ok).toBe(true);
    expect(calls.binds[0]!.dn).toBe("CORP\\jdoe");
  });

  it("refuses a wrong password (52e)", async () => {
    const { calls, deps } = fakeDirectory();
    const r = await ldapSignIn(direct(), "jdoe", secret("wrong"), deps);
    expect(r).toMatchObject({ ok: false, reason: "credentials" });
    expect(r.ok === false && r.userMessage).toBeFalsy();
    expect(calls.searches).toHaveLength(0);
    expect(calls.unbinds).toBe(1);
  });

  it("says when the account is locked (775) or the password has expired (532)", async () => {
    const { deps } = fakeDirectory();
    expect(await ldapSignIn(direct(), "locked", secret("locked"), deps)).toMatchObject({ ok: false, reason: "account", userMessage: expect.stringMatching(/locked/) });
    expect(await ldapSignIn(direct(), "expired", secret("expired"), deps)).toMatchObject({ ok: false, reason: "account", userMessage: expect.stringMatching(/expired/) });
  });

  it("never binds with an empty password", async () => {
    const { calls, deps } = fakeDirectory();
    for (const mode of ["direct", "search"] as const) {
      expect(await ldapSignIn(direct({ mode }), "jdoe", "", deps)).toMatchObject({ ok: false, reason: "credentials" });
    }
    expect(calls.connects).toBe(0);
  });

  it("refuses a bind name that would start a SASL exchange", async () => {
    const { calls, deps } = fakeDirectory();
    expect((await ldapSignIn(direct({ bindTemplate: "{{username}}" }), "EXTERNAL", "x-pass-1", deps)).ok).toBe(false);
    expect(calls.connects).toBe(0);
  });

  it("falls back to the userPrincipalName for the email, never @ldap.local", async () => {
    const { deps } = fakeDirectory();
    const r = await ldapSignIn(direct(), "boss", secret("boss"), deps);
    expect(r).toMatchObject({ ok: true, identity: { email: "boss@corp.example.com" } });
  });

  it("finds nested group membership with the in-chain rule", async () => {
    const { calls, deps } = fakeDirectory();
    const cfg = direct({ adminGroup: ADMINS, publisherGroup: PUBLISHERS });
    const r = await ldapSignIn(cfg, "boss", secret("boss"), deps);
    expect(r.ok && r.identity.groups).toEqual([ADMINS]);
    expect(r.ok && roleFromGroups(cfg, r.identity.groups, undefined)).toBe("admin");
    expect(calls.searches.some((s) => s.filter === `(&(distinguishedName=CN=The Boss,OU=Staff,${BASE})(memberOf:1.2.840.113556.1.4.1941:=${ADMINS}))`)).toBe(true);
    // memberOf already says jdoe is a publisher: no extra lookup for that group.
    const j = fakeDirectory();
    const rj = await ldapSignIn(cfg, "jdoe", secret("jdoe"), j.deps);
    expect(rj.ok && roleFromGroups(cfg, rj.identity.groups, undefined)).toBe("publisher");
    expect(j.calls.searches.filter((s) => s.filter?.includes(PUBLISHERS))).toHaveLength(0);
  });

  it("reads the base DN from the root DSE once per server", async () => {
    const { calls, deps } = fakeDirectory({ root: { namingContexts: [BASE] } });
    expect((await ldapSignIn(direct(), "jdoe", secret("jdoe"), deps)).ok).toBe(true);
    expect((await ldapSignIn(direct(), "jdoe", secret("jdoe"), deps)).ok).toBe(true);
    expect(calls.searches.filter((s) => s.base === "")).toHaveLength(1);
    expect(calls.searches.filter((s) => s.scope === "sub").map((s) => s.base)).toEqual([BASE, BASE]);
  });

  it("explains a referral with the naming contexts the server really holds", async () => {
    const { deps } = fakeDirectory({ referral: ["DC=other,DC=example,DC=org"] });
    const r = await ldapSignIn(direct({ baseDn: "OU=Staff,DC=other,DC=example,DC=org" }), "jdoe", secret("jdoe"), deps);
    expect(r).toMatchObject({ ok: false, reason: "config" });
    const message = r.ok ? "" : r.message;
    expect(message).toContain('The search base "OU=Staff,DC=other,DC=example,DC=org" is on another server or domain');
    expect(message).toContain(`this server holds ${BASE}, CN=Configuration,${BASE}`);
    expect(message).toContain("Set Base DN to one of those or leave it empty");
  });

  it("upgrades ldap:// with StartTLS when asked", async () => {
    const { calls, deps } = fakeDirectory();
    expect((await ldapSignIn(direct({ startTls: true }), "jdoe", secret("jdoe"), deps)).ok).toBe(true);
    expect(calls.startTls).toBe(1);
  });
});

describe("search sign-in (unchanged)", () => {
  const search = (over: Partial<LdapConfig> = {}): LdapConfig => ({
    ...ldapFromSettings((k) => ({ KOFRA_LDAP_URL: "ldap://dc.corp.example.com", KOFRA_LDAP_BASE_DN: BASE, KOFRA_LDAP_BIND_DN: "CN=svc,OU=Service,DC=corp,DC=example,DC=com", KOFRA_LDAP_BIND_PASSWORD: secret("svc") } as Record<string, string>)[k])!,
    ...over,
  });

  it("keeps its defaults", () => {
    const cfg = search();
    expect(cfg).toMatchObject({ mode: "search", userFilter: LDAP_SEARCH_FILTER, tlsRejectUnauthorized: true, startTls: false, emailAttribute: "mail", nameAttribute: "displayName", label: "Company account" });
  });

  it("finds the person with the service account, then binds as their DN", async () => {
    const { calls, deps } = fakeDirectory();
    const r = await ldapSignIn(search(), "jdoe", secret("jdoe"), deps);
    expect(r).toMatchObject({ ok: true, identity: { email: "john.doe@corp.example.com" } });
    expect(calls.binds.map((b) => b.dn)).toEqual(["CN=svc,OU=Service,DC=corp,DC=example,DC=com", `CN=John Doe,OU=Staff,${BASE}`]);
    expect(calls.searches.find((s) => s.scope === "sub")).toEqual({ base: BASE, scope: "sub", filter: "(|(uid=jdoe)(sAMAccountName=jdoe)(mail=jdoe))" });
    expect(calls.unbinds).toBe(2);
    expect((await ldapSignIn(search(), "jdoe", secret("wrong"), deps)).ok).toBe(false);
    expect((await ldapSignIn(search(), "*", secret("jdoe"), deps)).ok).toBe(false);
  });

  it("still falls back to @ldap.local when the entry has no email", async () => {
    const { deps } = fakeDirectory();
    const r = await ldapSignIn(search({ emailAttribute: "nosuchattr" }), "boss", secret("boss"), deps);
    expect(r).toMatchObject({ ok: true, identity: { email: "boss@ldap.local" } });
  });

  it("reports a refused service account as a settings problem", async () => {
    const { deps } = fakeDirectory();
    expect(await ldapSignIn(search({ bindPassword: "wrong" }), "jdoe", secret("jdoe"), deps)).toMatchObject({ ok: false, reason: "config" });
  });
});

describe("settings test", () => {
  it("with a test sign-in, reports what the person would get", async () => {
    const { deps } = fakeDirectory();
    const msg = await ldapProbe(direct({ adminGroup: ADMINS, publisherGroup: PUBLISHERS }), { username: "CORP\\boss", password: secret("boss") }, deps);
    expect(msg).toContain("boss@corp.example.com");
    expect(msg).toContain(`In ${ADMINS}`);
    expect(msg).toContain("would be an admin");
    expect(msg).not.toContain(secret("boss"));
    await expect(ldapProbe(direct(), { username: "jdoe", password: secret("wrong") }, deps)).rejects.toThrow(/Wrong password/);
  });

  it("without one, in direct mode, reports the naming contexts and checks the base", async () => {
    const { calls, deps } = fakeDirectory();
    expect(await ldapProbe(direct(), {}, deps)).toMatch(new RegExp(`default naming context is ${BASE}.*Base DN is empty, so ${BASE} will be used`));
    clearLdapCache();
    expect(await ldapProbe(direct({ baseDn: `OU=Staff,${BASE}` }), {}, deps)).toContain("is on this server");
    clearLdapCache();
    await expect(ldapProbe(direct({ baseDn: "DC=elsewhere,DC=example" }), {}, deps)).rejects.toThrow(/isn't on this server, which holds/);
    expect(calls.binds).toHaveLength(0);
  });

  it("doesn't say Connected when nothing answers", async () => {
    const refused = Object.assign(new Error("connect ECONNREFUSED 127.0.0.1:1"), { code: "ECONNREFUSED" });
    const down: LdapClientLike = { bind: async () => { throw refused; }, search: async () => { throw refused; }, startTLS: async () => { throw refused; }, unbind: async () => {} };
    await expect(ldapProbe(direct(), {}, { connect: () => down })).rejects.toThrow(/ECONNREFUSED/);
    expect(await ldapSignIn(direct(), "jdoe", secret("jdoe"), { connect: () => down })).toMatchObject({ ok: false, reason: "unavailable" });
  });
});

describe("directory sign-in in the store", () => {
  it("signs in by bare name, UPN and DOMAIN\\name; merges a local account with the same email and keeps its role", async () => {
    const { deps } = fakeDirectory();
    useLdapConnectForTests(deps.connect);
    const { app } = await freshApp({ ldap: direct() });
    const admin = await setupStore(app);
    // A local publisher whose email matches the directory's.
    const made = await admin.post("/api/v1/users", { email: "john.doe@corp.example.com", name: "Johnny", role: "publisher", password: secret("local-1") });
    expect(made.statusCode).toBe(201);

    for (const typed of ["jdoe", "jdoe@corp.example.com", "CORP\\jdoe"]) {
      const res = await new Agent(app).post("/api/v1/auth/login", { username: typed, password: secret("jdoe") });
      expect(res.statusCode, typed).toBe(200);
      expect(res.json().user).toMatchObject({ email: "john.doe@corp.example.com", role: "publisher", authSource: "ldap" });
    }
    // Typing an email that is also a local account's: the local password doesn't match, so the directory is tried.
    expect((await admin.post("/api/v1/users", { email: "ann@corp.example.com", role: "publisher", password: secret("local-2") })).statusCode).toBe(201);
    const ann = await new Agent(app).post("/api/v1/auth/login", { username: "ann@corp.example.com", password: secret("ann") });
    expect(ann.json().user).toMatchObject({ email: "ann@corp.example.com", role: "publisher", authSource: "ldap" });
    const wrong = await new Agent(app).post("/api/v1/auth/login", { username: "jdoe", password: secret("wrong") });
    expect(wrong.statusCode).toBe(401);
    expect(wrong.json().title).toBe("Wrong username or password");
    const locked = await new Agent(app).post("/api/v1/auth/login", { username: "locked", password: secret("locked") });
    expect(locked.statusCode).toBe(401);
    expect(locked.json().title).toMatch(/Your account is locked/);
    expect((await new Agent(app).post("/api/v1/auth/login", { username: "jdoe", password: blank() })).statusCode).toBeGreaterThanOrEqual(400);
  });

  it("uses the directory account ID as the username, fixed, and asks only for name and team", async () => {
    const { deps } = fakeDirectory();
    useLdapConnectForTests(deps.connect);
    const { app } = await freshApp({ ldap: direct() });
    const admin = await setupStore(app);
    // A store account that happens to have the name already gives it up to the directory account.
    const other = await admin.post("/api/v1/users", { email: "jdoe@elsewhere.example", role: "member", password: secret("local-1") });
    expect(other.statusCode).toBe(201);
    const local = new Agent(app);
    await local.post("/api/v1/auth/login", { username: "jdoe@elsewhere.example", password: secret("local-1") });
    expect((await local.get("/api/v1/auth/session")).json().user.username).toBe("jdoe");

    const jdoe = new Agent(app);
    expect((await jdoe.post("/api/v1/auth/login", { username: "CORP\\jdoe", password: secret("jdoe") })).statusCode).toBe(200);
    expect((await jdoe.get("/api/v1/auth/session")).json().user).toMatchObject({ username: "jdoe", email: "john.doe@corp.example.com", name: "John Doe", profileComplete: false });
    expect((await local.get("/api/v1/auth/session")).json().user.username).toBe("jdoe2");

    // Only the name and team are saved; a username or email sent along is ignored.
    const saved = await jdoe.put("/api/v1/me/profile", { name: "Johnny Doe", team: "Firmware", username: "johnny", email: "x@y.z" });
    expect(saved.json()).toMatchObject({ name: "Johnny Doe", username: "jdoe", team: "Firmware" });
    // Signing in again keeps the name they chose rather than the directory's.
    await new Agent(app).post("/api/v1/auth/login", { username: "jdoe", password: secret("jdoe") });
    expect((await jdoe.get("/api/v1/me/profile")).json()).toMatchObject({ name: "Johnny Doe", username: "jdoe", email: "john.doe@corp.example.com", completed: true });
  });
});
