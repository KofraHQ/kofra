import { readFileSync } from "node:fs";
import type { ConnectionOptions } from "node:tls";
import { Client, SASL_MECHANISMS } from "ldapts";
import type { LdapConfig } from "./config.js";
import type { Role } from "./http.js";

/*
 * Directory sign-in (LDAP, Active Directory).
 *
 * Two ways to check a password:
 * - search (the default, unchanged): bind as the service account, or anonymously, find the person with the user
 *   filter, then bind as the DN that was found.
 * - direct: bind as the person straight away (bindTemplate turns what they typed into user@domain, DOMAIN\user or
 *   a DN), then find their entry on that same connection. No service account and no stored directory password,
 *   which suits Active Directory servers that refuse anonymous searches.
 *
 * Every connection is closed in a finally. Nothing here ever logs or returns a password.
 */

export interface LdapIdentity {
  dn: string;
  email: string;
  name: string | null;
  groups: string[];
  /** The directory's own account name (sAMAccountName in Active Directory, uid elsewhere). */
  accountId?: string;
}

/** Why a sign-in didn't work. `message` is for logs and the settings test; `userMessage`, when set, may be shown to the person. */
export type LdapResult =
  | { ok: true; identity: LdapIdentity }
  | { ok: false; reason: "credentials" | "account" | "not-found" | "config" | "unavailable"; message: string; userMessage?: string; error?: unknown };

/** The parts of an ldapts Client used here, so tests can stand in for the directory. */
export interface LdapClientLike {
  bind(dn: string, password?: string): Promise<void>;
  search(base: string, options: { scope?: "base" | "one" | "sub"; filter?: string; attributes?: string[]; sizeLimit?: number }): Promise<{ searchEntries: Array<Record<string, unknown> & { dn: string }> }>;
  startTLS(options?: ConnectionOptions): Promise<void>;
  unbind(): Promise<void>;
}
export interface LdapDeps {
  connect?: (cfg: LdapConfig) => LdapClientLike;
}

/* ---------- escaping ---------- */

/** RFC 4515: a value placed in a search filter. */
export function escapeLdap(value: string): string {
  return value.replace(/[\\*()\0]/g, (c) => "\\" + c.charCodeAt(0).toString(16).padStart(2, "0"));
}

