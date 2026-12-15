import type { Readable } from "node:stream";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import type { Db } from "./db.js";
import { type Ctx, type CurrentUser, HttpError, can, requireUser } from "./http.js";
import { inBackground } from "./mail.js";
import type { Storage } from "./storage.js";
import { policyOf } from "./store.js";
import { listZip, readZipEntry } from "./zip.js";

/*
 * Network checks: which internet addresses an uploaded file may contact, for the people approving it.
 *
 * Kofra reads every uploaded file in the background ("static" check): the URLs, host names and address:port pairs
 * written in it, and the analytics and crash-reporting SDKs it carries. Zip-based packages (APK, VSIX, wheels, JARs,
 * MSIX, NuGet) are opened and read entry by entry. Parts compressed in ways Kofra can't open (cabinets inside an
 * MSI, NSIS and Inno Setup installers, UPX) make the report "partial": the approver is told so.
 *
 * A static check finds addresses written in the file, not what it does. An outside sandbox can install and run the
 * file and post what it actually contacted ("sandbox" report), with a token that may do nothing else.
 *
 * Whether an address is allowed is decided when a report is read, against the store's allowed addresses.
 */

/* ---------- what counts as an address ---------- */

const MAX_HOSTS = 500;
const MAX_EXAMPLES = 3;
const MAX_WHERE = 3;
/** Files up to this size are read whole, so zip packages can be opened; larger ones are read as a stream. */
const WHOLE_FILE = 256 * 1024 ** 2;
const ENTRY_LIMIT = 64 * 1024 ** 2;
const UNPACK_BUDGET = 1024 ** 3;
const WINDOW = 8 * 1024 ** 2;
const OVERLAP = 4096;

/*
 * Top-level domains a bare host name (one without a scheme) must end in to count. Kept short on purpose: binaries are
 * full of dotted names (System.IO, libfoo.so, index.md) and a short list of common TLDs that aren't also common
 * file extensions keeps them out. Addresses inside URLs count whatever their TLD.
 */
