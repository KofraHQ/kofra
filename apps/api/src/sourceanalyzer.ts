import { type ChildProcess, spawn } from "node:child_process";
import { mkdir, readFile, realpath } from "node:fs/promises";
import { join } from "node:path";
import { listZip, readZipEntry } from "./zip.js";

/*
 * Fortify's own analyzer, sourceanalyzer, run on the Kofra server.
 *
 * A scan is two commands on an unpacked folder: one translates the source into Fortify's intermediate files, the other
 * analyses those and writes a results file (.fpr). The results file is a zip; audit.fvdl in it is XML with the issues,
 * the rules that found them, Fortify's advice, and the list of files that were translated.
 *
 * After the scan, Fortify's FPRUtility counts the issues by priority, the way Fortify's own reports count them, and
 * BIRTReportGenerator makes a PDF report when it's set up. Both are optional: without FPRUtility the counts come from
 * Kofra's reading of the results file, and without BIRTReportGenerator there's no PDF.
 */

/** The scan was stopped because the server is shutting down. It starts again when the server is back. */
export class ScanStopped extends Error {}

export const REPORT_TEMPLATES = ["Developer Workbook", "OWASP Top 10", "CWE Top 25", "PCI DSS Compliance"] as const;
export type ReportTemplate = (typeof REPORT_TEMPLATES)[number];

export interface AnalyzerOptions {
  command: string; memoryGb?: number; timeoutMinutes: number;
  /** FPRUtility, to count issues as Fortify's reports do. */
  fprUtility?: string;
  /** BIRTReportGenerator and the report to make with it. */
  report?: { command: string; template: ReportTemplate };
}

type Counts = Record<"critical" | "high" | "medium" | "low", number>;

const running = new Set<() => void>();

/** Stops every analyzer this server started. Called when the server closes. */
export function stopAnalyzers() {
  for (const stop of running) stop();
}

/** sourceanalyzer is a launcher that starts Java, so the whole process tree is ended, not only the launcher. */
function kill(p: ChildProcess) {
  if (!p.pid) return;
  try {
    if (process.platform === "win32") spawn("taskkill", ["/pid", String(p.pid), "/T", "/F"], { stdio: "ignore", windowsHide: true }).on("error", () => p.kill());
    else process.kill(-p.pid, "SIGKILL");
  } catch { p.kill("SIGKILL"); }
}

/** Which tool a command is, and the server setting that names it, for messages. */
interface Tool { name: string; setting: string }
const ANALYZER: Tool = { name: "sourceanalyzer", setting: "KOFRA_SOURCEANALYZER" };

function run(command: string, args: string[], cwd: string | undefined, timeoutMs: number, phase: string, tool: Tool = ANALYZER): Promise<string> {
  return new Promise((resolve, reject) => {
    const p = spawn(command, args, { cwd, stdio: ["ignore", "pipe", "pipe"], detached: process.platform !== "win32", windowsHide: true });
    let out = "";
    let late = false;
    let stopped = false;
    const stop = () => { stopped = true; kill(p); };
    running.add(stop);
    const timer = setTimeout(() => { late = true; kill(p); }, timeoutMs);
    // The end of the output says what went wrong, so that's the part to keep.
    const keep = (d: Buffer) => { out = (out + d).slice(-20_000); };
    p.stdout!.on("data", keep);
    p.stderr!.on("data", keep);
    const done = () => { clearTimeout(timer); running.delete(stop); };
    p.on("error", (e: NodeJS.ErrnoException) => {
      done();
      reject(Object.assign(new Error(e.code === "ENOENT" ? `${tool.name} (${command}) isn't installed on the Kofra server. Set ${tool.setting} to its full path.`
        : e.code === "EACCES" ? `Kofra isn't allowed to run ${tool.name} (${command}).` : e.message), { code: e.code }));
    });
    p.on("close", (code) => {
      done();
      if (stopped) return reject(new ScanStopped("The server is shutting down"));
      if (late) return reject(new Error(`${tool.name} took longer than the time limit, so it was stopped while ${phase}. An admin can raise the limit in Code scanning.`));
      // 4 means finished with warnings; it's only used when Fortify's ExitCodeLevel is set.
      if (code === 0 || code === 4) return resolve(out);
      const why = code === 7 || /no (valid )?license|license (has )?expired/i.test(out) ? "it found no valid Fortify license on the server"
        : out.trim().split("\n").slice(-3).join(" ").slice(0, 300) || `exit code ${code}`;
      reject(new Error(`${tool.name} failed while ${phase}: ${why}`));
    });
  });
}