/** RFC 4514: a value placed in a DN (an attribute value of one RDN). */
export function escapeDn(value: string): string {
  let out = value.replace(/[\\,+"<>;=\0]/g, (c) => (c === "\0" ? "\\00" : "\\" + c));
  if (out.startsWith(" ") || out.startsWith("#")) out = "\\" + out;
  if (out.length > 1 && out.endsWith(" ") && !out.endsWith("\\ ")) out = `${out.slice(0, -1)}\\ `;
  return out;
}

/* ---------- what the person typed ---------- */

export interface Login {
  /** The bare name: "jdoe" from jdoe, jdoe@corp.example.com or CORP\jdoe. */
  name: string;
  /** user@domain: the domain typed, else the default domain; the bare name when there is neither. */
  upn: string;
}

/** jdoe, jdoe@corp.example.com and CORP\jdoe all name the same person. Undefined for input that can't be a name. */
export function parseLogin(input: string, defaultDomain?: string): Login | undefined {
  const typed = input.trim();
  let name = typed;
  let domain: string | undefined;
  const down = /^[^\\@]+\\([^\\]+)$/.exec(typed); // CORP\jdoe: a NetBIOS domain, which isn't an email domain
  if (down) name = down[1]!;
  else if (typed.includes("@")) {
    const at = typed.lastIndexOf("@");
    name = typed.slice(0, at);
    domain = typed.slice(at + 1);
  }
  name = name.trim();
  domain = (domain || defaultDomain || "").trim().toLowerCase() || undefined;
  if (!name || name.length > 256 || /[\0-\x1f\x7f]/.test(name) || name.includes("\\") || name.includes("@")) return undefined;
  if (domain && !/^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*$/.test(domain)) return undefined;
  return { name, upn: domain ? `${name}@${domain}` : name };
}

/** The domain for {{upn}} when none is typed: the default domain, else the one in a "{{username}}@domain" template. */
export function domainFor(cfg: Pick<LdapConfig, "defaultDomain" | "bindTemplate">): string | undefined {
  return cfg.defaultDomain ?? /^\s*\{\{username\}\}@([A-Za-z0-9.-]+)\s*$/.exec(cfg.bindTemplate ?? "")?.[1]?.toLowerCase();
}

/** A template that starts with attribute=value is a DN, so what goes into it is DN-escaped. */
const isDnTemplate = (t: string) => /^\s*[A-Za-z][\w-]*\s*=/.test(t);

export function bindNameFor(template: string, login: Login): string {
  const put = isDnTemplate(template) ? escapeDn : (v: string) => v;
  return template.replaceAll("{{username}}", put(login.name)).replaceAll("{{upn}}", put(login.upn));
}

export function filterFor(template: string, values: { username: string; upn: string }): string {
  return template.replaceAll("{{username}}", escapeLdap(values.username)).replaceAll("{{upn}}", escapeLdap(values.upn));
}

/* ---------- connections ---------- */

const caCache = new Map<string, Buffer>();
function tlsOptions(cfg: LdapConfig): ConnectionOptions {
  const o: ConnectionOptions = { rejectUnauthorized: cfg.tlsRejectUnauthorized };
  if (cfg.caFile) {
    if (!caCache.has(cfg.caFile)) caCache.set(cfg.caFile, readFileSync(cfg.caFile));
    o.ca = [caCache.get(cfg.caFile)!];
  }
  return o;
}

export function defaultConnect(cfg: LdapConfig): LdapClientLike {
  return new Client({ url: cfg.url, timeout: 8000, connectTimeout: 8000, ...(cfg.url.startsWith("ldaps://") ? { tlsOptions: tlsOptions(cfg) } : {}) }) as unknown as LdapClientLike;
}

let connectOverride: LdapDeps["connect"];
/** Tests only: answer every directory connection with this stand-in (undefined goes back to the real client). */
export function useLdapConnectForTests(connect: LdapDeps["connect"]) { connectOverride = connect; }

async function open(cfg: LdapConfig, deps: LdapDeps): Promise<LdapClientLike> {
  const client = (deps.connect ?? connectOverride ?? defaultConnect)(cfg);
  if (cfg.startTls && cfg.url.startsWith("ldap://")) {
    try { await client.startTLS(tlsOptions(cfg)); } catch (err) { await client.unbind().catch(() => {}); throw err; }
  }
  return client;
}

/* ---------- Active Directory specifics ---------- */

const AD_BIND: Record<string, { message: string; userMessage?: string; reason: "credentials" | "account" }> = {
  "52e": { message: "Wrong password.", reason: "credentials" },
  "525": { message: "No such user in the directory.", reason: "credentials" },
  "530": { message: "The account isn't allowed to sign in at this time.", reason: "account" },
  "531": { message: "The account isn't allowed to sign in from this workstation.", reason: "account" },
  "532": { message: "The password has expired.", reason: "account", userMessage: "Your password has expired. Change it, then sign in again." },
  "533": { message: "The account is disabled.", reason: "account" },
  "701": { message: "The account has expired.", reason: "account", userMessage: "Your account has expired. Contact your IT help desk." },
  "773": { message: "The password must be changed before signing in.", reason: "account", userMessage: "Your password has expired. Change it, then sign in again." },
  "775": { message: "The account is locked.", reason: "account", userMessage: "Your account is locked. Try again later, or contact your IT help desk." },
};

/** What a failed bind means. Active Directory puts the real reason in "data 52e" and so on. */
export function describeBindError(err: unknown): { reason: "credentials" | "account" | "unavailable"; message: string; userMessage?: string; code?: string } {
  const e = err as { code?: unknown; name?: string; message?: string };
  if (e?.code === 49 || e?.name === "InvalidCredentialsError") {
    const code = /data ([0-9a-f]{3})\b/i.exec(e.message ?? "")?.[1]?.toLowerCase();
    const known = code ? AD_BIND[code] : undefined;
    if (known) return { reason: known.reason, message: `${known.message} (AD code ${code})`, userMessage: known.userMessage, code };
    return { reason: "credentials", message: "The directory refused the name or password." };
  }
  return { reason: "unavailable", message: e?.message ?? String(err) };
}

export class LdapConfigError extends Error {
  constructor(message: string) { super(message); this.name = "LdapConfigError"; }
}

const isReferral = (err: unknown) => (err as { code?: unknown })?.code === 10 || /0000202B|RefErr/i.test((err as Error)?.message ?? "");

const first = (v: unknown) => (Array.isArray(v) ? v[0] : v) as string | undefined;
const all = (v: unknown) => ([] as unknown[]).concat(v ?? []).map(String);

export interface RootDse { defaultNamingContext?: string; namingContexts: string[] }
const rootCache = new Map<string, RootDse>();
/** The directory answered but wouldn't show its root DSE: carry on without it. A network error is still thrown. */
const unreadable = (err: unknown): RootDse => {
  if (typeof (err as { code?: unknown })?.code === "number") return { namingContexts: [] };
  throw err;
};
/** Forgets what was learnt about directories (tests, and after settings change). */
export function clearLdapCache() { rootCache.clear(); caCache.clear(); }

export async function readRootDse(client: LdapClientLike, url: string): Promise<RootDse> {
  const hit = rootCache.get(url);
  if (hit) return hit;
  const { searchEntries } = await client.search("", { scope: "base", filter: "(objectClass=*)", attributes: ["defaultNamingContext", "namingContexts"] });
  const e: Record<string, unknown> = searchEntries[0] ?? {};
  const root = { defaultNamingContext: first(e.defaultNamingContext) || undefined, namingContexts: all(e.namingContexts) };
  rootCache.set(url, root);
  return root;
}

async function searchBase(cfg: LdapConfig, client: LdapClientLike): Promise<string> {
  if (cfg.baseDn) return cfg.baseDn;
  const root = await readRootDse(client, cfg.url).catch(unreadable);
  const base = root.defaultNamingContext ?? (root.namingContexts.length === 1 ? root.namingContexts[0] : undefined);
  if (!base) throw new LdapConfigError("The directory doesn't say where people are kept. Set the Base DN.");
  return base;
}

/** A search, with a referral (the base is held by another server or domain) turned into advice. */
async function search(cfg: LdapConfig, client: LdapClientLike, base: string, options: Parameters<LdapClientLike["search"]>[1]) {
  try {
    return await client.search(base, options);
  } catch (err) {
    if (!isReferral(err)) throw err;
    const ref = /ref 1: '([^']+)'/.exec((err as Error).message ?? "")?.[1];
    const held = (await readRootDse(client, cfg.url).catch(() => undefined))?.namingContexts ?? [];
    throw new LdapConfigError(
      `The search base "${base}" is on another server or domain${ref ? ` (the directory points to ${ref})` : ""}; ` +
      `this server holds ${held.length ? held.join(", ") : "other naming contexts"}. Set Base DN to one of those or leave it empty.`,
    );
  }
}

