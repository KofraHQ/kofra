import { X509Certificate } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** Single sign-on through any OpenID Connect provider (Microsoft Entra ID, Google, Okta, Keycloak...). */
export interface OidcConfig {
  issuer: string;
  clientId: string;
  clientSecret: string;
  label: string;
  scopes: string;
  /** Claim that lists the person's groups, when the provider sends one. */
  groupsClaim: string;
  adminGroup?: string;
  publisherGroup?: string;
  /** Only these email domains may sign in; empty allows any the provider vouches for. */
  allowedDomains: string[];
}

/** Single sign-on through a SAML 2.0 identity provider (Entra ID, Okta, ADFS, Keycloak, Shibboleth...). */
export interface SamlConfig {
  /** Where people are sent to sign in: the provider's single sign-on address (HTTP-Redirect binding). */
  entryPoint: string;
  /** The provider's signing certificates, base64 or PEM. More than one lets a certificate be replaced without a break. */
  idpCerts: string[];
  /** The provider's entity ID; when set, responses from any other issuer are refused. */
  idpIssuer?: string;
  /** This store's entity ID; defaults to its metadata address. */
  entityId?: string;
  label: string;
  /** Attribute holding the email address; the NameID is used when it's missing and looks like one. */
  emailAttribute?: string;
  nameAttribute?: string;
  groupsAttribute: string;
  adminGroup?: string;
  publisherGroup?: string;
  allowedDomains: string[];
}

/** Splits a list of certificates: PEM blocks, or base64 bodies separated by commas or spaces. */
export function splitCerts(raw: string): string[] {
  const pem = raw.match(/-----BEGIN CERTIFICATE-----[\s\S]*?-----END CERTIFICATE-----/g);
  if (pem) return pem.map((c) => c.trim());
  return raw.split(/[\s,]+/).map((c) => c.trim()).filter(Boolean);
}

/** The subject and expiry of a certificate given as PEM or bare base64, or nothing if it isn't one. */
export function certInfo(cert: string): { subject: string; validTo: number } | undefined {
  const body = cert.replace(/-----(BEGIN|END) CERTIFICATE-----/g, "").replace(/\s+/g, "");
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(body)) return undefined;
  try {
    const x = new X509Certificate(Buffer.from(body, "base64"));
    const cn = /(?:^|\n)CN=([^\n]+)/.exec(x.subject)?.[1];
    return { subject: cn ?? x.subject.replace(/\n/g, ", "), validTo: Date.parse(x.validTo) };
  } catch { return undefined; }
}

export interface S3Settings {
  bucket: string;
  region: string;
  accessKey: string;
  secretKey: string;
  endpoint?: string;
  prefix: string;
  pathStyle: boolean;
}

export interface LdapConfig {
  url: string;
  /**
   * search: look the person up (with the service account, or anonymously), then check the password by binding as them.
   * direct: bind as the person straight away, using bindTemplate, then look them up on that connection. No service account.
   */
  mode: "search" | "direct";
  /** direct mode: how to turn what was typed into a bind name, e.g. "{{username}}@corp.example.com", "CORP\\{{username}}" or a DN. */
  bindTemplate?: string;
  /** Domain for {{upn}} when someone types a bare name. */
  defaultDomain?: string;
  bindDn?: string;
  bindPassword?: string;
  /** Where to look for people. Empty: the directory's defaultNamingContext (read from its root DSE). */
  baseDn: string;
  /** `{{username}}` and `{{upn}}` are replaced with the escaped login name and user@domain. */
  userFilter: string;
  emailAttribute: string;
  nameAttribute: string;
  adminGroup?: string;
  publisherGroup?: string;
  /** Text on the sign-in page, e.g. "Company account". */
  label: string;
  tlsRejectUnauthorized: boolean;
  /** Upgrade an ldap:// connection with StartTLS before anything is sent. */
  startTls: boolean;
  /** PEM file with the company CA, trusted for ldaps:// and StartTLS. */
  caFile?: string;
}

/** The default user filters: search mode keeps what Kofra always used; direct mode suits Active Directory. */
export const LDAP_SEARCH_FILTER = "(|(uid={{username}})(sAMAccountName={{username}})(mail={{username}}))";
export const LDAP_DIRECT_FILTER = "(|(userPrincipalName={{upn}})(sAMAccountName={{username}})(mail={{upn}}))";