/** The analyzer's version line, to check that it's installed and starts. */
export async function analyzerVersion(command: string): Promise<string> {
  const out = await run(command, ["-version"], undefined, 60_000, "starting");
  return out.trim().split(/\r?\n/).find((l) => /\d+\.\d+/.test(l))?.trim().slice(0, 200) ?? "";
}

export interface Analysis extends Fvdl {
  /** The results file, to keep for download. */
  fpr: Buffer;
  /** The PDF report, when BIRTReportGenerator is set up and made one. */
  pdf?: Buffer;
  /** Counts from FPRUtility, when it ran. */
  counts?: Counts;
  /** What the reviewer should know about how the scan went: no PDF, counts from Kofra's own reading… */
  notes: string[];
}

/** Scans a folder. `work` is an empty folder for Fortify's own files. */
export async function analyze(o: AnalyzerOptions, src: string, work: string, id: string): Promise<Analysis> {
  const build = join(work, "build"), fpr = join(work, "results.fpr");
  await mkdir(build, { recursive: true });
  const until = Date.now() + o.timeoutMinutes * 60_000;
  const left = () => Math.max(1, until - Date.now());
  // Hints (Fortify's guesses about frameworks from file names) are off, so the same code always scans the same way.
  const base = [...(o.memoryGb ? [`-Xmx${o.memoryGb}G`] : []), "-Dcom.fortify.sca.HintsEnabled=false", "-b", id, "-project-root", build, "-logfile", join(work, "sca.log")];
  await run(o.command, [...base, src], src, left(), "reading the code");
  await run(o.command, [...base, "-scan", "-format", "fpr", "-f", fpr, "-disable-source-bundling", "-fvdl-no-snippets"], src, left(), "scanning");
  const buf = await readFile(fpr).catch(() => { throw new Error("sourceanalyzer finished without writing its results"); });
  const result: Analysis = { ...readFpr(buf, await realpath(src)), fpr: buf, notes: [] };

  if (o.fprUtility) {
    try {
      const counts = await fortifyCounts(o.fprUtility, fpr, work, left());
      const total = Object.values(counts).reduce((a, b) => a + b, 0);
      // The counts are used only when they add up to the issues in the results file, so a misread answer can't pass a release.
      if (total === result.issues.length) result.counts = counts;
      else result.notes.push(`FPRUtility counted ${total} issues and the results file holds ${result.issues.length}, so the counts come from the results file`);
    } catch (err) {
      // Not installed is fine: the counts come from the results file. Installed but failing is worth saying.
      if ((err as NodeJS.ErrnoException).code !== "ENOENT") result.notes.push(`FPRUtility couldn't count the issues (${String((err as Error).message).slice(0, 200)}), so the counts come from Kofra's reading of the results file`);
    }
  }
  if (o.report) {
    const pdf = join(work, "report.pdf");
    try {
      await run(o.report.command, ["-template", o.report.template, "-source", fpr, "-format", "PDF", "-output", pdf], work, left(), "making the PDF report", { name: "BIRTReportGenerator", setting: "KOFRA_BIRT_REPORT_GENERATOR" });
      result.pdf = await readFile(pdf).catch(() => { throw new Error("it finished without writing the report"); });
    } catch (err) {
      result.notes.push(`The PDF report couldn't be made: ${String((err as Error).message).slice(0, 300)}`);
    }
  }
  return result;
}

/** Counts a results file's issues by Fortify Priority Order with FPRUtility, one search per priority. */
async function fortifyCounts(command: string, fpr: string, cwd: string, timeoutMs: number): Promise<Counts> {
  const until = Date.now() + timeoutMs;
  const counts: Counts = { critical: 0, high: 0, medium: 0, low: 0 };
  for (const p of Object.keys(counts) as Array<keyof Counts>) {
    const out = await run(command, ["-information", "-search", "-query", `[fortify priority order]:${p}`, "-project", fpr], cwd, Math.max(1, until - Date.now()), "counting the issues", { name: "FPRUtility", setting: "KOFRA_FPRUTILITY" });
    // The count is on FPRUtility's last line: on its own, or as "12 issues of 306 matched search query."
    const last = out.trim().split(/\r?\n/).filter((l) => l.trim()).at(-1) ?? "";
    const n = (/^\s*(\d+)\s*$/.exec(last) ?? /(\d+)\s+issues?\b/i.exec(last))?.[1];
    if (n === undefined) throw new Error("its answer had no count in it");
    counts[p] = Number(n);
  }
  return counts;
}

