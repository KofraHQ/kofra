import { createHash } from "node:crypto";
import type { Readable } from "node:stream";
import type { Db } from "./db.js";
import { type CurrentUser, can } from "./http.js";
import { type ZipEntry, listZip, readZipEntry, safeEntryPath } from "./zip.js";

/*
 * False alarms in code scans.
 *
 * A scanner reports what looks like a problem; some of it isn't one. A reviewer or admin can mark a finding as a false
 * alarm with a reason. The mark belongs to the app, so later scans keep it, and a marked finding stays in the report
 * but doesn't count towards the store's pass rule. Nobody can mark findings in an app they own or a release they sent.
 *
 * A finding is known by its kind, its file and the text of its line, so its mark survives lines moving. The lines
 * around it are kept as a fingerprint: when that code changes, the mark stops applying and the finding counts again
 * until someone looks at it. Blank lines and spacing don't count as a change.
 */

export interface Finding {
  severity: string; category: string; file: string; line: number | null; message?: string; advice?: string;
  /** The finding's identity across scans. */
  key?: string;
  /** A fingerprint of the code around it. */
  context?: string;
}

export interface FalseAlarm { id: string; key: string; context: string; reason: string; markedAt: string; markedBy: string | null }

export interface Marked extends Finding {
  /** Marked as a false alarm, and the code around it is as it was: it doesn't count. */
  falseAlarm?: FalseAlarm;
  /** Was marked, but the code around it changed since: it counts again until someone looks at it. */
  falseAlarmChanged?: FalseAlarm;
}

type Counts = Record<"critical" | "high" | "medium" | "low", number>;

const hash = (s: string) => createHash("sha256").update(s).digest("hex").slice(0, 40);
const norm = (s: string) => s.trim().replace(/\s+/g, " ");
/** Lines kept on each side of a finding for its fingerprint. */
const AROUND = 3;

/** The finding's line with the nearest lines of code on each side, ignoring blank lines and spacing. */
function around(lines: string[], at: number): string[] {
  const before: string[] = [];
  const after: string[] = [];
  for (let i = at - 1; i >= 0 && before.length < AROUND; i--) if (norm(lines[i]!)) before.unshift(norm(lines[i]!));
  for (let i = at + 1; i < lines.length && after.length < AROUND; i++) if (norm(lines[i]!)) after.push(norm(lines[i]!));
  return [...before, norm(lines[at]!), ...after];
}

/** Adds each finding's identity and the fingerprint of the code around it, read from the scanned source (a zip). */
export function fingerprint<T extends Finding>(findings: T[], zip: Buffer | undefined): Array<T & { key: string; context: string }> {
  const entries = new Map<string, ZipEntry>();
  if (zip) {
    try {
      for (const e of listZip(zip).values()) {
        const name = safeEntryPath(e.name);
        if (name && !name.endsWith("/") && e.size <= 5 * 1024 * 1024) entries.set(name, e);
      }
    } catch { /* an unreadable archive leaves the findings without fingerprints of their code */ }
  }
  const files = new Map<string, string[] | undefined>();
  const linesOf = (file: string): string[] | undefined => {
    if (files.has(file)) return files.get(file);
    const want = file.replaceAll("\\", "/").replace(/^\.?\//, "");
    // Scanners name files from the project's root; archives may hold the project in a top folder.
    let best: string | undefined;
    for (const name of entries.keys()) {
      if (name === want || name.endsWith(`/${want}`) || want.endsWith(`/${name}`)) if (!best || name.length < best.length) best = name;
    }
    let lines: string[] | undefined;
    try { lines = best ? readZipEntry(zip!, entries.get(best)!).toString("utf8").split(/\r?\n/) : undefined; } catch { lines = undefined; }
    files.set(file, lines);
    return lines;
  };
  for (const f of findings) {
    const lines = f.line ? linesOf(f.file) : undefined;
    const at = f.line ? f.line - 1 : -1;
    if (lines && at >= 0 && at < lines.length) {
      f.key = hash(`${f.category}\n${f.file}\n${norm(lines[at]!)}`);
      f.context = hash(around(lines, at).join("\n"));
    } else {
      // Without the code, the line number has to stand in: the mark comes back for review when the finding moves.
      f.key = hash(`${f.category}\n${f.file}\nline ${f.line ?? ""}`);
      f.context = "";
    }
  }
  return findings as Array<T & { key: string; context: string }>;
}

export async function readArchive(stream: Readable): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const c of stream) chunks.push(c as Buffer);
  return Buffer.concat(chunks);
}

/** The app's marks, by finding. */
export async function falseAlarmsFor(db: Db, appId: string): Promise<Map<string, FalseAlarm>> {
  const rows = await db.query<FalseAlarm>(
    `SELECT m.id, m.key, m.context, m.reason, m.marked_at AS "markedAt", coalesce(u.name, u.email) AS "markedBy"
       FROM scan_false_alarms m LEFT JOIN users u ON u.id = m.marked_by WHERE m.app_id = $1`, [appId]);
  return new Map(rows.map((r) => [r.key, r]));
}

/**
 * Puts the marks on a scan's findings and works out what counts towards the rule: the scan's counts less the findings
 * marked as false alarms. (A scan keeps at most a few hundred findings; the counts cover all of them.)
 */
export function applyFalseAlarms(findings: Finding[], counts: Counts, marks: Map<string, FalseAlarm>): { findings: Marked[]; counted: Counts; falseAlarms: number } {
  const counted = { ...counts };
  let falseAlarms = 0;
  const out = findings.map((f): Marked => {
    const m = f.key ? marks.get(f.key) : undefined;
    if (!m) return f;
    if (m.context !== (f.context ?? "")) return { ...f, falseAlarmChanged: m };
    const k = f.severity.toLowerCase() as keyof Counts;
    if (k in counted && counted[k] > 0) counted[k]--;
    falseAlarms++;
    return { ...f, falseAlarm: m };
  });
  return { findings: out, counted, falseAlarms };
}

/** Reviewers and admins mark false alarms, but not in an app they own or a release they sent. */
export function canMarkFalseAlarms(u: CurrentUser | undefined, release: { owner_id: string | null; created_by: string | null }): boolean {
  if (!u || u.via === "token") return false;
  if (!(u.role === "admin" || can(u, "releases.review"))) return false;
  return release.owner_id !== u.id && release.created_by !== u.id;
}