/**
 * Directory sign-in settings from any source of KOFRA_LDAP_* values (the environment, the settings files, or the
 * settings console's form). Undefined when no server address is set.
 */
export function ldapFromSettings(get: (k: string) => string | undefined): LdapConfig | undefined {
  const url = get("KOFRA_LDAP_URL");
  if (!url) return undefined;
  // As before: an unset switch takes its default; any other value is on only if it says so.
  const on = (k: string, d: boolean) => (get(k) === undefined ? d : /^(1|true|yes|on)$/i.test(get(k)!));
  const rawMode = (get("KOFRA_LDAP_MODE") || "search").trim().toLowerCase();
  if (rawMode !== "search" && rawMode !== "direct") throw new Error(`KOFRA_LDAP_MODE must be "search" or "direct", not "${rawMode}".`);
  const mode = rawMode as "search" | "direct";
  const bindTemplate = get("KOFRA_LDAP_BIND_TEMPLATE") || undefined;
  if (mode === "direct" && !bindTemplate) throw new Error("KOFRA_LDAP_BIND_TEMPLATE is needed when KOFRA_LDAP_MODE=direct, for example {{username}}@corp.example.com.");
  return {
    url,
    mode,
    bindTemplate,
    defaultDomain: (get("KOFRA_LDAP_DEFAULT_DOMAIN") || "").trim().replace(/^@/, "").toLowerCase() || undefined,
    bindDn: get("KOFRA_LDAP_BIND_DN") || undefined,
    bindPassword: get("KOFRA_LDAP_BIND_PASSWORD") || undefined,
    baseDn: (get("KOFRA_LDAP_BASE_DN") ?? "").trim(),
    userFilter: get("KOFRA_LDAP_USER_FILTER") || (mode === "direct" ? LDAP_DIRECT_FILTER : LDAP_SEARCH_FILTER),
    emailAttribute: get("KOFRA_LDAP_EMAIL_ATTRIBUTE") || "mail",
    nameAttribute: get("KOFRA_LDAP_NAME_ATTRIBUTE") || "displayName",
    adminGroup: get("KOFRA_LDAP_ADMIN_GROUP") || undefined,
    publisherGroup: get("KOFRA_LDAP_PUBLISHER_GROUP") || undefined,
    label: get("KOFRA_LDAP_LABEL") || "Company account",
    tlsRejectUnauthorized: on("KOFRA_LDAP_TLS_VERIFY", true),
    startTls: on("KOFRA_LDAP_STARTTLS", false),
    caFile: get("KOFRA_LDAP_CA_FILE") || undefined,
  };
}

export interface Config {
  host: string;
  port: number;
  /** postgres:// URL; empty means embedded Postgres in `dataDir`. */
  databaseUrl?: string;
  dataDir: string;
  /** Where uploaded files live. */
  filesDir: string;
  webRoot: string;
  migrationsDir: string;
  setupToken?: string;
  /** Where the store lives under its host, e.g. "/store" for https://host/store. Empty when it has the whole host. */
  basePath: string;
  /** Public URL, used for secure cookies and links, e.g. https://apps.example.com */
  publicUrl?: string;
  sessionDays: number;
  /**
   * Which proxies may tell Kofra the client's real address (X-Forwarded-For) and protocol: true for any,
   * false for none, or a list of addresses and ranges. Only trusted proxies' headers count, so a client
   * can't fake its address to get around sign-in limits.
   */
  trustProxy: boolean | string;
  demo: boolean;
  /**
   * Folders on this server that admins may import installers from (KOFRA_IMPORT_DIRS), such as a mounted NAS
   * share. Empty turns folder import off. Only these folders and the folders inside them can be read.
   */
  importDirs: string[];
  ldap?: LdapConfig;
  oidc?: OidcConfig;
  saml?: SamlConfig;
  /** Set to keep release files in an S3-compatible bucket instead of on the local disk. */
  s3?: S3Settings;
  logLevel: string;
  /** Encrypts stored secrets; defaults to a random key in <data dir>/secret.key. */
  secret?: string;
  /** An internal mirror to send desktop downloads to; by default the store links the latest release directly. */
  desktopUrl: string | undefined;
  /** Let Kofra Desktop update itself through this store. */
  desktopUpdates: boolean;
  /** A folder holding Kofra Desktop's latest.json and update files, for stores that can't reach GitHub. */
  desktopUpdateUrl: string | undefined;
  /** How this copy was installed; decides whether the store can update itself. */
  installMethod: "deb" | "msi" | "docker" | "manual";
  /** Look for newer releases on GitHub (admins only see the result). */
  updateCheck: boolean;
  /** GitHub repository releases are read from, owner/name. */
  updateRepo: string;
  /** The ScanCentral SAST client command, set on the server so the web console can't choose a program to run. */
  scancentralClient: string;
  /** Fortify's sourceanalyzer command for scans on this server. Set on the server for the same reason. */
  sourceanalyzer: string;
  /** Fortify's FPRUtility, which counts a scan's issues the way Fortify's reports do. Next to sourceanalyzer by default. */
  fprUtility: string;
  /** Fortify's BIRTReportGenerator, for a PDF report of each scan on this server. No PDF without it. */
  birtReportGenerator?: string;
  /** With an external PostgreSQL and an old built-in database folder, copy the data across once. */
  importBuiltIn: boolean;
}