/** Groups the person is in: memberOf, then each configured group checked directly (nested groups on AD, member lists on OpenLDAP). */
async function groupsOf(cfg: LdapConfig, client: LdapClientLike, entry: Record<string, unknown> & { dn: string }, uid: string): Promise<string[]> {
  const groups = all(entry.memberOf);
  const lower = new Set(groups.map((g) => g.toLowerCase()));
  for (const group of [cfg.adminGroup, cfg.publisherGroup]) {
    if (!group || lower.has(group.toLowerCase())) continue;
    // Active Directory: membership through nested groups (LDAP_MATCHING_RULE_IN_CHAIN).
    const nested = `(&(distinguishedName=${escapeLdap(entry.dn)})(memberOf:1.2.840.113556.1.4.1941:=${escapeLdap(group)}))`;
    const viaAd = await client.search(entry.dn, { scope: "base", filter: nested, attributes: ["dn"] }).catch(() => ({ searchEntries: [] }));
    if (viaAd.searchEntries.length) { groups.push(group); lower.add(group.toLowerCase()); continue; }
    // OpenLDAP and others: the group lists its members.
    const check = `(|(member=${escapeLdap(entry.dn)})(uniqueMember=${escapeLdap(entry.dn)})(memberUid=${escapeLdap(uid)}))`;
    const found = await client.search(group, { scope: "base", filter: check, attributes: ["dn"] }).catch(() => ({ searchEntries: [] }));
    if (found.searchEntries.length) { groups.push(group); lower.add(group.toLowerCase()); }
  }
  return groups;
}

const failure = (err: unknown): LdapResult => {
  if (err instanceof LdapConfigError) return { ok: false, reason: "config", message: err.message };
  return { ok: false, reason: "unavailable", message: (err as Error)?.message ?? String(err), error: err };
};

/* ---------- sign-in ---------- */

export async function ldapSignIn(cfg: LdapConfig, username: string, password: string, deps: LdapDeps = {}): Promise<LdapResult> {
  // Never bind with an empty password: directories treat it as an anonymous bind that "succeeds".
  if (!password) return { ok: false, reason: "credentials", message: "No password was given." };
  return cfg.mode === "direct" ? direct(cfg, username, password, deps) : searchThenBind(cfg, username, password, deps);
}