/* ---------------- the results file ---------------- */

export interface FvdlIssue { severity: "Critical" | "High" | "Medium" | "Low"; category: string; file: string; line: number | null; message?: string; advice?: string }
/** `files`: the source files Fortify translated, relative to the scanned folder. */
export interface Fvdl { issues: FvdlIssue[]; files: string[] }

export function readFpr(buf: Buffer, root = ""): Fvdl {
  const entry = listZip(buf).get("audit.fvdl");
  if (!entry) throw new Error("Fortify's results file has no audit.fvdl in it");
  return readFvdl(readZipEntry(buf, entry, 500 * 1024 ** 2).toString("utf8"), root);
}

/**
 * Fortify Priority Order, the severity SSC and Audit Workbench show. The rule gives impact, accuracy and probability,
 * the issue its confidence, all from 0 to 5. When a rule comes without them (a custom rule, say), the issue's own
 * severity and confidence stand in, so it still counts towards the pass rule.
 */
export function priority(rule: Partial<Record<string, number>>, severity: number, confidence: number): FvdlIssue["severity"] {
  const { Impact, Accuracy, Probability } = rule;
  const known = Impact !== undefined && Accuracy !== undefined && Probability !== undefined;
  const impact = known ? Impact : severity;
  const likelihood = known ? Math.round((Accuracy * confidence * Probability) / 2.5) / 10 : confidence;
  return impact >= 2.5 ? (likelihood >= 2.5 ? "Critical" : "High") : likelihood >= 2.5 ? "Medium" : "Low";
}

interface Place { path: string; line: number | null }
interface Raw { classId: string; type: string; subtype: string; severity: number; confidence: number; meta: Record<string, number>; defs: Map<string, string>; at?: Place; main?: Place; first?: Place; ref?: string }

