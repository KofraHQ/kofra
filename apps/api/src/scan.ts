import { spawn } from "node:child_process";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { Readable } from "node:stream";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { FlowSnapshot } from "./approvals.js";
import { type Ctx, type CurrentUser, HttpError, can, requireUser } from "./http.js";
import { Mailer, inBackground } from "./mail.js";
import { outboundUrl } from "./outbound.js";
import type { Db } from "./db.js";
import { type SnapshotView, canSeeSource, fetchSource, latestSnapshot, saveSnapshot, sourceRequestOf } from "./source.js";
import { REPORT_TEMPLATES, type ReportTemplate, ScanStopped, type Unscanned, analyze, analyzerVersion, notScanned, stopAnalyzers } from "./sourceanalyzer.js";
import type { StoredFile } from "./storage.js";
import { FileTooLargeError } from "./storage.js";
import { policyOf } from "./store.js";
import { type Finding, type Marked, applyFalseAlarms, canMarkFalseAlarms, falseAlarmsFor, fingerprint, readArchive } from "./scan-marks.js";
import { listZip, readZipEntry, safeEntryPath } from "./zip.js";

/*
 * The security scan before review.
 *
 * When code scanning is on, every release that comes with source code is scanned before anyone reviews it. The
 * snapshot goes to the store's scanner and the release waits in "scanning". The result is judged against the
 * store's pass rule (for example: no Critical and no High issues):
 *   - pass: the release moves on to review (or is published when it needs no review), and reviewers see the summary;
 *   - fail: the release waits in "scan_failed". The publisher sees the issues by file and line on the app's page and
 *     by email, fixes them, and sends new source for the same release. Version, files, notes and answers stay.
 *
 * Scanners, one picked by an admin:
 *   - ssc: Fortify Software Security Center with ScanCentral SAST. Kofra runs the ScanCentral client on the source
 *     to submit it, follows the job in SSC, then reads the issues from the application version in SSC.
 *   - fod: Fortify on Demand. Kofra uploads the zip as a static scan of a release, follows it, then reads the issues.
 *   - sca: Fortify's sourceanalyzer, installed on the Kofra server. Kofra runs it on the source itself and reads its
 *     results file, so no SSC, ScanCentral or Fortify on Demand is needed.
 *   - test: a stand-in built into Kofra that reads the source for a few well-known problems (hard-coded passwords,
 *     eval, weak hashes…). It's only for trying the flow; it is not a security scan.
 */

/* ---------------- settings ---------------- */

export interface Rule { critical: number | null; high: number | null; medium: number | null; low: number | null }
export const DEFAULT_RULE: Rule = { critical: 0, high: 0, medium: null, low: null };
const SEVERITIES = ["critical", "high", "medium", "low"] as const;
type Severity = (typeof SEVERITIES)[number];
export type Counts = Record<Severity, number>;

export interface ScannerSettings {
  enabled: boolean;
  provider: "ssc" | "fod" | "sca" | "test";
  rule: Rule;
  ssc?: { url: string; tokenSealed?: string; controllerUrl?: string; application: string; version: string; autoCreate: boolean; issueTemplate?: string };
  fod?: {
    apiUrl: string; portalUrl?: string; clientId: string; secretSealed?: string; application: string; release: string; autoCreate: boolean;
    /** What a new application and its static scan need in FoD. Only used when Kofra creates them. */
    setup?: { ownerId?: number; assessmentTypeId?: number; entitlementId?: number; technologyStackId?: number; languageLevelId?: number };
  };
  sca?: ScaSettings;
  /** Apps an admin pointed at an existing Fortify entry, instead of the one Kofra names or creates. */
  mappings?: Mapping[];
}

export interface ScaSettings {
  /** The most memory a scan may use. Left out, Fortify decides from the server's memory. */
  memoryGb?: number;
  timeoutMinutes: number;
  /** Judge a scan even when Fortify left out code that it can only read during a build, such as C and C++. */
  allowSkipped: boolean;
  /** The PDF report made with BIRTReportGenerator, when it's set up on the server. */
  reportTemplate?: ReportTemplate;
}

/** What a scan on this server leaves to download. */
export interface Artifacts { fpr?: { key: string; size: number }; pdf?: { key: string; size: number; template: string } }

export interface Mapping { slug: string; application: string; version: string }

export function scannerOf(settings: Record<string, unknown> | undefined): ScannerSettings | undefined {
  const s = settings?.scanner as ScannerSettings | undefined;
  return s?.provider ? { ...s, rule: { ...DEFAULT_RULE, ...s.rule } } : undefined;
}

export async function scanningOn(ctx: Ctx): Promise<ScannerSettings | undefined> {
  const s = scannerOf((await ctx.store())?.settings);
  return s?.enabled ? s : undefined;
}

const PROVIDER_LABEL = { ssc: "Fortify (SSC with ScanCentral SAST)", fod: "Fortify on Demand", sca: "Fortify on this server (sourceanalyzer)", test: "Test scanner (not Fortify)" } as const;

export function ruleText(r: Rule): string {
  const parts = SEVERITIES.filter((k) => r[k] !== null).map((k) => (r[k] === 0 ? `no ${cap(k)}` : `at most ${r[k]} ${cap(k)}`));
  return parts.length ? parts.join(", ") : "any result";
}
const cap = (s: string) => s[0]!.toUpperCase() + s.slice(1);

/** What publishers and reviewers are told about scanning. */
export async function scannerSummary(ctx: Ctx) {
  const s = await scanningOn(ctx);
  return s ? { on: true, provider: s.provider, label: PROVIDER_LABEL[s.provider], rule: s.rule, ruleText: ruleText(s.rule) } : { on: false };
}