/** First path segments Kofra uses itself; a base path can't start with one, or "/apps/x" could mean two things. */
export const RESERVED_SEGMENTS = ["api", "apps", "assets", "browse", "admin", "login", "setup", "download", "media", "brand", "pypi", "apt", "rpm", "vscode", "ingest", "healthz", "theme.css", "account", "desktop", "installed", "publish", "manage", "insights", "my-apps", "guides", "developer-access", "forgot-password", "reset-password"];

/**
 * The base path ("" or "/store") and the public address with it. KOFRA_BASE_PATH wins; otherwise the path of
 * KOFRA_PUBLIC_URL is used, so https://host/store alone is enough.
 */
export function resolveBase(publicUrl: string | undefined, basePath: string | undefined): { basePath: string; publicUrl: string | undefined } {
  let origin: string | undefined;
  let pathFromUrl = "";
  if (publicUrl) {
    try {
      const u = new URL(publicUrl);
      origin = u.origin;
      pathFromUrl = u.pathname;
    } catch { origin = publicUrl.replace(/\/+$/, ""); }
  }
  const raw = (basePath ?? pathFromUrl ?? "").trim();
  const clean = raw.replace(/^\/*/, "/").replace(/\/+$/, "");
  const base = clean === "/" ? "" : clean;
  if (base) {
    if (!/^\/[A-Za-z0-9._~-]+(\/[A-Za-z0-9._~-]+)*$/.test(base)) throw new Error(`KOFRA_BASE_PATH "${raw}" isn't a valid path. Use something like /store.`);
    const first = base.split("/")[1]!;
    if (RESERVED_SEGMENTS.includes(first.toLowerCase())) throw new Error(`KOFRA_BASE_PATH can't start with /${first}: Kofra uses that name itself. Choose another, such as /store.`);
  }
  return { basePath: base, publicUrl: origin ? `${origin}${base}` : undefined };
}

/** Proxies on this machine and on private networks are trusted unless KOFRA_TRUST_PROXY says otherwise. */
export const DEFAULT_TRUST_PROXY = "loopback,linklocal,uniquelocal";
export function parseTrustProxy(v: string | undefined): boolean | string {
  const s = (v ?? "").trim();
  if (!s) return DEFAULT_TRUST_PROXY;
  if (/^(1|true|yes|on|all|any)$/i.test(s)) return true;
  if (/^(0|false|no|off|none)$/i.test(s)) return false;
  return s.split(/[\s,]+/).filter(Boolean).join(",");
}

/**
 * Resource folders sit next to the server when installed from a package (KOFRA_HOME, or the
 * bundle's own folder) and in the repository during development.
 */
function resourceDir(name: "web" | "migrations"): string {
  const here = dirname(fileURLToPath(import.meta.url));
  const candidates = [
    process.env.KOFRA_HOME && join(process.env.KOFRA_HOME, name),
    join(here, name),
    name === "web" ? resolve(here, "../../web/public") : resolve(here, "../../../db/migrations"),
  ].filter(Boolean) as string[];
  return candidates.find((c) => existsSync(c)) ?? candidates[candidates.length - 1]!;
}

/** Reads KEY=VALUE lines; used for /etc/kofra/kofra.env and the Windows equivalent. */
export function parseEnvFile(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const i = line.indexOf("=");
    if (i < 1) continue;
    let value = line.slice(i + 1).trim();
    if (/^(["']).*\1$/.test(value)) value = value.slice(1, -1);
    out[line.slice(0, i).trim()] = value;
  }
  return out;
}

/** Where the settings console keeps the values an admin saved in the browser. */
export const consoleFile = (dataDir: string) => join(dataDir, "console.env");

/**
 * Reads the settings layers. Real environment variables win, then what an admin saved in the
 * settings console (`console.env` in the data folder, which the server may write), then the
 * settings file (`KOFRA_CONFIG`, usually owned by root and read-only to the server).
 */
export function readLayers(env: NodeJS.ProcessEnv = process.env) {
  const file = env.KOFRA_CONFIG;
  const fromFile = file && existsSync(file) ? parseEnvFile(readFileSync(file, "utf8")) : {};
  const dataDir = resolve(env.KOFRA_DATA_DIR ?? fromFile.KOFRA_DATA_DIR ?? "./.kofra-data");
  const path = consoleFile(dataDir);
  const fromConsole = existsSync(path) ? parseEnvFile(readFileSync(path, "utf8")) : {};
  return { env, fromConsole, fromFile, dataDir, consolePath: path, configPath: file };
}

/**
 * The first-run setup token the Debian package makes, kept in the data folder rather than kofra.env, so the
 * settings file is the admin's alone and upgrades never find it changed. Deleted once setup is done.
 */
export const setupTokenFile = (dataDir: string) => join(dataDir, "setup-token");
/** A Fortify tool in the same folder as sourceanalyzer when that's given as a full path, otherwise found on the PATH. */
function besideAnalyzer(analyzer: string | undefined, tool: string): string {
  if (!analyzer || !isAbsolute(analyzer)) return tool;
  return join(dirname(analyzer), process.platform === "win32" ? `${tool}.bat` : tool);
}

function readSetupToken(dataDir: string): string | undefined {
  try { return readFileSync(setupTokenFile(dataDir), "utf8").trim() || undefined; } catch { return undefined; }
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const { fromConsole, fromFile } = readLayers(env);
  const get = (k: string) => env[k] ?? fromConsole[k] ?? fromFile[k];
  const dataDir = resolve(get("KOFRA_DATA_DIR") ?? "./.kofra-data");
  const bool = (k: string, d: boolean) => (get(k) === undefined ? d : /^(1|true|yes|on)$/i.test(get(k)!));

  const oidcIssuer = get("KOFRA_OIDC_ISSUER");
  const s3Bucket = get("KOFRA_S3_BUCKET");
  const base = resolveBase(get("KOFRA_PUBLIC_URL") || undefined, get("KOFRA_BASE_PATH") === undefined ? undefined : get("KOFRA_BASE_PATH"));
  return {
    basePath: base.basePath,
    host: get("KOFRA_HOST") ?? "0.0.0.0",
    port: Number(get("KOFRA_PORT") ?? 8080),
    databaseUrl: get("DATABASE_URL") || undefined,
    dataDir,
    filesDir: resolve(get("KOFRA_FILES_DIR") ?? join(dataDir, "files")),
    webRoot: get("KOFRA_WEB_ROOT") ?? resourceDir("web"),
    migrationsDir: get("KOFRA_MIGRATIONS_DIR") ?? resourceDir("migrations"),
    setupToken: get("KOFRA_SETUP_TOKEN") || readSetupToken(dataDir),
    publicUrl: base.publicUrl,
    sessionDays: Number(get("KOFRA_SESSION_DAYS") ?? 14),
    trustProxy: parseTrustProxy(get("KOFRA_TRUST_PROXY")),
    demo: bool("KOFRA_DEMO", false),
    importDirs: (get("KOFRA_IMPORT_DIRS") ?? "").split(/[,\n]/).map((d) => d.trim()).filter(Boolean).map((d) => resolve(d)),
    logLevel: get("KOFRA_LOG_LEVEL") ?? "info",
    secret: get("KOFRA_SECRET") || undefined,
    desktopUrl: get("KOFRA_DESKTOP_URL") || undefined,
    desktopUpdates: bool("KOFRA_DESKTOP_UPDATES", true),
    desktopUpdateUrl: /^https?:\/\//.test(get("KOFRA_DESKTOP_UPDATE_URL") ?? "") ? get("KOFRA_DESKTOP_UPDATE_URL") : undefined,
    installMethod: ["deb", "msi", "docker"].includes(get("KOFRA_INSTALL_METHOD") ?? "") ? (get("KOFRA_INSTALL_METHOD") as "deb" | "msi" | "docker") : "manual",
    updateCheck: bool("KOFRA_UPDATE_CHECK", true),
    importBuiltIn: bool("KOFRA_IMPORT_BUILTIN", true),
    updateRepo: /^[\w.-]+\/[\w.-]+$/.test(get("KOFRA_UPDATE_REPO") ?? "") ? get("KOFRA_UPDATE_REPO")! : "kofrahq/kofra",
    scancentralClient: get("KOFRA_SCANCENTRAL_CLIENT")?.trim() || "scancentral",
    sourceanalyzer: get("KOFRA_SOURCEANALYZER")?.trim() || "sourceanalyzer",
    fprUtility: get("KOFRA_FPRUTILITY")?.trim() || besideAnalyzer(get("KOFRA_SOURCEANALYZER")?.trim(), "FPRUtility"),
    birtReportGenerator: get("KOFRA_BIRT_REPORT_GENERATOR")?.trim() || undefined,
    s3: s3Bucket && get("KOFRA_S3_ACCESS_KEY") && get("KOFRA_S3_SECRET_KEY")
      ? {
          bucket: s3Bucket,
          region: get("KOFRA_S3_REGION") ?? "us-east-1",
          accessKey: get("KOFRA_S3_ACCESS_KEY")!,
          secretKey: get("KOFRA_S3_SECRET_KEY")!,
          endpoint: get("KOFRA_S3_ENDPOINT") || undefined,
          prefix: get("KOFRA_S3_PREFIX") ?? "",
          pathStyle: bool("KOFRA_S3_PATH_STYLE", !!get("KOFRA_S3_ENDPOINT")),
        }
      : undefined,
    oidc: oidcIssuer && get("KOFRA_OIDC_CLIENT_ID") && get("KOFRA_OIDC_CLIENT_SECRET")
      ? {
          issuer: oidcIssuer.replace(/\/+$/, ""),
          clientId: get("KOFRA_OIDC_CLIENT_ID")!,
          clientSecret: get("KOFRA_OIDC_CLIENT_SECRET")!,
          label: get("KOFRA_OIDC_LABEL") ?? "Single sign-on",
          scopes: get("KOFRA_OIDC_SCOPES") ?? "openid email profile",
          groupsClaim: get("KOFRA_OIDC_GROUPS_CLAIM") ?? "groups",
          adminGroup: get("KOFRA_OIDC_ADMIN_GROUP") || undefined,
          publisherGroup: get("KOFRA_OIDC_PUBLISHER_GROUP") || undefined,
          allowedDomains: (get("KOFRA_OIDC_ALLOWED_DOMAINS") ?? "").split(",").map((d) => d.trim().toLowerCase()).filter(Boolean),
        }
      : undefined,
    saml: get("KOFRA_SAML_ENTRY_POINT") && get("KOFRA_SAML_IDP_CERT")
      ? {
          entryPoint: get("KOFRA_SAML_ENTRY_POINT")!.trim(),
          idpCerts: splitCerts(get("KOFRA_SAML_IDP_CERT")!),
          idpIssuer: get("KOFRA_SAML_IDP_ISSUER")?.trim() || undefined,
          entityId: get("KOFRA_SAML_ENTITY_ID")?.trim() || undefined,
          label: get("KOFRA_SAML_LABEL") || "your company account",
          emailAttribute: get("KOFRA_SAML_EMAIL_ATTRIBUTE")?.trim() || undefined,
          nameAttribute: get("KOFRA_SAML_NAME_ATTRIBUTE")?.trim() || undefined,
          groupsAttribute: get("KOFRA_SAML_GROUPS_ATTRIBUTE")?.trim() || "groups",
          adminGroup: get("KOFRA_SAML_ADMIN_GROUP") || undefined,
          publisherGroup: get("KOFRA_SAML_PUBLISHER_GROUP") || undefined,
          allowedDomains: (get("KOFRA_SAML_ALLOWED_DOMAINS") ?? "").split(",").map((d) => d.trim().toLowerCase()).filter(Boolean),
        }
      : undefined,
    ldap: ldapFromSettings(get),
  };
}
