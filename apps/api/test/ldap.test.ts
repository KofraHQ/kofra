import { type ChildProcess, spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "ldapts";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { escapeLdap, ldapAuthenticate, roleFromGroups } from "../src/auth.js";
import type { LdapConfig } from "../src/config.js";
import { clearLdapCache, ldapSignIn } from "../src/ldap.js";
import { Agent, freshApp, setupStore } from "./helpers.js";
import { secret } from "./secrets.js";

/*
 * These tests run a real OpenLDAP server (slapd). On Debian/Ubuntu: apt-get install slapd.
 * They are skipped when slapd is not installed.
 */
const SLAPD = ["/usr/sbin/slapd", "/usr/local/libexec/slapd", "/opt/homebrew/opt/openldap/libexec/slapd"].find(existsSync);
const SUFFIX = "dc=acme,dc=test";
let proc: ChildProcess | undefined;
let url = "";
let ready = false;
const REQUIRED = process.env.KOFRA_REQUIRE_LDAP_TESTS === "1";

async function freePort(): Promise<number> {
  return new Promise((resolve) => {
    const s = createServer().listen(0, "127.0.0.1", () => {
      const { port } = s.address() as { port: number };
      s.close(() => resolve(port));
    });
  });
}

beforeAll(async () => {
  if (!SLAPD) return;
  const dir = mkdtempSync(join(tmpdir(), "kofra-slapd-"));
  mkdirSync(join(dir, "db"));
  const schema = "/etc/ldap/schema";
  writeFileSync(join(dir, "slapd.conf"), `
include ${schema}/core.schema
include ${schema}/cosine.schema
include ${schema}/inetorgperson.schema
include ${schema}/nis.schema
modulepath /usr/lib/ldap
moduleload back_mdb
pidfile ${dir}/slapd.pid
database mdb
suffix "${SUFFIX}"
rootdn "cn=root,${SUFFIX}"
rootpw ${secret("root")}
directory ${dir}/db
access to attrs=userPassword by anonymous auth by self read by * none
access to * by users read by * none
`);
  const port = await freePort();
  url = `ldap://127.0.0.1:${port}`;
  proc = spawn(SLAPD, ["-f", join(dir, "slapd.conf"), "-h", `${url}/`, "-d", "0"], { stdio: ["ignore", "ignore", "pipe"] });
  let stderr = "";
  proc.stderr?.on("data", (d) => { stderr += String(d); });
  const root = new Client({ url });
  for (let i = 0; i < 50 && !ready; i++) {
    try {
      await root.bind(`cn=root,${SUFFIX}`, secret("root"));
      ready = true;
    } catch {
      await new Promise((r) => setTimeout(r, 100));
    }
  }
  if (!ready) {
    const why = `slapd did not start (on Ubuntu, AppArmor may block it: see .github/workflows/ci.yml). ${stderr.slice(-400)}`;
    if (REQUIRED) throw new Error(why);
    console.warn(`Skipping LDAP tests: ${why}`);
    return;
  }
  const add = (dn: string, attrs: Record<string, string | string[]>) => root.add(dn, attrs);
  await add(SUFFIX, { objectClass: ["top", "dcObject", "organization"], dc: "acme", o: "Acme" });
  await add(`ou=people,${SUFFIX}`, { objectClass: "organizationalUnit", ou: "people" });
  await add(`ou=groups,${SUFFIX}`, { objectClass: "organizationalUnit", ou: "groups" });
  await add(`cn=kofra,${SUFFIX}`, { objectClass: ["organizationalRole", "simpleSecurityObject"], cn: "kofra", userPassword: secret("service") });
  const person = (uid: string, name: string, mail: string, pw: string) =>
    add(`uid=${uid},ou=people,${SUFFIX}`, { objectClass: ["inetOrgPerson"], uid, cn: name, sn: name.split(" ").pop()!, displayName: name, mail, userPassword: pw });
  await person("jdoe", "John Doe", "John.Doe@acme.test", secret("jdoe"));
  await person("boss", "The Boss", "boss@acme.test", secret("boss"));
  await person("ann", "Ann Member", "ann@acme.test", secret("ann"));
  await add(`cn=kofra-admins,ou=groups,${SUFFIX}`, { objectClass: "groupOfNames", cn: "kofra-admins", member: `uid=boss,ou=people,${SUFFIX}` });
  await add(`cn=kofra-publishers,ou=groups,${SUFFIX}`, { objectClass: "groupOfNames", cn: "kofra-publishers", member: `uid=jdoe,ou=people,${SUFFIX}` });
  await root.unbind();
}, 20_000);

afterAll(() => proc?.kill());

const cfg = (): LdapConfig => ({
  url,
  mode: "search",
  startTls: false,
  bindDn: `cn=kofra,${SUFFIX}`,
  bindPassword: secret("service"),
  baseDn: `ou=people,${SUFFIX}`,
  userFilter: "(|(uid={{username}})(mail={{username}}))",
  emailAttribute: "mail",
  nameAttribute: "displayName",
  adminGroup: `cn=kofra-admins,ou=groups,${SUFFIX}`,
  publisherGroup: `cn=kofra-publishers,ou=groups,${SUFFIX}`,
  label: "Acme account",
  tlsRejectUnauthorized: true,
});

describe("LDAP filter escaping", () => {
  it("escapes special characters", () => {
    expect(escapeLdap("a*)(uid=*")).toBe("a\\2a\\29\\28uid=\\2a");
  });
});

describe.skipIf(!SLAPD)("LDAP against OpenLDAP", () => {
  beforeEach((c) => { if (!ready) c.skip(); });
  it("authenticates with search-then-bind and maps groups to roles", async () => {
    const id = await ldapAuthenticate(cfg(), "jdoe", secret("jdoe"));
    expect(id).toMatchObject({ email: "john.doe@acme.test", name: "John Doe" });
    expect(roleFromGroups(cfg(), id!.groups, undefined)).toBe("publisher");
    const boss = await ldapAuthenticate(cfg(), "boss@acme.test", secret("boss"));
    expect(roleFromGroups(cfg(), boss!.groups, undefined)).toBe("admin");
    const ann = await ldapAuthenticate(cfg(), "ann", secret("ann"));
    expect(roleFromGroups(cfg(), ann!.groups, "publisher")).toBe("member");
  });

  it("rejects wrong, empty and wildcard credentials", async () => {
    expect(await ldapAuthenticate(cfg(), "jdoe", "wrong")).toBeUndefined();
    expect(await ldapAuthenticate(cfg(), "jdoe", "")).toBeUndefined();
    expect(await ldapAuthenticate(cfg(), "*", secret("jdoe"))).toBeUndefined();
    expect(await ldapAuthenticate(cfg(), "nobody", secret("guess"))).toBeUndefined();
  });

  it("signs directory users in to the store and provisions them", async () => {
    const { app } = await freshApp({ ldap: cfg() });
    await setupStore(app);
    expect((await new Agent(app).get("/api/v1/auth/methods")).json().ldap.label).toBe("Acme account");
    const boss = await new Agent(app).post("/api/v1/auth/login", { username: "boss", password: secret("boss") });
    expect(boss.statusCode).toBe(200);
    expect(boss.json().user).toMatchObject({ email: "boss@acme.test", role: "admin", authSource: "ldap" });
    const jdoe = await new Agent(app).post("/api/v1/auth/login", { username: "John.Doe@acme.test", password: secret("jdoe") });
    expect(jdoe.json().user.role).toBe("publisher");
    expect((await new Agent(app).post("/api/v1/auth/login", { username: "jdoe", password: secret("wrong") })).statusCode).toBe(401);
    // A local account with the same email keeps using its local password.
    expect((await new Agent(app).post("/api/v1/auth/login", { username: "admin@example.com", password: secret("admin") })).statusCode).toBe(200);
  });

  it("signs in with a direct bind, finding the base from the root DSE", async () => {
    clearLdapCache();
    const direct: LdapConfig = {
      ...cfg(), mode: "direct", bindDn: undefined, bindPassword: undefined, baseDn: "",
      bindTemplate: `uid={{username}},ou=people,${SUFFIX}`, defaultDomain: "acme.test", userFilter: "(uid={{username}})",
    };
    for (const typed of ["jdoe", "jdoe@acme.test", "ACME\\jdoe"]) {
      const r = await ldapSignIn(direct, typed, secret("jdoe"));
      expect(r.ok, typed).toBe(true);
      if (r.ok) expect(r.identity).toMatchObject({ email: "john.doe@acme.test", name: "John Doe" });
    }
    expect((await ldapSignIn(direct, "jdoe", "wrong")).ok).toBe(false);
    expect((await ldapSignIn(direct, "jdoe", "")).ok).toBe(false);
    const boss = await ldapSignIn(direct, "boss", secret("boss"));
    expect(boss.ok && roleFromGroups(direct, boss.identity.groups, undefined)).toBe("admin");
  });
});