export function readFvdl(xml: string, root = ""): Fvdl {
  const vulns: Raw[] = [];
  const rules = new Map<string, Record<string, number>>();
  const texts = new Map<string, { abstract: string; advice: string }>();
  const pool = new Map<string, Place>();
  const names: string[] = [];
  let base = "", v: Raw | undefined, rule: Record<string, number> | undefined, desc: { abstract: string; advice: string } | undefined;
  let secondary = false, group = "", node = "", isMain = false, closed = false;
  const place = (a: Record<string, string>): Place => ({ path: a.path ?? "", line: Number(a.line) > 0 ? Number(a.line) : null });

  walk(xml, (name, path, a) => {
    const parent = path[path.length - 2];
    switch (name) {
      case "Vulnerability": v = { classId: "", type: "", subtype: "", severity: 5, confidence: 5, meta: {}, defs: new Map() }; vulns.push(v); break;
      case "Description": if (parent === "FVDL") { desc = { abstract: "", advice: "" }; if (a.classID) texts.set(a.classID, desc); } break;
      case "Rule": if (parent === "RuleInfo") { rule = {}; if (a.id) rules.set(a.id, rule); } break;
      case "Group": group = a.name ?? ""; break;
      case "File": if (parent === "SourceFiles") secondary = a.type === "secondary"; break;
      case "Def": if (a.key) v?.defs.set(a.key, a.value ?? ""); break;
      // Where an issue is when its trace doesn't say: the place Fortify names as its location, or where the data ends up.
      case "LocationDef": if (v && (a.key === "PrimaryLocation" || (a.key === "SinkLocation" && !v.at))) v.at = place(a); break;
      case "Node": node = a.id ?? ""; isMain = a.isDefault === "true"; break;
      case "NodeRef": if (v && path.includes("Primary")) v.ref ??= a.id; break;
      case "SourceLocation":
        if (parent !== "Node") break;
        if (!v) { if (node) pool.set(node, place(a)); } else if (path.includes("Primary")) { v.first ??= place(a); if (isMain) v.main ??= place(a); }
    }
  }, (name, path, text) => {
    const parent = path[path.length - 2];
    if (name === "FVDL") closed = true;
    else if (name === "Vulnerability") v = undefined;
    else if (name === "SourceBasePath") base = text.trim();
    else if (name === "Name" && parent === "File") { if (!secondary) names.push(text.trim()); }
    else if (name === "Description" && parent === "FVDL") desc = undefined;
    else if (desc && parent === "Description" && name === "Abstract") desc.abstract = text;
    else if (desc && parent === "Description" && (name === "Recommendations" || (name === "Tips" && !desc.advice))) desc.advice = text;
    else if (name === "Rule" && parent === "RuleInfo") rule = undefined;
    else if (name === "Group" && /^(Impact|Accuracy|Probability)$/.test(group)) {
      const n = number(text), into = v ? v.meta : rule;
      if (into && n !== undefined) into[group] = n;
    } else if (v && parent === "ClassInfo") {
      if (name === "ClassID") v.classId = text.trim();
      else if (name === "Type") v.type = text.trim();
      else if (name === "Subtype") v.subtype = text.trim();
    } else if (v && parent === "InstanceInfo") {
      if (name === "InstanceSeverity") v.severity = number(text) ?? 5;
      else if (name === "Confidence") v.confidence = number(text) ?? 5;
    }
  });
  if (!closed) throw new Error("Fortify's results file is incomplete");

  const slashes = (p: string) => p.replace(/\\/g, "/");
  const top = slashes(root).replace(/\/$/, "");
  const from = slashes(base).replace(/\/$/, "");
  const relative = (p: string) => {
    const s = slashes(p);
    const full = !from || s.startsWith("/") || /^[a-z]:\//i.test(s) ? s : `${from}/${s}`;
    return top && full.toLowerCase().startsWith(`${top.toLowerCase()}/`) ? full.slice(top.length + 1) : s;
  };
  const issues = vulns.map((x): FvdlIssue => {
    const where = x.main ?? x.at ?? x.first ?? (x.ref ? pool.get(x.ref) : undefined);
    const t = texts.get(x.classId);
    return {
      severity: priority({ ...rules.get(x.classId), ...x.meta }, x.severity, x.confidence),
      category: [x.type || "Issue", x.subtype].filter(Boolean).join(": "),
      file: where ? relative(where.path) : "", line: where?.line ?? null,
      message: t?.abstract.replace(/<Replace\s+key="([^"]*)"[^>]*>/g, (_m, k: string) => x.defs.get(k) ?? "") || undefined,
      advice: t?.advice || undefined,
    };
  });
  return { issues, files: names.map(relative) };
}

const number = (t: string) => { const n = Number(t); return t.trim() && Number.isFinite(n) ? n : undefined; };

const XML_ENTITIES: Record<string, string> = { lt: "<", gt: ">", quot: "\"", apos: "'", amp: "&" };
const decode = (t: string) => t.includes("&") ? t.replace(/&(?:#x([0-9a-f]{1,6})|#(\d{1,7})|(lt|gt|quot|apos|amp));/gi, (m, hex, dec, named) => {
  if (named) return XML_ENTITIES[named.toLowerCase()]!;
  const n = hex ? parseInt(hex, 16) : Number(dec);
  return n <= 0x10ffff ? String.fromCodePoint(n) : m;
}) : t;

/**
 * Reads XML from start to end. Code from the scanned project can turn up in a results file inside CDATA, so this
 * follows the XML's structure rather than searching the text: a project can't fake issues or ratings that way.
 */