const Limit = z.number().int().min(0).max(100000).nullable();
const Url = z.string().trim().max(500).regex(/^https?:\/\/[^\s/]+[^\s]*$/i, "Enter an address starting with https://");
const Template = z.string().trim().min(1).max(200).regex(/^[^"\\]*$/, "Quotes and backslashes can't be used");
const ScannerBody = z.object({
  enabled: z.boolean(),
  provider: z.enum(["ssc", "fod", "sca", "test"]),
  rule: z.object({ critical: Limit, high: Limit, medium: Limit, low: Limit }).default(DEFAULT_RULE),
  ssc: z.object({
    url: Url, token: z.string().max(4000).optional(), controllerUrl: z.union([Url, z.literal("")]).default(""),
    application: Template.default("{app}"), version: Template.default("kofra"),
    autoCreate: z.boolean().default(true), issueTemplate: z.string().trim().max(200).default(""),
  }).optional(),
  fod: z.object({
    apiUrl: Url, portalUrl: z.union([Url, z.literal("")]).default(""), clientId: z.string().trim().min(1).max(200), secret: z.string().max(4000).optional(),
    application: Template.default("{app}"), release: Template.default("kofra"), autoCreate: z.boolean().default(true),
    setup: z.object({
      ownerId: z.number().int().positive().optional(), assessmentTypeId: z.number().int().positive().optional(), entitlementId: z.number().int().positive().optional(),
      technologyStackId: z.number().int().positive().optional(), languageLevelId: z.number().int().positive().optional(),
    }).default({}),
  }).optional(),
  sca: z.object({
    memoryGb: z.number().int().min(1).max(1024).optional(), timeoutMinutes: z.number().int().min(5).max(2880).default(240), allowSkipped: z.boolean().default(false),
    reportTemplate: z.enum(REPORT_TEMPLATES).default("Developer Workbook"),
  }).optional(),
  mappings: z.array(z.object({ slug: z.string().regex(/^[a-z0-9][a-z0-9-]{0,80}$/), application: Template, version: Template }))
    .max(1000).default([]).refine((l) => new Set(l.map((m) => m.slug)).size === l.length, "An app is mapped twice"),
});

/* ---------------- what scanners return ---------------- */

/** A finding, with its identity across scans and the fingerprint of the code around it (see scan-marks.ts). */
export type Issue = Finding;
type Poll = { state: "running"; note?: string }
  | { state: "done"; counts: Counts; issues: Issue[]; reportUrl?: string; note?: string; unscanned?: Unscanned[]; filesRead?: number; artifacts?: Artifacts; notes?: string[] }
  | { state: "error"; error: string };

interface Job { scanId: string; snapshotKey: string; slug: string; appName: string; version: string; state: Record<string, unknown>; mapping?: Mapping }

interface Provider {
  /** Sends the snapshot. Returns the scanner's id for it and anything to keep for polling. */
  submit(job: Job): Promise<{ externalId: string; state?: Record<string, unknown>; result?: Poll; reportUrl?: string }>;
  poll(job: Job & { externalId: string }): Promise<Poll>;
  test(): Promise<string>;
}

const fill = (t: string, j: { slug: string; appName: string; version: string }) => t.replaceAll("{slug}", j.slug).replaceAll("{app}", j.appName).replaceAll("{version}", j.version);
const MAX_ISSUES = 500;
const order = (s: string) => ({ critical: 0, high: 1, medium: 2, low: 3 })[s.toLowerCase()] ?? 4;
const sortIssues = (list: Issue[]) => list.sort((a, b) => order(a.severity) - order(b.severity) || a.file.localeCompare(b.file) || (a.line ?? 0) - (b.line ?? 0));
const countOf = (list: Issue[]): Counts => {
  const c: Counts = { critical: 0, high: 0, medium: 0, low: 0 };
  for (const i of list) { const k = i.severity.toLowerCase() as Severity; if (k in c) c[k]++; }
  return c;
};

/** GitLab's archives put everything in one top folder (project-sha/); it isn't part of the file's path. */
const inProject = (name: string) => (/^[^/]+-[0-9a-f]{40}\//.test(name) ? name.slice(name.indexOf("/") + 1) : name);

/** Version control and dependency folders, left out of a clean copy of the source. */
const NOT_SOURCE = /(^|\/)(\.git|\.svn|\.hg|node_modules|bower_components)(\/|$)/;

/**
 * Unpacks a snapshot into a folder and returns the names of its files. A clean copy leaves out version control and
 * dependency folders: scanned with them present, Fortify can quietly read only part of a project.
 */
async function unpack(ctx: Ctx, key: string, dir: string, clean = false): Promise<string[]> {
  const buf = await readAll((await ctx.storage.open(key)).stream);
  const names: string[] = [];
  for (const e of listZip(buf).values()) {
    const name = safeEntryPath(e.name);
    if (!name || (clean && NOT_SOURCE.test(name))) continue;
    await mkdir(dirname(join(dir, name)), { recursive: true });
    await writeFile(join(dir, name), readZipEntry(buf, e, 512 * 1024 ** 2));
    names.push(name);
  }
  return names;
}

async function readAll(stream: Readable): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const c of stream) chunks.push(c as Buffer);
  return Buffer.concat(chunks);
}

/* ---------------- test scanner ---------------- */

const TEXT = /\.(c|h|cc|cpp|hpp|cs|java|kt|kts|go|rs|py|rb|php|js|mjs|cjs|jsx|ts|tsx|vue|swift|m|scala|sh|ps1|bat|sql|xml|json|ya?ml|ini|conf|cfg|properties|env|config|gradle|toml|tf|html?)$/i;
const CHECKS: Array<{ severity: string; category: string; re: RegExp; message: string; advice: string }> = [
  { severity: "Critical", category: "Key Management: Hardcoded Private Key", re: /-----BEGIN [A-Z ]*PRIVATE KEY-----/, message: "A private key is written in the source.",
    advice: "Remove the key from the code and its history, replace it with a new one, and load it at run time from a secure store or the environment." },
  { severity: "High", category: "Password Management: Hardcoded Password", re: /\b(password|passwd|pwd|secret|api_?key)\b\s*[:=]\s*["'][^"'\s]{4,}["']/i, message: "A password or key is written in the source.",
    advice: "Read the password from configuration, the environment or a secrets vault, and change the one that was in the code." },
  { severity: "High", category: "Dynamic Code Evaluation: Code Injection", re: /\beval\s*\(/, message: "eval runs text as code.",
    advice: "Don't run text as code. Parse the data (for example with JSON.parse) or call the function you need directly." },
  { severity: "High", category: "SQL Injection", re: /["'`]\s*(SELECT|INSERT\s+INTO|UPDATE|DELETE\s+FROM)\b.*["'`]\s*\+\s*[\w$(]/i, message: "A SQL statement is built by joining strings.",
    advice: "Use parameterised queries (placeholders such as ? or $1) and pass the values separately." },
  { severity: "Medium", category: "Weak Cryptographic Hash", re: /\b(md5|sha1)\s*\(|getInstance\(\s*"(MD5|SHA-?1)"|createHash\(\s*["'](md5|sha1)["']/i, message: "MD5 and SHA-1 aren't safe for security.",
    advice: "Use SHA-256 or stronger; for passwords use a password hash such as bcrypt, scrypt or Argon2." },
  { severity: "Medium", category: "Insecure Transport", re: /["']http:\/\/(?!localhost|127\.0\.0\.1|0\.0\.0\.0|schemas\.|www\.w3\.org)[^"'\s]+["']/i, message: "A plain http:// address; use https://.",
    advice: "Use https:// so the data is encrypted on the way." },
  { severity: "Low", category: "Poor Logging Practice: Use of a System Output Stream", re: /\bSystem\.out\.println\(|\bConsole\.WriteLine\(/, message: "Writes to the console instead of a logger.",
    advice: "Use the project's logger so messages have levels and can be turned off." },
];

const testProvider = (ctx: Ctx): Provider => ({
  async test() { return "The test scanner is built in. It isn't Fortify and isn't a real security scan."; },
  async submit(job) {
    const buf = await readAll((await ctx.storage.open(job.snapshotKey)).stream);
    const issues: Issue[] = [];
    for (const e of listZip(buf).values()) {
      const name = safeEntryPath(e.name);
      if (!name || !TEXT.test(name) || e.size > 2 * 1024 ** 2 || /(^|\/)(node_modules|vendor|\.git)\//.test(name)) continue;
      const file = inProject(name);
      const lines = readZipEntry(buf, e).toString("utf8").split(/\r?\n/);
      lines.forEach((text, i) => {
        for (const c of CHECKS) if (c.re.test(text)) issues.push({ severity: c.severity, category: c.category, file, line: i + 1, message: c.message, advice: c.advice });
      });
    }
    sortIssues(issues);
    return { externalId: `test-${job.scanId.slice(0, 8)}`, result: { state: "done", counts: countOf(issues), issues: issues.slice(0, MAX_ISSUES) } };
  },
  async poll() { return { state: "error", error: "The test scanner finishes straight away" }; },
});

/* ---------------- Fortify on Demand ---------------- */

/*
 * Fortify on Demand's API (v3). Kofra signs in with an API key (client credentials, scope api-tenant) and finds the
 * application and release for the app: the admin's mapping when there is one, otherwise the names from the templates.
 * When they don't exist and creating is on, Kofra creates them and saves the release's static scan settings from the
 * admin's choices (owner, assessment type, entitlement, technology stack). It uploads the zip in 1 MB pieces to
 * start-scan-advanced, follows the scan, then reads the issues and FoD's advice for each kind of issue.
 */
function fodProvider(ctx: Ctx, cfg: NonNullable<ScannerSettings["fod"]>): Provider {
  const doFetch = ctx.fetch ?? fetch;
  const api = outboundUrl(cfg.apiUrl, "Fortify on Demand");
  let token: { value: string; until: number } | undefined;
  const auth = async () => {
    if (token && token.until > Date.now() + 60_000) return token.value;
    const secret = cfg.secretSealed && ctx.secrets.decrypt(cfg.secretSealed);
    if (!secret) throw new Error("the Fortify on Demand API secret is missing");
    const res = await doFetch(`${api}/oauth/token`, {
      method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
      body: new URLSearchParams({ scope: "api-tenant", grant_type: "client_credentials", client_id: cfg.clientId, client_secret: secret }),
      signal: AbortSignal.timeout(30_000),
    });
    if (!res.ok) throw new Error(`Fortify on Demand refused the API key (${res.status})`);
    const t = (await res.json()) as { access_token?: string; expires_in?: number };
    if (!t.access_token) throw new Error("Fortify on Demand sent no token");
    token = { value: t.access_token, until: Date.now() + (t.expires_in ?? 3600) * 1000 };
    return token.value;
  };
  const call = async <T>(path: string, init: RequestInit = {}): Promise<T> => {
    const json = init.body && typeof init.body === "string";
    const res = await doFetch(`${api}${path}`, {
      ...init, signal: AbortSignal.timeout(120_000),
      headers: { authorization: `Bearer ${await auth()}`, accept: "application/json", ...(json ? { "content-type": "application/json" } : {}), ...(init.headers ?? {}) },
    });
    if (!res.ok) throw new Error(`Fortify on Demand answered ${res.status} for ${path.split("?")[0]}${await res.text().then((t) => (t ? `: ${t.slice(0, 200)}` : "")).catch(() => "")}`);
    const text = await res.text();
    return (text ? JSON.parse(text) : {}) as T;
  };
  const findRelease = async (app: string, rel: string) => {
    const r = await call<{ items: Array<{ releaseId: number; applicationId: number; applicationName: string; releaseName: string }> }>(
      `/api/v3/releases?filters=${encodeURIComponent(`applicationName:${app}+releaseName:${rel}`)}&limit=5`);
    return r.items.find((x) => x.applicationName === app && x.releaseName === rel);
  };
  const releaseId = async (job: Job) => {
    const app = job.mapping?.application ?? fill(cfg.application, job), rel = job.mapping?.version ?? fill(cfg.release, job);
    const found = await findRelease(app, rel);
    if (found) return found.releaseId;
    if (job.mapping || !cfg.autoCreate) throw new Error(`Fortify on Demand has no release "${rel}" in application "${app}". Create it there, with its static scan settings, then try again.`);
    const s = cfg.setup ?? {};
    if (!s.ownerId || !s.assessmentTypeId || !s.entitlementId || !s.technologyStackId) throw new Error("Kofra can't create the Fortify on Demand release: the owner, assessment type, entitlement and technology stack aren't set in the console.");
    const apps = await call<{ items: Array<{ applicationId: number; applicationName: string }> }>(`/api/v3/applications?filters=${encodeURIComponent(`applicationName:${app}`)}&limit=5`);
    const existing = apps.items.find((a) => a.applicationName === app);
    let id: number | undefined;
    if (existing) {
      id = (await call<{ releaseId?: number }>("/api/v3/releases", { method: "POST", body: JSON.stringify({ applicationId: existing.applicationId, releaseName: rel, releaseDescription: "Created by Kofra", copyState: false, sdlcStatusType: "Development" }) })).releaseId;
    } else {
      await call("/api/v3/applications", { method: "POST", body: JSON.stringify({
        applicationName: app, applicationDescription: `${job.appName}, published through Kofra`, applicationType: "Web_Thick_Client", releaseName: rel, releaseDescription: "Created by Kofra",
        emailList: "", ownerId: s.ownerId, attributes: [], businessCriticalityType: "High", sdlcStatusType: "Development",
      }) });
    }
    id ??= (await findRelease(app, rel))?.releaseId;
    if (!id) throw new Error(`Fortify on Demand didn't create the release "${rel}" in "${app}"`);
    await call(`/api/v3/releases/${id}/static-scans/scan-setup`, { method: "PUT", body: JSON.stringify({
      assessmentTypeId: s.assessmentTypeId, entitlementId: s.entitlementId, entitlementFrequencyType: "Subscription", technologyStackId: s.technologyStackId,
      ...(s.languageLevelId ? { languageLevelId: s.languageLevelId } : {}), performOpenSourceAnalysis: false, auditPreferenceType: "Automated", includeThirdPartyLibraries: false, useSourceControl: false,
    }) });
    return id;
  };
  return {
    async test() {
      await call("/api/v3/applications?limit=1");
      return "Signed in to Fortify on Demand.";
    },
    async submit(job) {
      const id = await releaseId(job);
      const buf = await readAll((await ctx.storage.open(job.snapshotKey)).stream);
      const CHUNK = 1024 * 1024;
      let scanId: number | undefined;
      for (let offset = 0, frag = 0; ; offset += CHUNK, frag++) {
        const piece = buf.subarray(offset, offset + CHUNK);
        const last = offset + CHUNK >= buf.length;
        const q = new URLSearchParams({
          releaseId: String(id), fragNo: String(last ? -1 : frag), offset: String(offset),
          entitlementPreferenceType: "SubscriptionFirstThenSingleScan", remdiationScanPreferenceType: "NonRemediationScanOnly",
          inProgressScanActionType: "Queue", scanMethodType: "Other", scanTool: "Kofra", scanToolVersion: "1",
          notes: `${job.appName} ${job.version} from Kofra`,
        });
        const r = await call<{ scanId?: number }>(`/api/v3/releases/${id}/static-scans/start-scan-advanced?${q}`, { method: "POST", headers: { "content-type": "application/octet-stream" }, body: new Uint8Array(piece) });
        if (last) { scanId = r.scanId; break; }
      }
      if (!scanId) throw new Error("Fortify on Demand didn't return a scan id");
      return { externalId: String(scanId), state: { releaseId: id }, reportUrl: cfg.portalUrl || undefined };
    },
    async poll(job) {
      const id = job.state.releaseId as number;
      const s = await call<{ analysisStatusType?: string }>(`/api/v3/releases/${id}/scans/${job.externalId}`);
      const status = s.analysisStatusType ?? "";
      if (/cancel/i.test(status)) return { state: "error", error: "The scan was cancelled in Fortify on Demand" };
      if (!/^completed$/i.test(status)) return { state: "running", note: status };
      const issues: Array<Issue & { vulnId?: string }> = [];
      for (let offset = 0; offset < 5000; offset += 200) {
        const v = await call<{ items: Array<{ vulnId?: string; id?: number; severityString?: string; category?: string; primaryLocationFull?: string; primaryLocation?: string; lineNumber?: number }> }>(
          `/api/v3/releases/${id}/vulnerabilities?filters=${encodeURIComponent("scantype:Static")}&limit=200&offset=${offset}`);
        for (const x of v.items) issues.push({ vulnId: x.vulnId ?? (x.id ? String(x.id) : undefined), severity: x.severityString ?? "Low", category: x.category ?? "Issue", file: x.primaryLocationFull ?? x.primaryLocation ?? "", line: x.lineNumber ?? null });
        if (v.items.length < 200) break;
      }
      sortIssues(issues);
      // FoD's advice is the same for every issue of a kind, so it's read once per kind.
      await adviseByCategory(issues, async (i) => {
        if (!i.vulnId) return undefined;
        const r = await call<{ recommendations?: string; tips?: string }>(`/api/v3/releases/${id}/vulnerabilities/${encodeURIComponent(i.vulnId)}/recommendations`);
        return r.recommendations ?? r.tips;
      });
      return { state: "done", counts: countOf(issues), issues: issues.slice(0, MAX_ISSUES).map(({ vulnId: _v, ...i }) => i), reportUrl: cfg.portalUrl || undefined };
    },
  };
}

/** Fills in advice for each kind of issue, from the first issue of that kind, for the 40 most serious kinds. */
async function adviseByCategory<T extends Issue>(issues: T[], read: (i: T) => Promise<string | undefined>) {
  const advice = new Map<string, string | undefined>();
  for (const i of issues) {
    if (advice.has(i.category)) continue;
    if (advice.size >= 40) break;
    advice.set(i.category, await read(i).then((t) => (t ? plain(t).slice(0, 2000) : undefined)).catch(() => undefined));
  }
  for (const i of issues) i.advice ??= advice.get(i.category);
}

/** Fortify's advice comes as HTML or with its own tags; reports show it as plain text. */
const ENTITIES: Record<string, string> = { "&lt;": "<", "&gt;": ">", "&quot;": "\"", "&#39;": "'", "&amp;": "&" };
const plain = (t: string) => {
  let text = t.replace(/<br\s*\/?>|<\/p>|<\/li>/gi, "\n");
  // Tags are removed until none are left, so nested ones like "<<b>b>" go too; entities are decoded in one pass.
  for (let before = ""; before !== text; ) {
    before = text;
    text = text.replace(/<[^<>]*>/g, "");
  }
  return text.replace(/&(lt|gt|quot|#39|amp);/g, (m) => ENTITIES[m]!).replace(/\n{3,}/g, "\n\n").trim();
};

/* ---------------- Fortify SSC with ScanCentral SAST ---------------- */

/*
 * Kofra unpacks the snapshot and runs the ScanCentral SAST client on it (`scancentral … start -bt none -upload`), so the
 * client must be installed on the Kofra server. Projects that need a build (Java with Maven or Gradle, .NET) need the
 * build tool there too; -bt none suits languages that don't. The job is followed through SSC's API (cloudjobs), and
 * once SSC has processed the upload, the issues are read from the application version, with SSC's advice for each
 * kind of issue.
 *
 * The application version is the admin's mapping when there is one, otherwise the names from the templates. When it
 * doesn't exist and creating is on, Kofra creates it with the chosen issue template (or SSC's default), fills SSC's
 * required attributes with their first choice, and commits it. The token is an SSC token (for example a CIToken) that
 * may create versions when creating is on.
 */
function sscProvider(ctx: Ctx, cfg: NonNullable<ScannerSettings["ssc"]>): Provider {
  const doFetch = ctx.fetch ?? fetch;
  const ssc = outboundUrl(cfg.url, "Fortify SSC");
  const token = () => {
    const t = cfg.tokenSealed && ctx.secrets.decrypt(cfg.tokenSealed);
    if (!t) throw new Error("the SSC token is missing");
    return t;
  };
  const call = async <T>(path: string, init: RequestInit = {}): Promise<T> => {
    const res = await doFetch(`${ssc}/api/v1${path}`, {
      ...init, signal: AbortSignal.timeout(60_000),
      headers: { authorization: `FortifyToken ${token()}`, accept: "application/json", ...(init.body ? { "content-type": "application/json" } : {}) },
    });
    if (res.status === 401) throw new Error("SSC refused the token");
    if (!res.ok) throw new Error(`SSC answered ${res.status} for ${path.split("?")[0]}${await res.text().then((t) => (t ? `: ${t.slice(0, 200)}` : "")).catch(() => "")}`);
    return (await res.json()) as T;
  };
  const find = async (app: string, ver: string) =>
    (await call<{ data: Array<{ id: number }> }>(`/projectVersions?q=${encodeURIComponent(`project.name:"${app}",name:"${ver}"`)}&fields=id&limit=2`)).data[0]?.id;
  const create = async (app: string, ver: string, job: Job) => {
    const templates = await call<{ data: Array<{ id: string; name: string; defaultTemplate?: boolean }> }>("/issueTemplates?limit=200&fields=id,name,defaultTemplate");
    const template = (cfg.issueTemplate ? templates.data.find((t) => t.name === cfg.issueTemplate) : undefined) ?? templates.data.find((t) => t.defaultTemplate) ?? templates.data[0];
    if (!template) throw new Error("SSC has no issue template to create the application version with");
    const project = (await call<{ data: Array<{ id: number }> }>(`/projects?q=${encodeURIComponent(`name:"${app}"`)}&fields=id&limit=2`)).data[0];
    const created = await call<{ data: { id: number } }>("/projectVersions", { method: "POST", body: JSON.stringify({
      name: ver, description: `${job.appName}, published through Kofra`, active: true, committed: false, issueTemplateId: template.id,
      project: project ? { id: project.id } : { name: app, description: `${job.appName}, published through Kofra`, issueTemplateId: template.id },
    }) });
    const id = created.data.id;
    // SSC won't commit a version until its required attributes have values: each gets its first choice, or "Kofra".
    const defs = await call<{ data: Array<{ id: number; type: string; required?: boolean; options?: Array<{ guid: string }> }> }>("/attributeDefinitions?limit=200&q=required:true");
    const values = defs.data.filter((d) => d.required !== false).map((d) => d.options?.length
      ? { attributeDefinitionId: d.id, values: [{ guid: d.options[0]!.guid }], value: null }
      : { attributeDefinitionId: d.id, values: [], value: d.type === "INTEGER" ? "0" : d.type === "BOOLEAN" ? "false" : d.type === "DATE" ? new Date().toISOString().slice(0, 10) : "Kofra" });
    if (values.length) await call(`/projectVersions/${id}/attributes`, { method: "PUT", body: JSON.stringify(values) });
    await call(`/projectVersions/${id}`, { method: "PUT", body: JSON.stringify({ committed: true }) });
    return id;
  };
  const versionId = async (job: Job) => {
    const app = job.mapping?.application ?? fill(cfg.application, job), ver = job.mapping?.version ?? fill(cfg.version, job);
    const id = await find(app, ver);
    if (id) return { id, app, ver };
    if (job.mapping || !cfg.autoCreate) throw new Error(`SSC has no application version "${app}" / "${ver}". Create it in SSC, then try again.`);
    return { id: await create(app, ver, job), app, ver };
  };
  const run = (args: string[], cwd: string) => new Promise<string>((resolve, reject) => {
    const p = spawn(ctx.config.scancentralClient, args, { cwd, stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    const timer = setTimeout(() => p.kill("SIGKILL"), 60 * 60_000);
    p.stdout.on("data", (d) => { if (out.length < 200_000) out += d; });
    p.stderr.on("data", (d) => { if (out.length < 200_000) out += d; });
    p.on("error", (e) => { clearTimeout(timer); reject(new Error((e as NodeJS.ErrnoException).code === "ENOENT" ? `The ScanCentral client (${ctx.config.scancentralClient}) isn't installed on the Kofra server. Set KOFRA_SCANCENTRAL_CLIENT to its full path.` : e.message)); });
    p.on("close", (code) => { clearTimeout(timer); code === 0 ? resolve(out) : reject(new Error(`ScanCentral client failed: ${out.trim().split("\n").slice(-3).join(" ").slice(0, 300)}`)); });
  });
  return {
    async test() {
      await call("/projects?limit=1&fields=id");
      return "Signed in to SSC.";
    },
    async submit(job) {
      const v = await versionId(job);
      const dir = await mkdtemp(join(tmpdir(), "kofra-ssc-"));
      try {
        const src = join(dir, "src");
        await unpack(ctx, job.snapshotKey, src);
        const where = cfg.controllerUrl ? ["-url", cfg.controllerUrl] : ["-sscurl", ssc, "-ssctoken", token()];
        const out = await run([...where, "start", "-bt", "none", "-upload", "-application", v.app, "-version", v.ver, "-uptoken", token()], src);
        const jobToken = /token:\s*([0-9a-f-]{36})/i.exec(out)?.[1];
        if (!jobToken) throw new Error("The ScanCentral client didn't say which job it started");
        return { externalId: jobToken, state: { versionId: v.id, since: new Date().toISOString() }, reportUrl: `${ssc}/html/ssc/version/${v.id}/audit` };
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    },
    async poll(job) {
      const id = job.state.versionId as number;
      const j = await call<{ data: { jobState?: string } }>(`/cloudjobs/${encodeURIComponent(job.externalId)}`);
      const st = j.data.jobState ?? "";
      if (/FAILED|CANCEL/i.test(st)) return { state: "error", error: `ScanCentral job ${st.toLowerCase().replaceAll("_", " ")}` };
      if (st !== "UPLOAD_COMPLETED") return { state: "running", note: st };
      // The results are in SSC; wait until SSC has processed them.
      const a = await call<{ data: Array<{ status?: string; uploadDate?: string }> }>(`/projectVersions/${id}/artifacts?start=0&limit=1&orderby=-uploadDate`);
      const latest = a.data[0];
      if (!latest || (latest.uploadDate && latest.uploadDate < String(job.state.since))) return { state: "running", note: "waiting for SSC" };
      if (latest.status && latest.status !== "PROCESS_COMPLETE") {
        if (/ERROR/.test(latest.status)) return { state: "error", error: `SSC couldn't process the results (${latest.status})` };
        return { state: "running", note: latest.status };
      }
      const issues: Array<Issue & { sscId?: number }> = [];
      for (let start = 0; start < 5000; start += 500) {
        const r = await call<{ data: Array<{ id?: number; friority?: string; issueName?: string; fullFileName?: string; primaryLocation?: string; lineNumber?: number }> }>(
          `/projectVersions/${id}/issues?start=${start}&limit=500&showhidden=false&showremoved=false&showsuppressed=false`);
        for (const x of r.data) issues.push({ sscId: x.id, severity: x.friority ?? "Low", category: x.issueName ?? "Issue", file: x.fullFileName ?? x.primaryLocation ?? "", line: x.lineNumber ?? null });
        if (r.data.length < 500) break;
      }
      sortIssues(issues);
      await adviseByCategory(issues, async (i) => {
        if (!i.sscId) return undefined;
        const d = await call<{ data: { recommendation?: string; brief?: string } }>(`/issueDetails/${i.sscId}`);
        return d.data.recommendation ?? d.data.brief;
      });
      return { state: "done", counts: countOf(issues), issues: issues.slice(0, MAX_ISSUES).map(({ sscId: _s, ...i }) => i), reportUrl: `${ssc}/html/ssc/version/${id}/audit` };
    },
  };
}

/* ---------------- Fortify's sourceanalyzer on this server ---------------- */

/*
 * Kofra unpacks the snapshot and runs sourceanalyzer on it, one scan at a time because each needs a lot of memory.
 * The scan runs inside submit(), so it has no id to follow; step() keeps the row claimed while it runs, and a scan
 * that a server restart cut short is started again.
 *
 * Nothing is built, so publishers' build scripts never run on the server. Fortify leaves out code it can only read
 * during a build, C and C++ above all, and still reports success. Such a scan would pass without looking at that
 * code, so it counts as "couldn't scan" unless an admin accepts it, and then the report names what was left out.
 */
const COMPILED = /\.(c|cc|cpp|cxx|m|mm|swift|cs|vb|java|kt|scala|go)$/i;

function scaProvider(ctx: Ctx, cfg: ScaSettings): Provider {
  return {
    async test() {
      const version = await analyzerVersion(ctx.config.sourceanalyzer);
      return `sourceanalyzer runs on this server${version ? `: ${version}` : "."}`;
    },
    async submit(job) {
      const dir = await realpath(await mkdtemp(join(tmpdir(), "kofra-sca-")));
      try {
        const src = join(dir, "src");
        await mkdir(src);
        const names = await unpack(ctx, job.snapshotKey, src, true);
        const template = cfg.reportTemplate ?? "Developer Workbook";
        const r = await analyze({
          command: ctx.config.sourceanalyzer, memoryGb: cfg.memoryGb, timeoutMinutes: cfg.timeoutMinutes, fprUtility: ctx.config.fprUtility,
          report: ctx.config.birtReportGenerator ? { command: ctx.config.birtReportGenerator, template } : undefined,
        }, src, join(dir, "work"), `kofra-${job.scanId}`);
        if (!r.files.length) throw new Error("Fortify found no code it can read in this source without a build");
        const read = new Set(r.files.map((f) => f.toLowerCase()));
        const skipped = names.filter((n) => COMPILED.test(n) && !/(^|\/)(node_modules|vendor|\.git)\//.test(n) && !read.has(n.toLowerCase())).map(inProject);
        const note = skipped.length ? `Fortify left out ${skipped.length} source ${skipped.length === 1 ? "file" : "files"} that it can only read during a build${skipped.length > 3 ? ", such as" : ":"} ${skipped.slice(0, 3).join(", ")}` : undefined;
        if (note && !cfg.allowSkipped) throw new Error(`${note}. An admin can accept scans like this in Code scanning, or use ScanCentral or Fortify on Demand instead.`);
        const issues: Issue[] = sortIssues(r.issues.map((i) => ({ ...i, file: inProject(i.file) })));
        const kept = issues.slice(0, MAX_ISSUES).map((i) => ({ ...i, message: i.message && plain(i.message).slice(0, 1000), advice: i.advice && plain(i.advice).slice(0, 2000) }));
        // Every code file Fortify didn't read, in any language, is named for the reviewer. Nothing in them was checked.
        const unscanned = notScanned(names, read, inProject);
        // Fortify's results file and PDF report are kept with the scan for reviewers to download.
        const max = Math.max(policyOf((await ctx.store())!).maxUploadBytes, 1024 ** 3);
        const keep = (b: Buffer) => ctx.storage.put(Readable.from([b]), max);
        const fpr = await keep(r.fpr);
        const artifacts: Artifacts = { fpr: { key: fpr.key, size: fpr.size } };
        if (r.pdf) { const pdf = await keep(r.pdf); artifacts.pdf = { key: pdf.key, size: pdf.size, template }; }
        const notes = [...r.notes, ...(ctx.config.birtReportGenerator ? [] : ["No PDF report: Fortify's BIRTReportGenerator isn't set up on the server (KOFRA_BIRT_REPORT_GENERATOR)"])];
        return { externalId: `local-${job.scanId.slice(0, 8)}`, result: { state: "done", counts: r.counts ?? countOf(issues), issues: kept, note, unscanned, filesRead: r.files.length, artifacts, notes } };
      } finally {
        await rm(dir, { recursive: true, force: true, maxRetries: 3 }).catch((err) => ctx.log?.warn({ err: String(err), dir }, "Couldn't remove a scan's temporary folder"));
      }
    },
    async poll() { return { state: "error", error: "This scan didn't finish. Try it again." }; },
  };
}

function providerFor(ctx: Ctx, s: ScannerSettings): Provider {
  if (s.provider === "test") return testProvider(ctx);
  if (s.provider === "fod") { if (!s.fod) throw new Error("Fortify on Demand isn't set up"); return fodProvider(ctx, s.fod); }
  if (s.provider === "sca") return scaProvider(ctx, s.sca ?? { timeoutMinutes: 240, allowSkipped: false });
  if (!s.ssc) throw new Error("Fortify SSC isn't set up");
  return sscProvider(ctx, s.ssc);
}

/* ---------------- the gate ---------------- */

export function passes(counts: Counts, rule: Rule): boolean {
  return SEVERITIES.every((k) => rule[k] === null || counts[k] <= rule[k]!);
}

/** Queues a scan of a release's newest snapshot. */
export async function queueScan(db: Db, storeId: string, releaseId: string, snapshotId: string, provider: ScannerSettings["provider"]) {
  await db.query("INSERT INTO source_scans (store_id, release_id, snapshot_id, provider) VALUES ($1, $2, $3, $4)", [storeId, releaseId, snapshotId, provider]);
}

const runners = new WeakMap<Ctx, { running: boolean; again: boolean }>();
const POLL_MS = 30_000;

/** Works through scans that are due: sends queued ones, asks the scanner about running ones. */
export function runScans(ctx: Ctx) {
  let r = runners.get(ctx);
  if (!r) runners.set(ctx, (r = { running: false, again: false }));
  if (r.running) { r.again = true; return; }
  r.running = true;
  r.again = false;
  const state = r;
  inBackground((async () => {
    try {
      const seen = new Set<string>();
      for (;;) {
        const job = await ctx.db.one<{ id: string }>("SELECT id FROM source_scans WHERE status IN ('queued', 'running') AND next_poll_at <= now() AND NOT (id = ANY($1)) ORDER BY next_poll_at LIMIT 1", [[...seen]]);
        if (!job) break;
        seen.add(job.id);
        await step(ctx, job.id);
      }
    } catch (err) {
      ctx.log?.warn({ err: String(err) }, "Code scans stopped");
    } finally {
      state.running = false;
      if (state.again) runScans(ctx);
    }
  })());
}

/** Polls running scans every half minute while the server runs. */
export function startScanTimer(app: FastifyInstance, ctx: Ctx) {
  const t = setInterval(() => runScans(ctx), POLL_MS);
  t.unref();
  app.addHook("onClose", async () => { clearInterval(t); stopAnalyzers(); });
}

interface ScanRow {
  id: string; store_id: string; release_id: string; provider: ScannerSettings["provider"]; status: string; external_id: string | null; state: Record<string, unknown>;
  storage_key: string; slug: string; app_id: string; app_name: string; version: string; created_by: string | null; flow: FlowSnapshot | null; release_state: string;
}

const loadScan = (db: Db, id: string) => db.one<ScanRow>(
  `SELECT x.id, x.store_id, x.release_id, x.provider, x.status, x.external_id, x.state, n.storage_key, a.slug, a.id AS app_id, l.title AS app_name, r.version,
          r.created_by, r.approval_flow AS flow, r.state AS release_state
     FROM source_scans x JOIN source_snapshots n ON n.id = x.snapshot_id JOIN releases r ON r.id = x.release_id
     JOIN apps a ON a.id = r.app_id JOIN listings l ON l.app_id = a.id AND l.locale = 'en' WHERE x.id = $1`, [id]);

async function step(ctx: Ctx, id: string) {
  const s = await loadScan(ctx.db, id);
  if (!s) return;
  const settings = scannerOf((await ctx.store())?.settings);
  const fail = async (error: string) => {
    await ctx.db.query("UPDATE source_scans SET status = 'error', error = $2, finished_at = now() WHERE id = $1", [id, error.slice(0, 1000)]);
    notifyError(ctx, s, error);
  };
  if (!settings || settings.provider !== s.provider) return fail("Code scanning was changed in the console before this scan finished. Try the scan again.");
  const job: Job = { scanId: s.id, snapshotKey: s.storage_key, slug: s.slug, appName: s.app_name, version: s.version, state: s.state ?? {}, mapping: settings.mappings?.find((m) => m.slug === s.slug) };
  let result: Poll;
  try {
    const p = providerFor(ctx, settings);
    if (s.provider === "sca") {
      // A scan that takes the server down with it, by using all its memory for example, isn't started forever.
      const starts = Number(job.state.starts ?? 0);
      if (starts >= 3) return fail("The server stopped during this scan three times, so it wasn't started again. The server may need more memory, or a lower memory limit in Code scanning.");
      // The scan runs here and now, for minutes or hours. The row is claimed for two minutes at a time, so that no other
      // server on the same database picks it up, and one that lost its server is due again soon.
      const claimed = await ctx.db.one("UPDATE source_scans SET status = 'running', started_at = now(), next_poll_at = now() + interval '2 minutes', state = state || $2::jsonb WHERE id = $1 AND status IN ('queued', 'running') AND next_poll_at <= now() RETURNING id", [id, JSON.stringify({ starts: starts + 1 })]);
      if (!claimed) return;
      const beat = setInterval(() => {
        ctx.db.query("UPDATE source_scans SET next_poll_at = now() + interval '2 minutes' WHERE id = $1 AND status = 'running'", [id]).catch((err) => ctx.log?.warn({ err: String(err) }, "Couldn't renew a code scan's claim"));
      }, POLL_MS);
      try {
        const sent = await p.submit(job);
        await ctx.db.query("UPDATE source_scans SET external_id = $2 WHERE id = $1", [id, sent.externalId]);
        result = sent.result!;
      } finally {
        clearInterval(beat);
      }
    } else if (s.status === "queued") {
      const sent = await p.submit(job);
      await ctx.db.query("UPDATE source_scans SET status = 'running', external_id = $2, state = $3, report_url = $4, started_at = now(), next_poll_at = now() + interval '30 seconds' WHERE id = $1",
        [id, sent.externalId, { ...job.state, ...(sent.state ?? {}) }, sent.reportUrl ?? null]);
      if (!sent.result) return;
      result = sent.result;
    } else {
      result = await p.poll({ ...job, externalId: s.external_id! });
    }
  } catch (err) {
    if (err instanceof ScanStopped) return;
    return fail(String((err as Error).message ?? err));
  }
  if (result.state === "running") {
    await ctx.db.query("UPDATE source_scans SET next_poll_at = now() + interval '30 seconds', error = NULL WHERE id = $1", [id]);
    return;
  }
  if (result.state === "error") return fail(result.error);
  // Each finding gets its identity and code fingerprint, so findings marked as false alarms before keep their mark.
  let archive: Buffer | undefined;
  try { archive = await readArchive((await ctx.storage.open(s.storage_key)).stream); } catch { archive = undefined; }
  const issues = fingerprint(result.issues, archive);
  const { findings, counted, falseAlarms } = applyFalseAlarms(issues, result.counts, await falseAlarmsFor(ctx.db, s.app_id));
  const ok = passes(counted, settings.rule);
  await ctx.db.tx(async (db) => {
    await db.query(
      `UPDATE source_scans SET status = $2, counts = $3, counted = $4, issues = $5, rule = $6, report_url = coalesce($7, report_url), state = state || $8::jsonb, error = NULL, finished_at = now(),
              unscanned = $9, files_read = $10, artifacts = $11 WHERE id = $1`,
      [id, ok ? "passed" : "failed", result.counts, counted, JSON.stringify(issues), settings.rule, result.reportUrl ?? null,
        JSON.stringify({ ...(result.note ? { note: result.note } : {}), ...(result.notes?.length ? { notes: result.notes } : {}) }),
        result.unscanned ? JSON.stringify(result.unscanned) : null, result.filesRead ?? null, result.artifacts ?? null]);
    if (s.release_state !== "scanning") return;
    await moveOn(db, s, ok, { provider: s.provider, counts: result.counts, ...(falseAlarms ? { counted, falseAlarms } : {}) }, null);
  });
  if (s.release_state !== "scanning") return;
  await afterMove(ctx, s, ok, counted, findings.filter((f) => !f.falseAlarm), settings.rule);
}

/** Sends a scanned release on: to review (or straight out when it needs none) when it passed, back to its publisher when not. */
async function moveOn(db: Db, s: ScanRow, ok: boolean, details: Record<string, unknown>, actorId: string | null) {
  const next = ok ? (s.flow ? "in_review" : "published") : "scan_failed";
  await db.query("UPDATE releases SET state = $2, published_at = CASE WHEN $2 = 'published' THEN now() ELSE published_at END WHERE id = $1", [s.release_id, next]);
  await db.query("INSERT INTO audit_events (store_id, actor_id, source, action, target, details, hash) VALUES ($1, $2, 'web', $3, $4, $5, md5($4 || now()::text))",
    [s.store_id, actorId, ok ? "release.scan_passed" : "release.scan_failed", `${s.slug}@${s.version}`, details]);
}

async function afterMove(ctx: Ctx, s: ScanRow, ok: boolean, counted: Counts, issues: Issue[], rule: Rule) {
  if (ok && s.flow) {
    const { notifyStage } = await import("./approvals.js");
    notifyStage(ctx, s.store_id, { id: s.release_id, version: s.version, app_name: s.app_name, slug: s.slug, flow: s.flow, stage: 0, created_by: s.created_by });
  }
  if (!ok) notifyFailed(ctx, s, counted, issues, rule);
}

/**
 * Judges a release's newest finished scan again after a false alarm was marked or a mark undone. A release that was
 * stopped by the scan moves on when it now passes. A release already in review or out stays where it is: the report
 * shows the finding counting again, and later scans count it.
 */
async function judgeAgain(ctx: Ctx, releaseId: string, actorId: string) {
  const last = await ctx.db.one<{ id: string; status: string; counts: Counts | null; issues: Issue[]; rule: Rule | null }>(
    "SELECT id, status, counts, issues, rule FROM source_scans WHERE release_id = $1 ORDER BY created_at DESC LIMIT 1", [releaseId]);
  if (!last?.counts || !["passed", "failed"].includes(last.status)) return;
  const s = (await loadScan(ctx.db, last.id))!;
  const rule = { ...DEFAULT_RULE, ...(last.rule ?? {}) };
  const { counted, falseAlarms } = applyFalseAlarms(last.issues, last.counts, await falseAlarmsFor(ctx.db, s.app_id));
  const ok = passes(counted, rule);
  const moves = s.release_state === "scan_failed" && ok;
  await ctx.db.tx(async (db) => {
    await db.query("UPDATE source_scans SET status = $2, counted = $3 WHERE id = $1", [last.id, ok ? "passed" : "failed", counted]);
    if (moves) await moveOn(db, s, true, { provider: s.provider, counts: last.counts, counted, falseAlarms }, actorId);
  });
  if (moves) await afterMove(ctx, s, true, counted, last.issues, rule);
}

function notifyFailed(ctx: Ctx, s: ScanRow, counts: Counts, issues: Issue[], rule: Rule) {
  inBackground((async () => {
    const mailer = await Mailer.of(ctx);
    if (!mailer || !s.created_by) return;
    const who = await ctx.db.one<{ email: string }>("SELECT email FROM users WHERE id = $1 AND status = 'active'", [s.created_by]);
    if (!who) return;
    const top = issues.slice(0, 10).map((i) => `${i.severity}: ${i.category}\n${i.file}${i.line ? `:${i.line}` : ""}`).join("\n\n");
    await mailer.trySend({
      to: who.email,
      subject: `${s.app_name} ${s.version} needs fixes before review`,
      ...mailer.compose({
        heading: `${s.app_name} ${s.version} didn't pass the security scan`,
        paragraphs: [
          `The scan found ${countText(counts)}. This store needs ${ruleText(rule)} before a release goes to review.`,
          ...(top ? [`${issues.length > 10 ? `The first 10 of ${issues.length} issues` : "The issues"}:\n\n${top}`] : []),
          "Fix them, then send the new code from the app's page. The version, files and answers you gave stay as they are.",
        ],
        button: { label: "Open the scan report", path: `/manage/${s.slug}?scan=${s.release_id}` },
      }),
    });
  })());
}

function notifyError(ctx: Ctx, s: ScanRow, error: string) {
  ctx.log?.warn({ scan: s.id, error }, "Code scan couldn't run");
}

export const countText = (c: Counts) => SEVERITIES.filter((k) => c[k]).map((k) => `${c[k]} ${cap(k)}`).join(", ") || "no issues";

/* ---------------- routes ---------------- */

export function scanRoutes(app: FastifyInstance, ctx: Ctx) {
  const view = (s: ScannerSettings | undefined) => s ? {
    enabled: s.enabled, provider: s.provider, rule: s.rule,
    ssc: s.ssc ? { url: s.ssc.url, controllerUrl: s.ssc.controllerUrl ?? "", client: ctx.config.scancentralClient, application: s.ssc.application, version: s.ssc.version, autoCreate: s.ssc.autoCreate !== false, issueTemplate: s.ssc.issueTemplate ?? "", hasToken: !!s.ssc.tokenSealed } : null,
    fod: s.fod ? { apiUrl: s.fod.apiUrl, portalUrl: s.fod.portalUrl ?? "", clientId: s.fod.clientId, application: s.fod.application, release: s.fod.release, autoCreate: s.fod.autoCreate !== false, setup: s.fod.setup ?? {}, hasSecret: !!s.fod.secretSealed } : null,
    sca: { command: ctx.config.sourceanalyzer, memoryGb: s.sca?.memoryGb ?? null, timeoutMinutes: s.sca?.timeoutMinutes ?? 240, allowSkipped: !!s.sca?.allowSkipped,
      reportTemplate: s.sca?.reportTemplate ?? "Developer Workbook", reportGenerator: ctx.config.birtReportGenerator ?? null, templates: REPORT_TEMPLATES },
    mappings: s.mappings ?? [],
  } : null;
  const seal = (next: string | undefined, prev: string | undefined) => (next === undefined ? prev : next ? ctx.secrets.encrypt(next) : undefined);

  const build = (body: z.infer<typeof ScannerBody>, prev: ScannerSettings | undefined): ScannerSettings => {
    const next: ScannerSettings = {
      enabled: body.enabled, provider: body.provider, rule: body.rule,
      ssc: body.ssc ? {
        url: outboundUrl(body.ssc.url, "Fortify SSC"), tokenSealed: seal(body.ssc.token, prev?.ssc?.tokenSealed), controllerUrl: body.ssc.controllerUrl || undefined,
        application: body.ssc.application, version: body.ssc.version, autoCreate: body.ssc.autoCreate, issueTemplate: body.ssc.issueTemplate || undefined,
      } : prev?.ssc,
      fod: body.fod ? {
        apiUrl: outboundUrl(body.fod.apiUrl, "Fortify on Demand"), portalUrl: body.fod.portalUrl || undefined, clientId: body.fod.clientId, secretSealed: seal(body.fod.secret, prev?.fod?.secretSealed),
        application: body.fod.application, release: body.fod.release, autoCreate: body.fod.autoCreate, setup: body.fod.setup,
      } : prev?.fod,
      sca: body.sca ?? prev?.sca,
      mappings: body.mappings,
    };
    if (next.provider === "ssc" && (!next.ssc?.url || !next.ssc.tokenSealed)) throw new HttpError(422, "SSC: add the address and a token");
    if (next.provider === "fod" && (!next.fod?.apiUrl || !next.fod.secretSealed)) throw new HttpError(422, "Fortify on Demand: add the API address, key and secret");
    return next;
  };

  app.get("/api/v1/admin/scanner", async (req) => {
    requireUser(req, "admin");
    const store = (await ctx.store())!;
    const waiting = await ctx.db.one<{ scanning: number; failed: number }>(
      "SELECT count(*) FILTER (WHERE state = 'scanning')::int AS scanning, count(*) FILTER (WHERE state = 'scan_failed')::int AS failed FROM releases WHERE store_id = $1", [store.id]);
    return { scanner: view(scannerOf(store.settings)), ...waiting };
  });

  app.put("/api/v1/admin/scanner", async (req) => {
    const u = requireUser(req, "admin");
    const store = (await ctx.store())!;
    const next = build(ScannerBody.parse(req.body), scannerOf(store.settings));
    await ctx.db.query("UPDATE stores SET settings = $2 WHERE id = $1", [store.id, { ...store.settings, scanner: next }]);
    ctx.invalidateStore();
    await ctx.db.query(
      "INSERT INTO audit_events (store_id, actor_id, source, action, target, details, hash) VALUES ($1, $2, 'web', 'settings.scanner', 'scanner', $3, md5('scanner' || now()::text))",
      [u.storeId, u.id, { enabled: next.enabled, provider: next.provider, rule: next.rule }],
    );
    return { scanner: view(next) };
  });

  /** Signs in to the scanner with the saved settings. The console saves the form first. */
  app.post("/api/v1/admin/scanner/test", async (req) => {
    requireUser(req, "admin");
    const saved = scannerOf((await ctx.store())!.settings);
    if (!saved) throw new HttpError(409, "Save the scanner settings first, then test them");
    try {
      return { ok: true, message: await providerFor(ctx, saved).test() };
    } catch (err) {
      throw new HttpError(502, String((err as Error).message ?? err).slice(0, 300));
    }
  });

  /** A release's scans and source, for its publisher, its managers, reviewers and approvers. */
  app.get<{ Params: { id: string } }>("/api/v1/releases/:id/scan", async (req) => {
    const u = requireUser(req);
    if (!/^[0-9a-f-]{36}$/.test(req.params.id) || !(await canSeeSource(ctx.db, u, req.params.id))) throw new HttpError(404, "Release not found");
    const r = await ctx.db.one<{ state: string; version: string; slug: string }>(
      "SELECT r.state, r.version, a.slug FROM releases r JOIN apps a ON a.id = r.app_id WHERE r.id = $1 AND r.store_id = $2", [req.params.id, u.storeId]);
    if (!r) throw new HttpError(404, "Release not found");
    return { state: r.state, version: r.version, slug: r.slug, source: (await latestSnapshot(ctx.db, req.params.id)) ?? null, ...(await scanDetail(ctx, req.params.id, u)), scanning: await scannerSummary(ctx) };
  });

  /** The newest scan's issues as a spreadsheet (CSV), to keep or pass on. */
  app.get<{ Params: { id: string } }>("/api/v1/releases/:id/scan/report.csv", async (req, reply) => {
    const u = requireUser(req);
    if (!/^[0-9a-f-]{36}$/.test(req.params.id) || !(await canSeeSource(ctx.db, u, req.params.id))) throw new HttpError(404, "Release not found");
    const r = await ctx.db.one<{ version: string; slug: string }>("SELECT r.version, a.slug FROM releases r JOIN apps a ON a.id = r.app_id WHERE r.id = $1 AND r.store_id = $2", [req.params.id, u.storeId]);
    const { scan } = await scanDetail(ctx, req.params.id);
    if (!r || !scan) throw new HttpError(404, "This release hasn't been scanned");
    // A leading = + - @ would be read as a formula by spreadsheet apps.
    const cell = (v: unknown) => { const t = String(v ?? "").replace(/^[=+\-@]/, "'$&"); return /[",\n]/.test(t) ? `"${t.replaceAll("\"", "\"\"")}"` : t; };
    const rows = [["Severity", "Category", "File", "Line", "Advice", "False alarm"], ...scan.issues.map((i) => [i.severity, i.category, i.file, i.line ?? "", i.advice ?? i.message ?? "",
      i.falseAlarm ? `${i.falseAlarm.reason} (${i.falseAlarm.markedBy ?? "someone"})` : i.falseAlarmChanged ? "Marked before; the code around it changed" : ""])];
    const name = `${r.slug}-${r.version}-scan.csv`.replace(/[^\w.@-]/g, "_");
    return reply.header("content-type", "text/csv; charset=utf-8").header("content-disposition", `attachment; filename="${name}"`).send("\ufeff" + rows.map((x) => x.map(cell).join(",")).join("\r\n"));
  });

  /** Fortify's PDF report and results file (FPR) for the newest scan, when the scan ran on this server. */
  for (const [ext, type] of [["pdf", "application/pdf"], ["fpr", "application/octet-stream"]] as const) {
    app.get<{ Params: { id: string } }>(`/api/v1/releases/:id/scan/report.${ext}`, async (req, reply) => {
      const u = requireUser(req);
      if (!/^[0-9a-f-]{36}$/.test(req.params.id) || !(await canSeeSource(ctx.db, u, req.params.id))) throw new HttpError(404, "Release not found");
      const r = await ctx.db.one<{ version: string; slug: string; artifacts: Artifacts | null }>(
        `SELECT r.version, a.slug, (SELECT x.artifacts FROM source_scans x WHERE x.release_id = r.id ORDER BY x.created_at DESC LIMIT 1) AS artifacts
           FROM releases r JOIN apps a ON a.id = r.app_id WHERE r.id = $1 AND r.store_id = $2`, [req.params.id, u.storeId]);
      const file = r?.artifacts?.[ext];
      if (!r || !file) throw new HttpError(404, ext === "pdf" ? "This scan has no PDF report" : "This scan has no Fortify results file");
      const { stream, size } = await ctx.storage.open(file.key);
      const name = `${r.slug}-${r.version}-fortify.${ext}`.replace(/[^\w.@-]/g, "_");
      return reply.header("content-type", type).header("content-length", size).header("content-disposition", `attachment; filename="${name}"`).send(stream);
    });
  }

  /** Sends fixed source for a release that failed its scan (or whose scan couldn't run). Nothing else is asked again. */
  app.post<{ Params: { id: string } }>("/api/v1/releases/:id/source", async (req, reply) => {
    const u = requireUser(req, "publisher");
    const r = await ownRelease(ctx, u, req.params.id);
    const scanner = await scanningOn(ctx);
    if (!scanner) throw new HttpError(409, "Code scanning is off, so there's nothing to send again");
    const latest = await ctx.db.one<{ status: string }>("SELECT status FROM source_scans WHERE release_id = $1 ORDER BY created_at DESC LIMIT 1", [r.id]);
    if (!(r.state === "scan_failed" || (r.state === "scanning" && latest?.status === "error"))) throw new HttpError(409, "New source can be sent when a scan has failed or couldn't run");
    const fields: Record<string, string> = {};
    let archive: (StoredFile & { fileName: string }) | undefined;
    const max = policyOf((await ctx.store())!).maxUploadBytes;
    if (req.isMultipart()) {
      for await (const part of req.parts()) {
        if (part.type === "field") { fields[part.fieldname] = String(part.value).slice(0, 2000); continue; }
        if (part.fieldname !== "sourceArchive" || archive) { part.file.resume(); continue; }
        try { archive = { ...(await ctx.storage.put(part.file, max)), fileName: part.filename }; } catch (err) {
          if (err instanceof FileTooLargeError) throw new HttpError(413, `Source code can be at most ${Math.round(max / 1024 ** 2)} MB`);
          throw err;
        }
      }
    } else Object.assign(fields, z.record(z.string(), z.string().max(2000)).parse(req.body ?? {}));
    const request = sourceRequestOf(fields, archive);
    if (!request) throw new HttpError(422, "Choose where the new source code comes from");
    const fetched = await fetchSource(ctx, u, request);
    await ctx.db.tx(async (db) => {
      const snap = await saveSnapshot(db, r.store_id, r.id, u.id, fetched);
      await db.query("INSERT INTO source_scans (store_id, release_id, snapshot_id, provider) VALUES ($1, $2, $3, $4)", [r.store_id, r.id, snap, scanner.provider]);
      await db.query("UPDATE releases SET state = 'scanning' WHERE id = $1", [r.id]);
      await db.query("INSERT INTO audit_events (store_id, actor_id, source, action, target, details, hash) VALUES ($1, $2, 'web', 'release.source', $3, $4, md5($3 || now()::text))",
        [r.store_id, u.id, `${r.slug}@${r.version}`, { kind: fetched.kind, revision: fetched.revision }]);
    });
    runScans(ctx);
    return reply.code(202).send({ ok: true, state: "scanning" });
  });

  /** Runs the scan again on the same source, when the scanner couldn't be reached. */
  app.post<{ Params: { id: string } }>("/api/v1/releases/:id/rescan", async (req, reply) => {
    const u = requireUser(req, "publisher");
    const r = await ownRelease(ctx, u, req.params.id, true);
    const scanner = await scanningOn(ctx);
    if (!scanner) throw new HttpError(409, "Code scanning is off");
    const last = await ctx.db.one<{ status: string; snapshot_id: string }>("SELECT status, snapshot_id FROM source_scans WHERE release_id = $1 ORDER BY created_at DESC LIMIT 1", [r.id]);
    if (r.state !== "scanning" || last?.status !== "error") throw new HttpError(409, "Only a scan that couldn't run can be tried again");
    await queueScan(ctx.db, r.store_id, r.id, last.snapshot_id, scanner.provider);
    runScans(ctx);
    return reply.code(202).send({ ok: true, state: "scanning" });
  });

  /* ---------- false alarms ---------- */

  /** The release, if the person may mark false alarms in its newest scan, and that scan's findings. */
  const markable = async (u: CurrentUser, id: string) => {
    if (!/^[0-9a-f-]{36}$/.test(id)) throw new HttpError(404, "Release not found");
    const r = await ctx.db.one<{ id: string; app_id: string; slug: string; version: string; owner_id: string | null; created_by: string | null }>(
      "SELECT r.id, r.app_id, a.slug, r.version, a.owner_id, r.created_by FROM releases r JOIN apps a ON a.id = r.app_id WHERE r.id = $1 AND r.store_id = $2", [id, u.storeId]);
    if (!r) throw new HttpError(404, "Release not found");
    if (!(u.role === "admin" || can(u, "releases.review"))) throw new HttpError(403, "Only reviewers and admins can mark false alarms");
    if (!canMarkFalseAlarms(u, r)) throw new HttpError(403, "Findings in your own app or release are marked by someone else");
    const last = await ctx.db.one<{ status: string; issues: Issue[] }>("SELECT status, issues FROM source_scans WHERE release_id = $1 ORDER BY created_at DESC LIMIT 1", [id]);
    if (!last || !["passed", "failed"].includes(last.status)) throw new HttpError(409, "Findings can be marked once the scan has finished");
    return { r, issues: last.issues };
  };
  const auditMark = (storeId: string, actorId: string, action: string, target: string, details: object) => ctx.db.query(
    "INSERT INTO audit_events (store_id, actor_id, source, action, target, details, hash) VALUES ($1, $2, 'web', $3, $4, $5, md5($4 || now()::text))",
    [storeId, actorId, action, target, details]);

  /** Marks a finding as a false alarm, with the reason. It stops counting towards the rule, in this scan and later ones. */
  app.post<{ Params: { id: string } }>("/api/v1/releases/:id/scan/false-alarms", async (req) => {
    const u = requireUser(req);
    const body = z.object({
      key: z.string().regex(/^[0-9a-f]{40}$/, "Unknown finding"),
      reason: z.string().trim().min(10, "Say why it isn't a real problem, in at least 10 characters").max(1000),
    }).parse(req.body ?? {});
    const { r, issues } = await markable(u, req.params.id);
    const f = issues.find((i) => i.key === body.key);
    if (!f) throw new HttpError(404, "That finding isn't in this release's newest scan");
    await ctx.db.query(
      `INSERT INTO scan_false_alarms (store_id, app_id, key, context, severity, category, file, line, reason, marked_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
       ON CONFLICT (app_id, key) DO UPDATE SET context = EXCLUDED.context, severity = EXCLUDED.severity, category = EXCLUDED.category,
         file = EXCLUDED.file, line = EXCLUDED.line, reason = EXCLUDED.reason, marked_by = EXCLUDED.marked_by, marked_at = now()`,
      [u.storeId, r.app_id, f.key, f.context ?? "", f.severity, f.category, f.file, f.line, body.reason, u.id]);
    await auditMark(u.storeId, u.id, "scan.false_alarm", `${r.slug}@${r.version}`, { severity: f.severity, category: f.category, file: f.file, line: f.line, reason: body.reason });
    await judgeAgain(ctx, r.id, u.id);
    return { ok: true, ...(await scanDetail(ctx, r.id, u)) };
  });

  /** Undoes a mark: the finding counts again. A release already in review stays there; later scans count it. */
  app.delete<{ Params: { id: string; key: string } }>("/api/v1/releases/:id/scan/false-alarms/:key", async (req) => {
    const u = requireUser(req);
    if (!/^[0-9a-f]{40}$/.test(req.params.key)) throw new HttpError(404, "Unknown finding");
    const { r } = await markable(u, req.params.id);
    const gone = await ctx.db.one<{ severity: string; category: string; file: string; line: number | null; reason: string }>(
      "DELETE FROM scan_false_alarms WHERE app_id = $1 AND key = $2 RETURNING severity, category, file, line, reason", [r.app_id, req.params.key]);
    if (!gone) throw new HttpError(404, "That finding isn't marked");
    await auditMark(u.storeId, u.id, "scan.false_alarm_undo", `${r.slug}@${r.version}`, { ...gone, reason: undefined, wasReason: gone.reason });
    await judgeAgain(ctx, r.id, u.id);
    return { ok: true, ...(await scanDetail(ctx, r.id, u)) };
  });

  /** Releases stopped by the scan, for reviewers and admins to look at and, where it's right, mark false alarms. */
  app.get("/api/v1/scans/blocked", async (req) => {
    const u = requireUser(req);
    if (!(u.role === "admin" || can(u, "releases.review"))) throw new HttpError(403, "Only reviewers and admins see this");
    const rows = await ctx.db.query<{ id: string; slug: string; name: string; version: string; owner_id: string | null; created_by: string | null; by: string | null }>(
      `SELECT r.id, a.slug, l.title AS name, r.version, a.owner_id, r.created_by, coalesce(c.name, c.email) AS by
         FROM releases r JOIN apps a ON a.id = r.app_id JOIN listings l ON l.app_id = a.id AND l.locale = 'en' LEFT JOIN users c ON c.id = r.created_by
        WHERE r.store_id = $1 AND r.state = 'scan_failed' ORDER BY r.created_at DESC LIMIT 200`, [u.storeId]);
    const scans = await scanSummaries(ctx, rows.map((x) => x.id));
    return { items: rows.map(({ owner_id, created_by, ...x }) => ({ ...x, scan: scans.get(x.id) ?? null, canMark: canMarkFalseAlarms(u, { owner_id, created_by }) })) };
  });
}

async function ownRelease(ctx: Ctx, u: CurrentUser, id: string, adminToo = false) {
  if (!/^[0-9a-f-]{36}$/.test(id)) throw new HttpError(404, "Release not found");
  const r = await ctx.db.one<{ id: string; store_id: string; state: string; version: string; slug: string; owner_id: string | null; created_by: string | null }>(
    "SELECT r.id, r.store_id, r.state, r.version, a.slug, a.owner_id, r.created_by FROM releases r JOIN apps a ON a.id = r.app_id WHERE r.id = $1 AND r.store_id = $2", [id, u.storeId]);
  if (!r) throw new HttpError(404, "Release not found");
  const mine = r.owner_id === u.id || r.created_by === u.id || u.role === "admin" || can(u, "apps.manage");
  if (!mine && !(adminToo && u.role === "admin")) throw new HttpError(403, "Only the app's publisher can send new source code");
  return r;
}

/** The newest scan of a release, with the attempts before it, for the report. */
export async function scanDetail(ctx: Ctx, releaseId: string, viewer?: CurrentUser) {
  const rows = await ctx.db.query<{ id: string; provider: string; status: string; counts: Counts | null; counted: Counts | null; issues: Issue[]; rule: Rule | null; error: string | null; report_url: string | null; note: string | null; created_at: string; finished_at: string | null; kind: string; repo: string; ref: string | null; revision: string | null;
    unscanned: Unscanned[] | null; files_read: number | null; artifacts: Artifacts | null; notes: string[] | null }>(
    `SELECT x.id, x.provider, x.status, x.counts, x.counted, x.issues, x.rule, x.error, x.report_url, x.state->>'note' AS note, x.created_at, x.finished_at, n.kind, n.repo, n.ref, n.revision,
            x.unscanned, x.files_read, x.artifacts, x.state->'notes' AS notes
       FROM source_scans x JOIN source_snapshots n ON n.id = x.snapshot_id WHERE x.release_id = $1 ORDER BY x.created_at DESC LIMIT 20`, [releaseId]);
  const app = await ctx.db.one<{ app_id: string; owner_id: string | null; created_by: string | null }>(
    "SELECT r.app_id, a.owner_id, r.created_by FROM releases r JOIN apps a ON a.id = r.app_id WHERE r.id = $1", [releaseId]);
  const out = (x: (typeof rows)[number]) => ({
    id: x.id, provider: x.provider, providerLabel: PROVIDER_LABEL[x.provider as keyof typeof PROVIDER_LABEL] ?? x.provider, status: x.status,
    counts: x.counts, counted: x.counted ?? x.counts, rule: x.rule, ruleText: x.rule ? ruleText(x.rule) : null, error: x.error, reportUrl: x.report_url, note: x.note, startedAt: x.created_at, finishedAt: x.finished_at,
    source: { kind: x.kind, repo: x.repo, ref: x.ref, revision: x.revision },
    // What Fortify read and didn't, and its own files, when the scan ran on this server.
    filesRead: x.files_read, unscanned: x.unscanned, notes: x.notes ?? [],
    downloads: { pdf: x.artifacts?.pdf ? { size: x.artifacts.pdf.size, template: x.artifacts.pdf.template } : null, fpr: x.artifacts?.fpr ? { size: x.artifacts.fpr.size } : null },
  });
  const latest = rows[0];
  let scan: (ReturnType<typeof out> & { issues: Marked[]; falseAlarms: number; canMarkFalseAlarms: boolean }) | null = null;
  if (latest) {
    // Marks are read now, so a mark made after the scan shows straight away.
    const marked = latest.counts && app ? applyFalseAlarms(latest.issues, latest.counts, await falseAlarmsFor(ctx.db, app.app_id)) : undefined;
    scan = {
      ...out(latest), issues: marked?.findings ?? latest.issues, falseAlarms: marked?.falseAlarms ?? 0,
      ...(marked ? { counted: marked.counted } : {}),
      canMarkFalseAlarms: !!app && !!latest.counts && ["passed", "failed"].includes(latest.status) && canMarkFalseAlarms(viewer, app),
    };
  }
  return { scan, history: rows.slice(1).map(out) };
}

/** The short version for the review queue: who scanned, the counts, the source. */
export async function scanSummaries(ctx: Ctx, releaseIds: string[]): Promise<Map<string, { provider: string; providerLabel: string; status: string; counts: Counts | null; counted: Counts | null; ruleText: string | null; reportUrl: string | null; note: string | null; unscanned: number | null; finishedAt: string | null; attempts: number; source: SnapshotView | null }>> {
  const out = new Map();
  if (!releaseIds.length) return out;
  const rows = await ctx.db.query<{ release_id: string; provider: string; status: string; counts: Counts | null; counted: Counts | null; rule: Rule | null; report_url: string | null; note: string | null; unscanned: number | null; finished_at: string | null; attempts: number }>(
    `SELECT DISTINCT ON (release_id) release_id, provider, status, counts, counted, rule, report_url, state->>'note' AS note, jsonb_array_length(unscanned) AS unscanned, finished_at,
            (SELECT count(*)::int FROM source_scans y WHERE y.release_id = x.release_id) AS attempts
       FROM source_scans x WHERE release_id = ANY($1) ORDER BY release_id, created_at DESC`, [releaseIds]);
  const snaps = await ctx.db.query<SnapshotView & { release_id: string }>(
    `SELECT DISTINCT ON (release_id) release_id, id, kind, repo, ref, revision, size, sha256, created_at AS "createdAt"
       FROM source_snapshots WHERE release_id = ANY($1) ORDER BY release_id, created_at DESC`, [releaseIds]);
  for (const id of releaseIds) {
    const x = rows.find((r) => r.release_id === id);
    const s = snaps.find((r) => r.release_id === id);
    if (!x && !s) continue;
    const { release_id: _r, ...source } = s ?? ({} as SnapshotView & { release_id: string });
    out.set(id, {
      provider: x?.provider ?? null, providerLabel: x ? PROVIDER_LABEL[x.provider as keyof typeof PROVIDER_LABEL] : null, status: x?.status ?? null, counts: x?.counts ?? null, counted: x?.counted ?? x?.counts ?? null,
      ruleText: x?.rule ? ruleText(x.rule) : null, reportUrl: x?.report_url ?? null, note: x?.note ?? null, unscanned: x?.unscanned ?? null, finishedAt: x?.finished_at ?? null, attempts: x?.attempts ?? 0, source: s ? source : null,
    });
  }
  return out;
}