const BARE_TLDS = [
  "com", "net", "org", "io", "co", "ai", "dev", "cloud", "info", "biz", "xyz", "online", "site", "tech", "top", "pro", "me", "tv", "cc",
  "us", "uk", "de", "fr", "nl", "eu", "in", "cn", "ru", "jp", "kr", "br", "au", "ca", "ch", "se", "no", "fi", "dk", "es", "it", "pt",
  "be", "at", "cz", "ie", "il", "sg", "hk", "tw", "nz", "za", "mx", "ar", "tr", "ua", "vn", "id", "my", "th", "ph", "ir", "gg", "ly", "to",
  "gov", "edu", "mil", "int",
];
const URL_RE = /\b(?:https?|wss?|ftps?|sftp|mqtts?|tcp|udp|ldaps?|smtps?|amqps?|grpcs?):\/\/[^\s"'<>\\^`{|}()[\]]{3,}/gi;
const BARE_RE = new RegExp(`(?<![\\w.@/-])((?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\\.)+(?:${BARE_TLDS.join("|")}))(?::(\\d{2,5}))?(?![\\w-]|\\.[\\w-])`, "g");
const IP_PORT_RE = /(?<![\d.])((?:25[0-5]|2[0-4]\d|1?\d?\d)(?:\.(?:25[0-5]|2[0-4]\d|1?\d?\d)){3}):(\d{2,5})(?![\d.])/g;
const HOST_RE = /^(?:[a-z0-9_](?:[a-z0-9_-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{1,62}$/;
const IPV4_RE = /^(?:25[0-5]|2[0-4]\d|1?\d?\d)(?:\.(?:25[0-5]|2[0-4]\d|1?\d?\d)){3}$/;
const SINGLE_LABEL_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

/** Analytics and crash-reporting SDKs: the hosts they send to and names found in their code. */
const SDKS: Array<{ name: string; hosts: string[]; markers: string[] }> = [
  { name: "Sentry", hosts: ["sentry.io"], markers: ["io.sentry", "@sentry/", "sentry_sdk", "Sentry.Protocol", "sentry-native"] },
  { name: "Google Analytics / Firebase", hosts: ["google-analytics.com", "analytics.google.com", "app-measurement.com", "googletagmanager.com", "firebaseio.com", "firebaselogging-pa.googleapis.com", "crashlytics.com"], markers: ["com.google.firebase.analytics", "com.google.firebase.crashlytics", "FirebaseAnalytics", "FirebaseCrashlytics"] },
  { name: "Microsoft Application Insights", hosts: ["dc.services.visualstudio.com", "applicationinsights.azure.com", "dc.applicationinsights.microsoft.com"], markers: ["Microsoft.ApplicationInsights", "@microsoft/applicationinsights"] },
  { name: "Visual Studio App Center", hosts: ["appcenter.ms"], markers: ["Microsoft.AppCenter", "com.microsoft.appcenter"] },
  { name: "Mixpanel", hosts: ["mixpanel.com"], markers: ["com.mixpanel", "mixpanel-browser"] },
  { name: "Segment", hosts: ["segment.io", "segment.com"], markers: ["com.segment.analytics", "@segment/analytics"] },
  { name: "Amplitude", hosts: ["amplitude.com"], markers: ["com.amplitude", "@amplitude/"] },
  { name: "Bugsnag", hosts: ["bugsnag.com"], markers: ["com.bugsnag", "@bugsnag/"] },
  { name: "Datadog", hosts: ["datadoghq.com", "datadoghq.eu", "ddog-gov.com"], markers: ["com.datadog", "@datadog/", "dd-trace"] },
  { name: "New Relic", hosts: ["nr-data.net", "newrelic.com"], markers: ["com.newrelic", "NewRelic.Agent"] },
  { name: "PostHog", hosts: ["posthog.com"], markers: ["posthog-js", "posthog-node", "com.posthog"] },
  { name: "Rollbar", hosts: ["rollbar.com"], markers: ["com.rollbar", "rollbar.js"] },
  { name: "Raygun", hosts: ["raygun.io", "raygun.com"], markers: ["Mindscape.Raygun4Net", "com.raygun"] },
  { name: "AppsFlyer", hosts: ["appsflyer.com"], markers: ["com.appsflyer"] },
  { name: "Adjust", hosts: ["adjust.com"], markers: ["com.adjust.sdk"] },
  { name: "OneSignal", hosts: ["onesignal.com"], markers: ["com.onesignal"] },
  { name: "Facebook SDK", hosts: ["graph.facebook.com"], markers: ["com.facebook.appevents", "FBSDKCoreKit"] },
  { name: "Heap", hosts: ["heapanalytics.com"], markers: [] },
  { name: "Hotjar", hosts: ["hotjar.com"], markers: [] },
  { name: "LogRocket", hosts: ["logrocket.io", "lr-ingest.io", "logrocket.com"], markers: [] },
  { name: "Countly", hosts: ["count.ly"], markers: ["ly.count.android"] },
  { name: "Matomo", hosts: ["matomo.cloud"], markers: ["matomo.php", "piwik.js"] },
  { name: "Plausible", hosts: ["plausible.io"], markers: [] },
];
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
const MARKER_RE = new RegExp(SDKS.flatMap((s) => s.markers).map(escapeRe).join("|"), "g");
const SDK_BY_MARKER = new Map(SDKS.flatMap((s) => s.markers.map((m) => [m, s.name] as const)));

/** Parts of a file Kofra can't open, by the bytes that mark them. */
const PACKED: Array<[string, string]> = [
  ["MSCF\0\0\0\0", "cabinet archives (as inside MSI packages)"],
  ["NullsoftInst", "an NSIS installer's compressed data"],
  ["Inno Setup Setup Data", "an Inno Setup installer's compressed data"],
  ["7z\xbc\xaf\x27\x1c", "a 7-Zip archive"],
  ["UPX!", "UPX-packed code"],
  ["\xfd7zXZ\0", "XZ-compressed data"],
];
const PACKED_START: Array<[string, string]> = [
  ["\x1f\x8b", "gzip-compressed data"],
  ["BZh", "bzip2-compressed data"],
  ["\x28\xb5\x2f\xfd", "zstd-compressed data"],
  ["!<arch>\n", "a Debian package's compressed contents"],
  ["\xed\xab\xee\xdb", "an RPM package's compressed contents"],
  ["xar!", "a macOS installer package's compressed contents"],
];

export interface FoundHost {
  host: string;
  ports: number[];
  examples: string[];
  where: string[];
  sdk?: string;
  /** Sandbox reports: the addresses the host resolved to. */
  ips?: string[];
}

export interface Analysis {
  coverage: "full" | "partial";
  hosts: FoundHost[];
  sdks: string[];
  notes: string | null;
}

class Collector {
  private hosts = new Map<string, FoundHost>();
  readonly sdks = new Set<string>();
  readonly packed = new Set<string>();
  truncated = false;

  add(rawHost: string, opts: { port?: number; example?: string; where: string }) {
    const host = rawHost.toLowerCase().replace(/\.$/, "");
    if (!(HOST_RE.test(host) || IPV4_RE.test(host) || SINGLE_LABEL_RE.test(host))) return;
    let h = this.hosts.get(host);
    if (!h) {
      if (this.hosts.size >= MAX_HOSTS) { this.truncated = true; return; }
      h = { host, ports: [], examples: [], where: [] };
      const sdk = sdkForHost(host);
      if (sdk) { h.sdk = sdk; this.sdks.add(sdk); }
      this.hosts.set(host, h);
    }
    if (opts.port && opts.port > 0 && opts.port < 65536 && !h.ports.includes(opts.port) && h.ports.length < 10) h.ports.push(opts.port);
    if (opts.example && h.examples.length < MAX_EXAMPLES && !h.examples.includes(opts.example)) h.examples.push(opts.example.slice(0, 200));
    if (h.where.length < MAX_WHERE && !h.where.includes(opts.where)) h.where.push(opts.where);
  }

  /** Reads addresses out of one printable string. */
  scanString(s: string, where: string) {
    MARKER_RE.lastIndex = 0;
    for (const m of s.matchAll(MARKER_RE)) {
      const sdk = SDK_BY_MARKER.get(m[0]);
      if (sdk) this.sdks.add(sdk);
    }
    if (!s.includes(".") && !s.includes("://")) return;
    for (const m of s.matchAll(URL_RE)) {
      const url = m[0].replace(/[.,;:]+$/, "");
      const authority = url.slice(url.indexOf("://") + 3).split(/[/?#]/)[0]!.split("@").pop()!;
      const at = /^(.*?)(?::(\d{1,5}))?$/.exec(authority)!;
      this.add(at[1]!, { port: at[2] ? Number(at[2]) : undefined, example: url, where });
    }
    const outside = s.replace(URL_RE, " ");
    for (const m of outside.matchAll(BARE_RE)) this.add(m[1]!, { port: m[2] ? Number(m[2]) : undefined, where });
    for (const m of outside.matchAll(IP_PORT_RE)) this.add(m[1]!, { port: Number(m[2]), where });
  }

  /** Reads one piece of a file: its printable ASCII and UTF-16 (as Windows programs store text) strings. */
  scanBytes(buf: Buffer, where: string) {
    const text = buf.toString("latin1");
    for (const [sig, what] of PACKED) if (text.includes(sig)) this.packed.add(what);
    for (const m of text.matchAll(/[\x20-\x7e]{6,}/g)) this.scanString(m[0], where);
    for (const m of text.matchAll(/(?:[\x20-\x7e]\x00){6,}/g)) {
      // "token\0" followed by UTF-16 "h\0t\0…" reads as UTF-16 "nhttps…": a run that starts right after printable
      // ASCII took that string's last letter, so it goes back.
      const s = m[0].replace(/\x00/g, "");
      this.scanString(m.index > 0 && /[\x20-\x7e]/.test(text[m.index - 1]!) ? s.slice(1) : s, where);
    }
  }

  result(): Analysis {
    const notes: string[] = [];
    if (this.packed.size) notes.push(`Some parts couldn't be opened: ${[...this.packed].join(", ")}. Addresses inside them aren't listed; a sandbox run shows them.`);
    if (this.truncated) notes.push(`Only the first ${MAX_HOSTS} addresses are listed.`);
    return {
      coverage: this.packed.size ? "partial" : "full",
      hosts: [...this.hosts.values()].sort((a, b) => a.host.localeCompare(b.host)),
      sdks: [...this.sdks].sort(),
      notes: notes.join(" ") || null,
    };
  }
}

function sdkForHost(host: string): string | undefined {
  return SDKS.find((s) => s.hosts.some((h) => host === h || host.endsWith(`.${h}`)))?.name;
}

/** Reads a buffer in windows that overlap a little, so a string across a boundary isn't lost. */
function scanBuffer(c: Collector, buf: Buffer, where: string) {
  for (let off = 0; off < buf.length; off += WINDOW) c.scanBytes(buf.subarray(Math.max(0, off - OVERLAP), Math.min(buf.length, off + WINDOW)), where);
}

const isZip = (b: Buffer) => b.length >= 4 && b.readUInt32LE(0) === 0x04034b50;

function scanZip(c: Collector, buf: Buffer, where: string, depth: number, budget: { left: number }) {
  let entries;
  try {
    entries = listZip(buf);
  } catch (err) {
    c.packed.add(`a zip archive Kofra can't read (${(err as Error).message})`);
    scanBuffer(c, buf, where);
    return;
  }
  for (const e of entries.values()) {
    if (e.name.endsWith("/")) continue;
    const path = where ? `${where}!/${e.name}` : e.name;
    if (e.size > ENTRY_LIMIT || e.size > budget.left || (e.method !== 0 && e.method !== 8)) {
      c.packed.add(e.method !== 0 && e.method !== 8 ? "zip entries compressed with an unusual method" : "zip entries too large to unpack");
      continue;
    }
    let data: Buffer;
    try {
      data = readZipEntry(buf, e, ENTRY_LIMIT);
    } catch {
      c.packed.add("damaged zip entries");
      continue;
    }
    budget.left -= data.length;
    if (depth < 2 && isZip(data)) scanZip(c, data, path, depth + 1, budget);
    else scanBuffer(c, data, path);
  }
}

/** What a file may contact, read from the file itself. */
export async function analyseFile(open: () => Promise<{ stream: Readable; size: number }>, fileName: string): Promise<Analysis> {
  const c = new Collector();
  const { stream, size } = await open();
  const where = "";
  if (/\.dmg$/i.test(fileName)) c.packed.add("a compressed disk image");
  if (size <= WHOLE_FILE) {
    const parts: Buffer[] = [];
    for await (const chunk of stream) parts.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    const buf = Buffer.concat(parts);
    if (isZip(buf)) scanZip(c, buf, where, 0, { left: UNPACK_BUDGET });
    else {
      const head = buf.subarray(0, 8).toString("latin1");
      for (const [sig, what] of PACKED_START) if (head.startsWith(sig)) c.packed.add(what);
      scanBuffer(c, buf, where);
    }
    return c.result();
  }
  // Large files: read as a stream, keeping a little of each window for the next.
  let tail = Buffer.alloc(0);
  let pending: Buffer[] = [];
  let pendingSize = 0;
  let first = true;
  const flush = () => {
    const window = Buffer.concat([tail, ...pending]);
    if (first) {
      first = false;
      if (isZip(window)) c.packed.add("a zip archive too large to open");
      const head = window.subarray(0, 8).toString("latin1");
      for (const [sig, what] of PACKED_START) if (head.startsWith(sig)) c.packed.add(what);
    }
    c.scanBytes(window, where);
    tail = window.subarray(Math.max(0, window.length - OVERLAP));
    pending = [];
    pendingSize = 0;
  };
  for await (const chunk of stream) {
    const b = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    pending.push(b);
    pendingSize += b.length;
    if (pendingSize >= WINDOW) flush();
  }
  if (pendingSize) flush();
  return c.result();
}

/* ---------- allowed and usual addresses ---------- */

const ipNum = (ip: string) => ip.split(".").reduce((n, p) => n * 256 + Number(p), 0);

export function hostAllowed(host: string, allowed: string[]): boolean {
  const isIp = IPV4_RE.test(host);
  for (const raw of allowed) {
    const a = raw.toLowerCase().replace(/^\*\./, "");
    if (isIp && a.includes("/")) {
      const [base, bits] = a.split("/");
      const mask = Number(bits) === 0 ? 0 : (~0 << (32 - Number(bits))) >>> 0;
      if (((ipNum(host) & mask) >>> 0) === ((ipNum(base!) & mask) >>> 0)) return true;
    } else if (host === a || (!isIp && host.endsWith(`.${a}`))) return true;
  }
  return false;
}

const suffix = (host: string, list: string[]) => list.some((d) => host === d || host.endsWith(`.${d}`));
const SCHEMA_HOSTS = ["w3.org", "schemas.microsoft.com", "openxmlformats.org", "xmlsoap.org", "schemas.android.com", "purl.org", "ns.adobe.com",
  "xmlns.com", "xml.org", "json-schema.org", "schema.org", "relaxng.org", "xmlpull.org", "ns.apple.com", "schemas.datacontract.org"];
const LICENCE_HOSTS = ["opensource.org", "gnu.org", "fsf.org", "creativecommons.org", "spdx.org"];
const CERT_HOSTS = ["digicert.com", "symcb.com", "symcd.com", "verisign.com", "sectigo.com", "comodoca.com", "usertrust.com", "globalsign.com",
  "globalsign.net", "entrust.net", "letsencrypt.org", "lencr.org", "identrust.com", "pki.goog", "thawte.com", "geotrust.com", "amazontrust.com",
  "ssl.com", "msocsp.com", "crl.microsoft.com", "oneocsp.microsoft.com", "crl.apple.com", "ocsp.apple.com", "certificates.godaddy.com", "certs.godaddy.com"];
const EXAMPLE_HOSTS = ["example.com", "example.org", "example.net", "example", "test", "invalid", "localhost"];
const LOCAL_SUFFIXES = ["local", "localhost", "internal", "lan", "home.arpa", "corp", "intranet"];
/** Addresses on hosts that also serve other things, counted as usual only for these paths. */
const USUAL_PATHS: Array<[string, RegExp, string]> = [
  ["apple.com", /^\/(DTDs|appleca|certificateauthority)\b/i, "A document type or certificate reference"],
  ["microsoft.com", /^\/(pki|pkiops|schemas)\b/i, "A certificate or schema reference"],
  ["apache.org", /^\/(licenses|xml|xslt)\b/i, "A licence or schema reference"],
  ["mozilla.org", /^\/(MPL|en-US\/MPL)\b/i, "A licence reference"],
];

function isPrivateIp(ip: string): boolean {
  const [a, b] = ip.split(".").map(Number) as [number, number];
  return a === 10 || a === 127 || a === 0 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254) || (a === 100 && b >= 64 && b <= 127);
}

/**
 * Why an address is usually nothing to worry about, or undefined. Static reports only: an address a sandbox saw
 * contacted is never waved through this way, except on your own network.
 */
export function usualReason(h: Pick<FoundHost, "host" | "examples">, source: "static" | "sandbox"): string | undefined {
  const host = h.host;
  if (IPV4_RE.test(host)) return isPrivateIp(host) ? "Your own network" : undefined;
  if (SINGLE_LABEL_RE.test(host) && !host.includes(".")) return host === "localhost" ? "This computer" : "A name on your own network";
  if (suffix(host, LOCAL_SUFFIXES)) return "A name on your own network";
  if (source === "sandbox") return undefined;
  if (suffix(host, EXAMPLE_HOSTS)) return "A placeholder address";
  if (suffix(host, SCHEMA_HOSTS)) return "A document schema name, not fetched";
  if (suffix(host, LICENCE_HOSTS)) return "A licence reference";
  if (suffix(host, CERT_HOSTS)) return "Certificate checks made by the operating system";
  const paths = h.examples.map((e) => { try { return new URL(e).pathname; } catch { return ""; } });
  if (paths.length && h.examples.every((e) => /\.(crl|crt|cer|p7c)(\?|$)/i.test(e))) return "Certificate checks made by the operating system";
  for (const [domain, re, why] of USUAL_PATHS) if (suffix(host, [domain]) && paths.length && paths.every((p) => re.test(p))) return why;
  return undefined;
}

/* ---------- reports as approvers see them ---------- */

interface ReportRow {
  artifact_id: string; source: "static" | "sandbox"; status: "pending" | "done" | "failed"; coverage: "full" | "partial" | null;
  hosts: FoundHost[]; sdks: string[]; notes: string | null; error: string | null; tool: string | null; finished_at: string | null;
}

export type HostStatus = "allowed" | "unlisted" | "usual";

export function reportView(r: ReportRow, allowed: string[]) {
  const hosts = r.hosts.map((h) => {
    const usual = usualReason(h, r.source);
    const status: HostStatus = hostAllowed(h.host, allowed) ? "allowed" : usual ? "usual" : "unlisted";
    return { ...h, status, ...(status === "usual" ? { reason: usual } : {}) };
  });
  return {
    source: r.source, status: r.status, coverage: r.coverage, tool: r.tool, notes: r.notes, error: r.error, finishedAt: r.finished_at, hosts, sdks: r.sdks,
    unlisted: hosts.filter((h) => h.status === "unlisted").length,
  };
}
export type ReportView = ReturnType<typeof reportView>;

export interface FileNetwork { static: ReportView | null; sandbox: ReportView | null; unlisted: string[] }

/** The network reports of many files at once, keyed by file id. */
export async function networkFor(ctx: Ctx, artifactIds: string[]): Promise<Map<string, FileNetwork>> {
  const out = new Map<string, FileNetwork>();
  if (!artifactIds.length) return out;
  const allowed = policyOf(await ctx.store()).allowedHosts;
  const rows = await ctx.db.query<ReportRow>(
    "SELECT artifact_id, source, status, coverage, hosts, sdks, notes, error, tool, finished_at FROM network_reports WHERE artifact_id = ANY($1)", [artifactIds]);
  for (const id of artifactIds) out.set(id, { static: null, sandbox: null, unlisted: [] });
  for (const r of rows) out.get(r.artifact_id)![r.source] = reportView(r, allowed);
  for (const n of out.values()) {
    n.unlisted = [...new Set([...(n.static?.hosts ?? []), ...(n.sandbox?.hosts ?? [])].filter((h) => h.status === "unlisted").map((h) => h.host))].sort();
  }
  return out;
}

/** Whether a release's own check is still running, and the addresses its files may contact that aren't allowed. */
export async function releaseNetwork(ctx: Ctx, db: Db, releaseId: string): Promise<{ checking: boolean; unlisted: string[] }> {
  const files = await db.query<{ id: string }>("SELECT id FROM artifacts WHERE release_id = $1", [releaseId]);
  const reports = await networkFor({ ...ctx, db }, files.map((f) => f.id));
  const all = [...reports.values()];
  return {
    checking: all.some((n) => n.static?.status === "pending"),
    unlisted: [...new Set(all.flatMap((n) => n.unlisted))].sort(),
  };
}

/* ---------- the background queue ---------- */

/** Adds a pending static check for each new file. Call inside the transaction that adds the files. */
export async function queueStaticChecks(db: Db, storeId: string, artifactIds: string[]) {
  for (const id of artifactIds) {
    await db.query("INSERT INTO network_reports (store_id, artifact_id, source) VALUES ($1, $2, 'static') ON CONFLICT DO NOTHING", [storeId, id]);
  }
}

const runners = new WeakMap<Ctx, { running: boolean; again: boolean }>();

/** Runs the waiting static checks, one file at a time, in the background. Safe to call often. */
export function runNetworkChecks(ctx: Ctx) {
  let r = runners.get(ctx);
  if (!r) runners.set(ctx, (r = { running: false, again: false }));
  if (r.running) { r.again = true; return; }
  r.running = true;
  r.again = false;
  const state = r;
  inBackground((async () => {
    try {
      while (await runOne(ctx)) { /* next */ }
    } catch (err) {
      ctx.log?.warn({ err: String(err) }, "Network checks stopped");
    } finally {
      state.running = false;
      if (state.again) runNetworkChecks(ctx);
    }
  })());
}

async function runOne(ctx: Ctx): Promise<boolean> {
  const store = await ctx.store();
  if (!store) return false;
  const job = await ctx.db.one<{ id: string; storage_key: string; file_name: string }>(
    `SELECT n.id, f.storage_key, f.file_name FROM network_reports n JOIN artifacts f ON f.id = n.artifact_id
      WHERE n.store_id = $1 AND n.source = 'static' AND n.status = 'pending' ORDER BY n.created_at LIMIT 1`,
    [store.id],
  );
  if (!job) return false;
  try {
    const a = await analyseFile(() => ctx.storage.open(job.storage_key), job.file_name);
    await ctx.db.query(
      "UPDATE network_reports SET status = 'done', coverage = $2, hosts = $3, sdks = $4, notes = $5, error = NULL, finished_at = now() WHERE id = $1",
      [job.id, a.coverage, JSON.stringify(a.hosts), JSON.stringify(a.sdks), a.notes],
    );
  } catch (err) {
    await ctx.db.query("UPDATE network_reports SET status = 'failed', error = $2, finished_at = now() WHERE id = $1", [job.id, String((err as Error).message ?? err).slice(0, 500)]);
  }
  return true;
}

/* ---------- routes ---------- */

const Connection = z.object({
  host: z.string().trim().max(253).optional(),
  ip: z.string().trim().max(45).optional(),
  port: z.number().int().min(0).max(65535).optional(),
  protocol: z.string().trim().max(20).optional(),
}).refine((c) => c.host || c.ip, "Each connection needs a host or an ip");

const SandboxReport = z.object({
  tool: z.string().trim().min(1).max(80),
  connections: z.array(Connection).max(5000),
  notes: z.string().trim().max(2000).optional(),
});

/**
 * Sandbox reporting is for a token made only for it (scope "sandbox", by an admin) or for an admin signed in,
 * who can paste in what they saw in a test machine themselves.
 */
function requireSandbox(req: FastifyRequest): CurrentUser {
  const u = requireUser(req);
  if (u.role !== "admin") throw new HttpError(403, "Only admins and sandbox tokens report sandbox results");
  if (u.via === "token" && !u.scopes?.includes("sandbox")) throw new HttpError(403, `This token lacks the "sandbox" scope`);
  return u;
}

export function networkRoutes(app: FastifyInstance, ctx: Ctx) {
  // Picks up checks left waiting when the server stopped.
  app.addHook("onReady", async () => { runNetworkChecks(ctx); });

  /** For a sandbox: files of releases waiting for approval that it hasn't reported on yet. */
  app.get("/api/v1/network-checks/queue", async (req) => {
    const u = requireSandbox(req);
    const rows = await ctx.db.query<{ id: string; file_name: string; sha256: string; size: string; os: string; arch: string; slug: string; version: string }>(
      `SELECT f.id, f.file_name, f.sha256, f.size, f.os, f.arch, a.slug, r.version
         FROM artifacts f JOIN releases r ON r.id = f.release_id JOIN apps a ON a.id = r.app_id
        WHERE f.store_id = $1 AND r.state = 'in_review'
          AND NOT EXISTS (SELECT 1 FROM network_reports n WHERE n.artifact_id = f.id AND n.source = 'sandbox' AND n.status = 'done')
        ORDER BY r.created_at, f.file_name LIMIT 100`,
      [u.storeId],
    );
    return {
      items: rows.map((f) => ({
        id: f.id, fileName: f.file_name, sha256: f.sha256, size: Number(f.size), os: f.os, arch: f.arch, app: f.slug, version: f.version,
        download: `/download/${f.id}`, report: `/api/v1/artifacts/${f.id}/network-report`,
      })),
    };
  });

  /** A sandbox's result for one file: every connection it saw. Replaces an earlier sandbox result. */
  app.put<{ Params: { id: string } }>("/api/v1/artifacts/:id/network-report", async (req) => {
    const u = requireSandbox(req);
    if (!/^[0-9a-f-]{36}$/.test(req.params.id)) throw new HttpError(404, "File not found");
    const f = await ctx.db.one<{ id: string; file_name: string; slug: string; version: string }>(
      `SELECT f.id, f.file_name, a.slug, r.version FROM artifacts f JOIN releases r ON r.id = f.release_id JOIN apps a ON a.id = r.app_id
        WHERE f.id = $1 AND f.store_id = $2`,
      [req.params.id, u.storeId],
    );
    if (!f) throw new HttpError(404, "File not found");
    const body = SandboxReport.parse(req.body);
    const hosts = new Map<string, FoundHost>();
    for (const c of body.connections) {
      const name = (c.host || c.ip)!.toLowerCase().replace(/\.$/, "");
      if (!(HOST_RE.test(name) || IPV4_RE.test(name) || SINGLE_LABEL_RE.test(name) || /^[0-9a-f:]+$/.test(name))) continue;
      let h = hosts.get(name);
      if (!h) {
        if (hosts.size >= MAX_HOSTS) continue;
        h = { host: name, ports: [], examples: [], where: [] };
        const sdk = sdkForHost(name);
        if (sdk) h.sdk = sdk;
        hosts.set(name, h);
      }
      if (c.port && !h.ports.includes(c.port) && h.ports.length < 10) h.ports.push(c.port);
      if (c.ip && c.host && c.ip !== name) h.ips = [...new Set([...(h.ips ?? []), c.ip])].slice(0, 10);
      if (c.protocol && !h.where.includes(c.protocol.toLowerCase()) && h.where.length < MAX_WHERE) h.where.push(c.protocol.toLowerCase());
    }
    const list = [...hosts.values()].sort((a, b) => a.host.localeCompare(b.host));
    const sdks = [...new Set(list.map((h) => h.sdk).filter(Boolean))].sort() as string[];
    await ctx.db.query(
      `INSERT INTO network_reports (store_id, artifact_id, source, status, coverage, hosts, sdks, notes, tool, finished_at)
       VALUES ($1, $2, 'sandbox', 'done', 'full', $3, $4, $5, $6, now())
       ON CONFLICT (artifact_id, source) DO UPDATE SET status = 'done', coverage = 'full', hosts = EXCLUDED.hosts, sdks = EXCLUDED.sdks,
         notes = EXCLUDED.notes, tool = EXCLUDED.tool, error = NULL, finished_at = now()`,
      [u.storeId, f.id, JSON.stringify(list), JSON.stringify(sdks), body.notes || null, body.tool],
    );
    await ctx.db.query(
      "INSERT INTO audit_events (store_id, actor_id, source, action, target, details, hash) VALUES ($1, $2, $3, 'release.sandbox-report', $4, $5, md5($4 || now()::text))",
      [u.storeId, u.id, u.via === "token" ? "api" : "web", `${f.slug}@${f.version}/${f.file_name}`, { tool: body.tool, hosts: list.length }],
    );
    const view = (await networkFor(ctx, [f.id])).get(f.id)!;
    return view.sandbox;
  });

  /** A release's network reports, for its publisher and the people who manage or approve it. */
  app.get<{ Params: { id: string } }>("/api/v1/releases/:id/network", async (req) => {
    const u = requireUser(req, "publisher");
    if (!/^[0-9a-f-]{36}$/.test(req.params.id)) throw new HttpError(404, "Release not found");
    const r = await ctx.db.one<{ id: string; owner_id: string | null }>(
      "SELECT r.id, a.owner_id FROM releases r JOIN apps a ON a.id = r.app_id WHERE r.id = $1 AND r.store_id = $2", [req.params.id, u.storeId]);
    if (!r) throw new HttpError(404, "Release not found");
    if (!(u.role === "admin" || u.id === r.owner_id || can(u, "apps.manage") || can(u, "releases.review"))) throw new HttpError(404, "Release not found");
    const files = await ctx.db.query<{ id: string; file_name: string }>("SELECT id, file_name FROM artifacts WHERE release_id = $1 ORDER BY file_name", [r.id]);
    const reports = await networkFor(ctx, files.map((f) => f.id));
    return { items: files.map((f) => ({ id: f.id, fileName: f.file_name, ...reports.get(f.id)! })) };
  });
}