function walk(xml: string, open: (name: string, path: string[], attrs: Record<string, string>) => void, close: (name: string, path: string[], text: string) => void) {
  const path: string[] = [];
  const tag = /<(\/?)([^\s/>]+)((?:[^"'>]|"[^"]*"|'[^']*')*)>/y;
  let text = "";
  const past = (end: string, i: number) => { const e = xml.indexOf(end, i); if (e < 0) throw new Error("Fortify's results file is incomplete"); return e; };
  for (let i = 0; ;) {
    const lt = xml.indexOf("<", i);
    if (lt < 0) break;
    if (lt > i) text += decode(xml.slice(i, lt));
    if (xml.startsWith("<!--", lt)) { i = past("-->", lt) + 3; continue; }
    if (xml.startsWith("<![CDATA[", lt)) { const e = past("]]>", lt); text += xml.slice(lt + 9, e); i = e + 3; continue; }
    if (xml[lt + 1] === "?" || xml[lt + 1] === "!") { i = past(">", lt) + 1; continue; }
    tag.lastIndex = lt;
    const m = tag.exec(xml);
    if (!m) throw new Error("Fortify's results file is damaged");
    i = tag.lastIndex;
    const name = m[2]!;
    if (m[1]) {
      if (path[path.length - 1] !== name) throw new Error("Fortify's results file is damaged");
      close(name, path, text);
      path.pop();
      text = "";
      continue;
    }
    const attrs: Record<string, string> = {};
    for (const a of m[3]!.matchAll(/([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) attrs[a[1]!] = decode(a[2] ?? a[3] ?? "");
    path.push(name);
    text = "";
    open(name, path, attrs);
    if (/\/\s*$/.test(m[3]!)) { close(name, path, ""); path.pop(); }
  }
  if (path.length) throw new Error("Fortify's results file is incomplete");
}

/* ---------------- what Fortify didn't read ---------------- */

export interface Unscanned { file: string; language: string; note?: string }

/** Code files by extension, with what Fortify needs to read them when the source alone isn't enough. */
const CODE: Array<[RegExp, string, string?]> = [
  [/\.(ts|tsx|mts|cts)$/i, "TypeScript"], [/\.(js|jsx|mjs|cjs)$/i, "JavaScript"], [/\.vue$/i, "Vue"], [/\.svelte$/i, "Svelte"],
  [/\.py$/i, "Python"], [/\.java$/i, "Java", "Needs the project's build"], [/\.(kt|kts)$/i, "Kotlin", "Needs the project's build"],
  [/\.go$/i, "Go", "Needs the project's build"], [/\.rb$/i, "Ruby"], [/\.php$/i, "PHP"],
  [/\.(scala|sc)$/i, "Scala", "Needs the project's build"], [/\.swift$/i, "Swift", "Needs the project's build"],
  [/\.(m|mm)$/i, "Objective-C", "Needs the project's build"], [/\.(sql|pls|pck|pkb|pks)$/i, "SQL"],
  [/\.(html?|jsp|aspx?|cshtml|razor)$/i, "Web pages"],
  [/\.rs$/i, "Rust", "Fortify doesn't read Rust"],
  [/\.(sh|bash|zsh|ksh)$/i, "Shell", "Fortify doesn't read shell scripts"],
  [/\.(ps1|psm1|psd1)$/i, "PowerShell", "Fortify doesn't read PowerShell"],
  [/\.(bat|cmd)$/i, "Batch", "Fortify doesn't read batch files"],
  [/\.(c|h|cc|cpp|cxx|hpp|hh|hxx|ino)$/i, "C/C++", "Needs the project's build"],
  [/\.(cs|vb)$/i, "C#/VB.NET", "Needs .NET and the project's build"],
  [/\.dart$/i, "Dart"], [/\.lua$/i, "Lua"], [/\.(pl|pm)$/i, "Perl"], [/\.r$/i, "R"], [/\.(groovy|gradle)$/i, "Groovy"],
];

/** The language of a code file, and what Fortify needs to read it when the source isn't enough. */
export function languageOf(file: string): [string, string?] | undefined {
  const hit = CODE.find(([re]) => re.test(file));
  return hit ? [hit[1], hit[2]] : undefined;
}

/**
 * Code files in the source that Fortify didn't read, sorted by language. `read` holds the files Fortify read, in
 * lower case; `show` turns a file's place in the archive into its place in the project.
 */
export function notScanned(files: string[], read: Set<string>, show: (f: string) => string = (f) => f): Unscanned[] {
  const out: Unscanned[] = [];
  for (const f of files) {
    const lang = languageOf(f);
    if (!lang || read.has(f.toLowerCase())) continue;
    out.push({ file: show(f), language: lang[0], ...(lang[1] ? { note: lang[1] } : {}) });
  }
  return out.sort((a, b) => a.language.localeCompare(b.language) || a.file.localeCompare(b.file));
}