async function searchThenBind(cfg: LdapConfig, username: string, password: string, deps: LdapDeps): Promise<LdapResult> {
  const login = parseLogin(username, domainFor(cfg));
  let service: LdapClientLike | undefined;
  try {
    service = await open(cfg, deps);
    if (cfg.bindDn) {
      try { await service.bind(cfg.bindDn, cfg.bindPassword ?? ""); } catch (err) {
        const d = describeBindError(err);
        if (d.reason === "unavailable") throw err;
        return { ok: false, reason: "config", message: `The directory refused the service account: ${d.message}` };
      }
    }
    const base = await searchBase(cfg, service);
    // {{username}} is what was typed, exactly as before; {{upn}} is new.
    const filter = filterFor(cfg.userFilter, { username, upn: login?.upn ?? username });
    const { searchEntries } = await search(cfg, service, base, {
      scope: "sub", filter, sizeLimit: 2, attributes: ["dn", "uid", "sAMAccountName", cfg.emailAttribute, cfg.nameAttribute, "cn", "memberOf", "userPrincipalName"],
    });
    if (searchEntries.length !== 1) return { ok: false, reason: "not-found", message: searchEntries.length ? "More than one person matches; the user filter needs to be narrower." : "Nobody in the directory matches that name." };
    const entry = searchEntries[0]!;

    // The password is checked by binding as the person, on a connection of its own.
    const user = await open(cfg, deps);
    try {
      await user.bind(entry.dn, password);
    } catch (err) {
      const d = describeBindError(err);
      return d.reason === "unavailable" ? failure(err) : { ok: false, reason: d.reason, message: d.message, userMessage: d.userMessage };
    } finally {
      await user.unbind().catch(() => {});
    }

    const groups = await groupsOf(cfg, service, entry, first(entry.uid) ?? username);
    const email = first(entry[cfg.emailAttribute]) ?? (username.includes("@") ? username : `${username}@ldap.local`);
    const accountId = first(entry.sAMAccountName) ?? first(entry.uid) ?? login?.name ?? username;
    return { ok: true, identity: { dn: entry.dn, email: String(email).toLowerCase(), name: first(entry[cfg.nameAttribute]) ?? first(entry.cn) ?? null, groups, accountId } };
  } catch (err) {
    return failure(err);
  } finally {
    await service?.unbind().catch(() => {});
  }
}

async function direct(cfg: LdapConfig, username: string, password: string, deps: LdapDeps): Promise<LdapResult> {
  const login = parseLogin(username, domainFor(cfg));
  if (!login) return { ok: false, reason: "credentials", message: "That isn't a name the directory could know." };
  const bindName = bindNameFor(cfg.bindTemplate ?? "{{upn}}", login);
  if ((SASL_MECHANISMS as readonly string[]).includes(bindName)) return { ok: false, reason: "credentials", message: "That isn't a name the directory could know." };
  let client: LdapClientLike | undefined;
  try {
    client = await open(cfg, deps);
    try {
      await client.bind(bindName, password);
    } catch (err) {
      const d = describeBindError(err);
      return d.reason === "unavailable" ? failure(err) : { ok: false, reason: d.reason, message: d.message, userMessage: d.userMessage };
    }
    // Signed in as the person: look them up, and check their groups, on this same connection.
    const base = await searchBase(cfg, client);
    const filter = filterFor(cfg.userFilter, { username: login.name, upn: login.upn });
    const { searchEntries } = await search(cfg, client, base, {
      scope: "sub", filter, sizeLimit: 2, attributes: ["dn", cfg.emailAttribute, "mail", cfg.nameAttribute, "displayName", "cn", "memberOf", "userPrincipalName", "sAMAccountName"],
    });
    if (searchEntries.length !== 1) {
      return { ok: false, reason: "not-found", message: searchEntries.length ? "More than one person matches; the user filter needs to be narrower." : `The password was accepted, but no entry under "${base}" matches the user filter. Check Base DN and the user filter.` };
    }
    const entry = searchEntries[0]!;
    const groups = await groupsOf(cfg, client, entry, first(entry.sAMAccountName) ?? login.name);
    const looksLikeEmail = (v?: string) => !!v && /^[^\s@=,]+@[^\s@=,]+\.[^\s@=,]+$/.test(v);
    const email = [first(entry[cfg.emailAttribute]), first(entry.mail), first(entry.userPrincipalName), login.upn, bindName].find(looksLikeEmail);
    if (!email) return { ok: false, reason: "config", message: "Signed in, but the directory has no email address for this person (no mail or userPrincipalName). Set a default domain." };
    const accountId = first(entry.sAMAccountName) ?? first(entry.uid) ?? login.name;
    return { ok: true, identity: { dn: entry.dn, email: email.toLowerCase(), name: first(entry[cfg.nameAttribute]) ?? first(entry.displayName) ?? first(entry.cn) ?? null, groups, accountId } };
  } catch (err) {
    return failure(err);
  } finally {
    await client?.unbind().catch(() => {});
  }
}

/** The identity, or undefined when the details are wrong. Kept for callers that only need yes or no. */
export async function ldapAuthenticate(cfg: LdapConfig, username: string, password: string, deps: LdapDeps = {}): Promise<LdapIdentity | undefined> {
  const r = await ldapSignIn(cfg, username, password, deps);
  return r.ok ? r.identity : undefined;
}

export function roleFromGroups(cfg: LdapConfig, groups: string[], current: Role | undefined): Role {
  const has = (g?: string) => !!g && groups.some((x) => x.toLowerCase() === g.toLowerCase());
  if (!cfg.adminGroup && !cfg.publisherGroup) return current ?? "member";
  if (has(cfg.adminGroup)) return "admin";
  if (has(cfg.publisherGroup)) return "publisher";
  return "member";
}

/* ---------- the settings console's test ---------- */

const sameDn = (a: string, b: string) => a.replace(/\s*([,=])\s*/g, "$1").toLowerCase() === b.replace(/\s*([,=])\s*/g, "$1").toLowerCase();
const underDn = (dn: string, suffix: string) => { const d = dn.replace(/\s*([,=])\s*/g, "$1").toLowerCase(), s = suffix.replace(/\s*([,=])\s*/g, "$1").toLowerCase(); return d === s || d.endsWith(`,${s}`); };

/**
 * With a test name and password: the real sign-in for the current mode (no account is created), and what it found.
 * Without: connects and reports what the directory says about itself. Throws an Error with a readable message on failure.
 */
export async function ldapProbe(cfg: LdapConfig, test: { username?: string; password?: string } = {}, deps: LdapDeps = {}): Promise<string> {
  if (test.username && test.password) {
    const r = await ldapSignIn(cfg, test.username, test.password, deps);
    if (!r.ok) throw Object.assign(new Error(r.message), { cause: r.error });
    const id = r.identity;
    const matched = [cfg.adminGroup, cfg.publisherGroup].filter((g): g is string => !!g && id.groups.some((x) => x.toLowerCase() === g.toLowerCase()));
    return `Signed in as ${test.username}: ${id.email}${id.name ? `, ${id.name}` : ""}. ` +
      `${matched.length ? `In ${matched.join(" and ")}.` : cfg.adminGroup || cfg.publisherGroup ? "Not in the admin or publisher group." : "No admin or publisher group is set."} ` +
      `A new account would be a${roleFromGroups(cfg, id.groups, undefined) === "admin" ? "n admin" : ` ${roleFromGroups(cfg, id.groups, undefined)}`}. Nothing was saved.`;
  }

  let client: LdapClientLike | undefined;
  try {
    client = await open(cfg, deps);
    if (cfg.mode === "search" && cfg.bindDn) {
      try { await client.bind(cfg.bindDn, cfg.bindPassword ?? ""); } catch (err) {
        const d = describeBindError(err);
        if (d.reason === "unavailable") throw err;
        throw new Error(`The directory refused the service account's name or password. ${d.message}`);
      }
    }
    const root = await readRootDse(client, cfg.url).catch(unreadable);
    const holds = root.namingContexts.length ? root.namingContexts.join(", ") : "nothing it would say";
    const where = root.defaultNamingContext ? `Its default naming context is ${root.defaultNamingContext} (it holds ${holds}).` : `It holds ${holds}.`;
    let baseNote: string;
    if (!cfg.baseDn) baseNote = root.defaultNamingContext ? `Base DN is empty, so ${root.defaultNamingContext} will be used.` : "Base DN is empty and the directory doesn't name a default, so set Base DN.";
    else if (!root.namingContexts.length) baseNote = `Base DN is ${cfg.baseDn}.`;
    else if (root.namingContexts.some((n) => underDn(cfg.baseDn, n) || sameDn(cfg.baseDn, n))) baseNote = `Base DN ${cfg.baseDn} is on this server.`;
    else throw new LdapConfigError(`Connected, but the Base DN "${cfg.baseDn}" isn't on this server, which holds ${holds}. Set Base DN to one of those or leave it empty.`);
    const next = cfg.mode === "direct" ? " Enter a test username and password to try a real sign-in." : cfg.bindDn ? " The service account signed in." : "";
    return `Connected. ${where} ${baseNote}${next}`;
  } catch (err) {
    if (err instanceof LdapConfigError) throw err;
    if ((err as Error).name === "NoSuchObjectError") throw new Error("Connected, but the search base doesn't exist. Check Base DN.");
    throw err;
  } finally {
    await client?.unbind().catch(() => {});
  }
}
