import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { type FlowSnapshot, STORE_REVIEW, flowForRelease, notifyStage } from "./approvals.js";
import { recordAudit } from "./audit.js";
import { type Arch, type Os, detectArch, detectOs } from "./detect.js";
import { safeName } from "./catalogue.js";
import { type Ctx, type CurrentUser, HttpError, requireUser } from "./http.js";
import { queueStaticChecks, runNetworkChecks } from "./netcheck.js";
import { queueSbom } from "./sbom.js";
import { sourceSettingsOf } from "./source.js";
import { FileTooLargeError } from "./storage.js";
import { outboundUrl } from "./outbound.js";
import { type FolderEntry, MAX_FILES, S3Location, SmbLocation, type SourceReader, allowedFolder, localReader, s3Reader, smbReader, smbSupport, windowsShareReader } from "./import-sources.js";
import { policyOf, publicStore } from "./store.js";

/*
 * Importing installers from a folder on the server.
 *
 * An admin points Kofra at a folder (a NAS share mounted on the server, a drive of old installers) inside one of the
 * folders the server allows, KOFRA_IMPORT_DIRS. Kofra reads the folder and file names, never the files, to work out:
 *
 *   - the platform, from a folder named windows, mac, linux, android… or else from the file's extension;
 *   - the category, from the folder below the platform folder (installers/windows/Engineering/…);
 *   - the app and version, from the file name (Fleet-Flasher-2.4.1-x64.msi) or from folders named after them
 *     (installers/windows/Fleet Flasher/2.4.1/setup.exe).
 *
 * Files of one app and version become one release. The admin sees all of this first, with the reason for anything
 * left out, and picks what to bring in. Importing copies the files into Kofra's storage, so the folder can change or
 * go away afterwards. Imported releases are ordinary releases: they get the same checks and SBOMs as uploads, and go
 * to the review queue unless the admin turns that off. A folder can be watched: new installers that appear in it
 * are imported every few minutes, the same way.
 */

/** Files Kofra will import. Anything else in the folder (readme files, pictures) is listed as skipped. */
const INSTALLER = /\.(msi|msix|msixbundle|appx|appxbundle|exe|deb|rpm|appimage|snap|flatpak|dmg|pkg|apk|aab|ipa|bin|hex|img|elf|uf2|fw|dfu|vsix|whl|crx|zip|tar\.gz|tgz)$/i;

/** Folder names that say which platform the files inside are for. */
const OS_FOLDERS: Record<string, Os> = {
  windows: "windows", win: "windows", win32: "windows", win64: "windows", pc: "windows",
  mac: "macos", macos: "macos", osx: "macos", macosx: "macos", darwin: "macos", apple: "macos",
  linux: "linux", ubuntu: "linux", debian: "linux", redhat: "linux", rhel: "linux", fedora: "linux",
  android: "android", ios: "ios", iphone: "ios", ipad: "ios",
  firmware: "firmware", fw: "firmware", embedded: "firmware",
};

/** Words in installer names that describe the file, not the app: dropped from the app's name. */
const NOISE = new Set([
  "setup", "installer", "install", "release", "final", "full", "signed", "portable", "x64", "x86", "x8664", "amd64", "arm64",
  "aarch64", "armhf", "armv7", "i386", "i686", "win", "win32", "win64", "windows", "mac", "macos", "osx", "darwin", "linux",
  "universal", "32bit", "64bit", "py2", "py3", "none", "any", "noarch", "all",
]);

const VERSION_IN_NAME = /(?:^|[^0-9a-z])v?(\d+(?:\.\d+){1,3}(?:[-.]?(?:alpha|beta|rc|preview|pre)\.?\d*)?)(?=$|[^0-9a-z])/i;
const VERSION_FOLDER = /^v?(\d+(?:\.\d+){0,3}(?:[-.]?(?:alpha|beta|rc|preview|pre)\.?\d*)?)$/i;
const VALID_VERSION = /^[0-9A-Za-z][0-9A-Za-z.+_-]{0,63}$/;
const SLUG = /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/;

/** Files changed this recently may still be copying into the folder; they wait for the next look. */
const SETTLE_MS = 60_000;
const WATCH_MS = 10 * 60_000;

export type { FolderEntry };
export interface PlannedFile extends FolderEntry { name: string; os: Os; arch: Arch }
export interface PlannedRelease { version: string; files: PlannedFile[] }
export interface PlannedApp { slug: string; name: string; type: string; category: string | null; releases: PlannedRelease[] }
export interface SkippedFile { path: string; reason: string }

// "VSCodeSetup" → "VSCode": a setup or installer word stuck to the end of the name is dropped too.
const words = (s: string) => s.split(/[\s._+-]+/).map((w) => (w.length > 7 ? w.replace(/(setup|installer)$/i, "") : w)).filter(Boolean);
const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");
const stemOf = (name: string) => name.replace(/\.(tar\.gz|[a-z0-9]+)$/i, "");

export function slugOf(name: string): string {
  return name.toLowerCase().normalize("NFKD").replace(/[^\w\s-]/g, "").replace(/[\s_-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60).replace(/-+$/, "");
}

/** The app's name from the part of a file name before its version: "fleet_flasher-setup" → "Fleet Flasher". */
export function nameFromFile(stem: string): string {
  const kept = words(stem).filter((w) => !NOISE.has(norm(w)) && !/^(cp|py)\d+$/i.test(w) && !/^\d+$/.test(w));
  return kept.map((w) => (w === w.toLowerCase() ? w[0]!.toUpperCase() + w.slice(1) : w)).join(" ").trim();
}

/** App type from what the files are: an extension format first, then the platform. */
function typeOf(file: { name: string; os: Os }): string {
  if (/\.vsix$/i.test(file.name)) return "vscode-extension";
  if (/\.whl$/i.test(file.name)) return "python";
  if (/\.crx$/i.test(file.name)) return "browser-extension";
  return ["windows", "macos", "linux", "android", "ios", "firmware"].includes(file.os) ? file.os : "generic";
}

/**
 * Works out apps, versions, platforms and categories from the folder and file names alone. `entries` are paths
 * relative to the folder being imported, with "/" between folders.
 */
export function planFolder(entries: FolderEntry[], now = Date.now(), settle = true): { apps: PlannedApp[]; skipped: SkippedFile[] } {
  const apps = new Map<string, PlannedApp>();
  const skipped: SkippedFile[] = [];
  for (const e of [...entries].sort((a, b) => a.path.localeCompare(b.path))) {
    const parts = e.path.split("/");
    const name = parts.pop()!;
    if (!INSTALLER.test(name)) { skipped.push({ path: e.path, reason: "Not an installer or package" }); continue; }
    if (settle && now - e.mtimeMs < SETTLE_MS) { skipped.push({ path: e.path, reason: "Changed in the last minute, so it may still be copying. It's picked up next time." }); continue; }

    // Platform folder: the first folder named after one. The folders below it are category, app, then version.
    const osAt = parts.findIndex((p) => OS_FOLDERS[norm(p)]);
    const folderOs = osAt >= 0 ? OS_FOLDERS[norm(parts[osAt]!)] : undefined;
    const rest = parts.slice(osAt + 1);
    // A version in the file name wins over a folder named like one ("v2/tool-2.0.1.msi" is 2.0.1).
    const folderVersion = rest.length && VERSION_FOLDER.test(rest.at(-1)!) ? VERSION_FOLDER.exec(rest.pop()!)![1] : undefined;
    const stem = stemOf(name);
    const m = VERSION_IN_NAME.exec(stem);
    const version = m?.[1] ?? folderVersion;
    const fromFile = nameFromFile(m ? stem.slice(0, m.index) : stem);

    // One folder left: the app's own folder when its name matches the file's, otherwise a category.
    // The folder holding the file is the app's own folder when it has the app's name, or when the file name says
    // nothing (setup.exe). The first folder below the platform is the category, unless it's that app folder.
    let category: string | null = null;
    let appName = fromFile;
    const last = rest.at(-1);
    const appFolder = last !== undefined && (!fromFile || norm(last) === norm(fromFile));
    if (appFolder) appName = last;
    const above = appFolder ? rest.slice(0, -1) : rest;
    if (above.length) category = above[0]!;
    appName = appName.trim().slice(0, 80);

    if (!version || !VALID_VERSION.test(version)) { skipped.push({ path: e.path, reason: "No version in the file name or folder. Rename it like name-1.2.3.msi, or put it in a folder named after the version." }); continue; }
    const slug = slugOf(appName);
    if (!appName || slug.length < 2 || !SLUG.test(slug)) { skipped.push({ path: e.path, reason: "Couldn't tell which app this is from its name" }); continue; }

    const fileOs = detectOs(name);
    const os: Os = fileOs !== "any" ? fileOs : folderOs ?? "any";
    const file: PlannedFile = { ...e, name, os, arch: detectArch(name) };
    let app = apps.get(slug);
    if (!app) apps.set(slug, (app = { slug, name: appName, type: typeOf(file), category: category?.slice(0, 40) ?? null, releases: [] }));
    else if (app.type !== typeOf(file)) app.type = "generic";
    if (!app.category && category) app.category = category.slice(0, 40);
    let rel = app.releases.find((r) => r.version === version);
    if (!rel) app.releases.push((rel = { version, files: [] }));
    if (rel.files.some((f) => f.name.toLowerCase() === name.toLowerCase())) { skipped.push({ path: e.path, reason: `Another ${name} is already part of ${app.name} ${version}` }); continue; }
    rel.files.push(file);
  }
  // Versions oldest first, compared as numbers (1.10 after 1.9).
  for (const app of apps.values()) app.releases.sort((x, y) => x.version.localeCompare(y.version, "en", { numeric: true }));
  return { apps: [...apps.values()], skipped };
}

/* ---------------- sources ---------------- */

export type SourceKind = "local" | "s3" | "smb";

interface SourceRow {
  id: string; kind: SourceKind; path: string; location: Record<string, unknown>; secret_sealed: string | null; watch: boolean; review: boolean;
}

/** A reader for a saved source, with its secret unsealed. */
async function readerOf(ctx: Ctx, s: Pick<SourceRow, "kind" | "path" | "location" | "secret_sealed">): Promise<SourceReader> {
  const secret = s.secret_sealed ? ctx.secrets.decrypt(s.secret_sealed) : "";
  if (s.secret_sealed && secret === undefined) throw new HttpError(409, "Kofra can't read this connection's saved secret any more (the server's key changed). Enter it again.");
  if (s.kind === "s3") return s3Reader(S3Location.parse(s.location), secret ?? "", ctx.fetch);
  if (s.kind === "smb") return process.platform === "win32" ? windowsShareReader(SmbLocation.parse(s.location)) : smbReader(SmbLocation.parse(s.location), secret ?? "");
  return localReader(await allowedFolder(ctx.config.importDirs, s.path));
}

const SOURCE_COLUMNS = "id, kind, path, location, secret_sealed, watch, review";

async function sourceById(ctx: Ctx, storeId: string, id: string): Promise<SourceRow> {
  const s = /^[0-9a-f-]{36}$/i.test(id) ? await ctx.db.one<SourceRow>(`SELECT ${SOURCE_COLUMNS} FROM import_sources WHERE id = $1 AND store_id = $2`, [id, storeId]) : undefined;
  if (!s) throw new HttpError(404, "That import source doesn't exist any more");
  return s;
}

/** The identity a source is saved under: the folder's path, or the bucket or share and folder in it. */
function identityOf(kind: SourceKind, loc: S3Location | SmbLocation | { path: string }): string {
  if (kind === "s3") { const l = loc as S3Location; return `s3://${l.endpoint ? new URL(l.endpoint).host : "aws"}/${l.bucket}/${l.prefix}`; }
  if (kind === "smb") { const l = loc as SmbLocation; return `\\\\${l.host}${l.port && l.port !== 445 ? `:${l.port}` : ""}\\${l.share}${l.path ? `\\${l.path.replace(/\//g, "\\")}` : ""}`; }
  return (loc as { path: string }).path;
}

/* ---------------- what an import would do ---------------- */

export interface PreviewRelease { key: string; version: string; files: PlannedFile[]; action: "import" | "skip"; reason?: string }
export interface PreviewApp { slug: string; name: string; type: string; category: string | null; exists: boolean; releases: PreviewRelease[] }
export interface Preview {
  path: string; truncated: boolean; apps: PreviewApp[]; skipped: SkippedFile[];
  totals: { apps: number; newApps: number; releases: number; files: number; bytes: number };
}

async function preview(ctx: Ctx, reader: SourceReader): Promise<Preview> {
  const store = (await ctx.store())!;
  const { entries, truncated } = await reader.list();
  const plan = planFolder(entries, Date.now(), !reader.atomic);
  const enabled = publicStore(store).enabledAppTypes;
  const needsSource = sourceSettingsOf(store.settings).requireSource;
  const maxBytes = policyOf(store).maxUploadBytes;
  const seen = new Set((await ctx.db.query<{ path: string; size: string; mtime_ms: string }>(
    "SELECT path, size::text, mtime_ms::text FROM imported_files WHERE store_id = $1 AND left(path, length($2)) = $2", [store.id, reader.idPrefix],
  )).map((r) => `${r.path}|${r.size}|${r.mtime_ms}`));

  const apps: PreviewApp[] = [];
  for (const a of plan.apps) {
    const existing = await ctx.db.one<{ id: string; slug: string; type: string; title: string | null }>(
      `SELECT a.id, a.slug, a.type, l.title FROM apps a LEFT JOIN listings l ON l.app_id = a.id AND l.locale = 'en'
        WHERE a.store_id = $1 AND a.archived_at IS NULL AND (a.slug = $2 OR lower(l.title) = lower($3)) ORDER BY (a.slug = $2) DESC LIMIT 1`,
      [store.id, a.slug, a.name],
    );
    const versions = existing ? new Set((await ctx.db.query<{ version: string }>("SELECT version FROM releases WHERE app_id = $1", [existing.id])).map((r) => r.version)) : new Set<string>();
    const type = existing?.type ?? a.type;
    const releases = a.releases.map((r): PreviewRelease => {
      const base = { key: `${existing?.slug ?? a.slug}@${r.version}`, version: r.version, files: r.files };
      const why = (reason: string): PreviewRelease => ({ ...base, action: "skip", reason });
      if (versions.has(r.version)) return why("This version is already in the store");
      if (r.files.every((f) => seen.has(`${reader.idOf(f.path)}|${f.size}|${f.mtimeMs}`))) return why("Imported before");
      if (!existing && !enabled.includes(type)) return why(`This store doesn't take ${type} apps. Turn the type on under Console → Settings.`);
      if (needsSource) return why("This store needs the source code with every release, which a folder of installers doesn't have");
      const big = r.files.find((f) => f.size > maxBytes);
      if (big) return why(`${big.name} is larger than the store's ${Math.round(maxBytes / 1024 ** 2)} MB limit`);
      return { ...base, action: "import" };
    });
    apps.push({ slug: existing?.slug ?? a.slug, name: existing?.title ?? a.name, type, category: a.category, exists: !!existing, releases });
  }
  const going = apps.flatMap((a) => a.releases.filter((r) => r.action === "import").map((r) => ({ a, r })));
  return {
    path: reader.label, truncated, apps, skipped: plan.skipped,
    totals: {
      apps: new Set(going.map((g) => g.a.slug)).size,
      newApps: new Set(going.filter((g) => !g.a.exists).map((g) => g.a.slug)).size,
      releases: going.length,
      files: going.reduce((n, g) => n + g.r.files.length, 0),
      bytes: going.reduce((n, g) => n + g.r.files.reduce((m, f) => m + f.size, 0), 0),
    },
  };
}

/* ---------------- importing ---------------- */

export interface RunResult {
  imported: Array<{ key: string; state: string; files: number }>;
  skipped: Array<{ key: string; reason: string }>;
  failed: Array<{ key: string; reason: string }>;
}
interface Run { id: string; path: string; status: "running" | "done" | "failed"; total: number; done: number; current?: string; result: RunResult; error?: string; startedAt: string; finishedAt?: string }
interface Target { id: string; reader: SourceReader; review: boolean }

const runs = new Map<string, Run>();
const busy = new Set<string>();

/** Imports one release: makes the app if it's new, copies the files into storage, and records the release. */
async function importRelease(ctx: Ctx, u: CurrentUser, src: Target, a: PreviewApp, r: PreviewRelease): Promise<{ state: string; files: number; dupes: string[] } | { skip: string }> {
  const store = (await ctx.store())!;
  const policy = policyOf(store);
  const stored: Array<{ f: PlannedFile; key: string; size: number; sha256: string }> = [];
  // Shortest name first, so "setup.msi" is kept over its copy "setup (1).msi".
  for (const f of [...r.files].sort((x, y) => x.name.length - y.name.length || x.name.localeCompare(y.name))) {
    try {
      const s = await ctx.storage.put(await src.reader.open(f.path), policy.maxUploadBytes);
      stored.push({ f, ...s });
    } catch (err) {
      if (err instanceof FileTooLargeError) return { skip: `${f.name} is larger than the store's upload limit` };
      throw new Error(`Couldn't read ${f.path}: ${err instanceof HttpError ? err.title : (err as Error).message}`);
    }
  }
  // The same file can sit in two places. If it's already a file of another release, it isn't added again.
  const fresh: typeof stored = [];
  const dupes: string[] = [];
  for (const s of stored) {
    const other = await ctx.db.one<{ slug: string; version: string }>(
      `SELECT a.slug, r.version FROM artifacts x JOIN releases r ON r.id = x.release_id JOIN apps a ON a.id = r.app_id
        WHERE x.store_id = $1 AND x.sha256 = $2 AND r.state NOT IN ('rejected') LIMIT 1`, [store.id, s.sha256]);
    const twin = fresh.find((x) => x.sha256 === s.sha256);
    if (other) dupes.push(`${s.f.name} is the same file as one in ${other.slug} ${other.version}`);
    else if (twin) dupes.push(`${s.f.name} is the same file as ${twin.f.name}`);
    else fresh.push(s);
  }
  if (!fresh.length) return { skip: dupes[0] ?? "Nothing to import" };

  const result = await ctx.db.tx(async (db) => {
    let app = await db.one<{ id: string; type: string; slug: string }>("SELECT id, type, slug FROM apps WHERE store_id = $1 AND slug = $2 AND archived_at IS NULL", [store.id, a.slug]);
    if (!app) {
      if (await db.one("SELECT 1 FROM apps WHERE store_id = $1 AND slug = $2", [store.id, a.slug])) return { skip: `An archived app already uses the short name ${a.slug}` };
      const org = await db.one<{ id: string }>("SELECT id FROM organizations WHERE store_id = $1 ORDER BY created_at LIMIT 1", [store.id]);
      app = (await db.one<{ id: string; type: string; slug: string }>(
        `INSERT INTO apps (store_id, org_id, slug, type, visibility, category, owner_id) VALUES ($1, $2, $3, $4, 'org', $5, $6) RETURNING id, type, slug`,
        [store.id, org!.id, a.slug, a.type, a.category, u.id],
      ))!;
      await db.query(
        "INSERT INTO listings (app_id, store_id, locale, title, short_description, description) VALUES ($1, $2, 'en', $3, $4, '')",
        [app.id, store.id, a.name, `${a.name}, imported from a shared folder.`],
      );
      await recordAudit(db, { storeId: store.id, actorId: u.id, source: "import", action: "app.create", target: a.slug, details: { from: src.reader.label } });
    }
    if (await db.one("SELECT 1 FROM releases WHERE app_id = $1 AND version = $2", [app.id, r.version])) return { skip: "This version is already in the store" };

    const hasPublished = !!(await db.one("SELECT 1 FROM releases WHERE app_id = $1 AND state = 'published'", [app.id]));
    // With review on, the release goes through the flow a publisher's upload would, even though an admin imported it.
    const flow: FlowSnapshot | undefined = src.review
      ? ((await flowForRelease(db, store, app.type, { ...u, role: "publisher" }, false)) ?? STORE_REVIEW)
      : await flowForRelease(db, store, app.type, u, hasPublished);
    const state = flow ? "in_review" : "published";
    const dir = r.files[0]!.path.split("/").slice(0, -1).join("/");
    const rel = (await db.one<{ id: string }>(
      `INSERT INTO releases (store_id, app_id, version, channel, state, notes, source, created_by, published_at, approval_flow, approval_stage)
       VALUES ($1, $2, $3, 'stable', $4, $5, 'import', $6, CASE WHEN $4 = 'published' THEN now() END, $7, $8) RETURNING id`,
      [store.id, app.id, r.version, state, `Imported from ${dir || "the top of the folder"}.`, u.id, flow ? JSON.stringify(flow) : null, flow ? 0 : null],
    ))!;
    const ids: string[] = [];
    for (const s of fresh) {
      const row = await db.one<{ id: string }>(
        `INSERT INTO artifacts (store_id, release_id, file_name, size, sha256, os, arch, storage_key, content_type, scan_state)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'application/octet-stream', 'not-scanned') RETURNING id`,
        [store.id, rel.id, safeName(s.f.name), s.size, s.sha256, s.f.os, s.f.arch, s.key],
      );
      ids.push(row!.id);
    }
    for (const s of stored) {
      await db.query(
        `INSERT INTO imported_files (store_id, source_id, path, size, mtime_ms, sha256, release_id) VALUES ($1, $2, $3, $4, $5, $6, $7)
         ON CONFLICT (store_id, path, size, mtime_ms) DO NOTHING`,
        [store.id, src.id, src.reader.idOf(s.f.path), s.f.size, s.f.mtimeMs, s.sha256, fresh.includes(s) ? rel.id : null],
      );
    }
    await queueStaticChecks(db, store.id, ids);
    await recordAudit(db, {
      storeId: store.id, actorId: u.id, source: "import", action: "release.create", target: `${app.slug}@${r.version}`,
      details: { state, files: fresh.length, flow: flow?.name, from: `${src.reader.label}${dir ? ` › ${dir}` : ""}` },
    });
    return { id: rel.id, slug: app.slug, state, flow };
  });
  if ("skip" in result) return result as { skip: string };
  runNetworkChecks(ctx);
  queueSbom(ctx, result.id);
  if (result.flow) notifyStage(ctx, store.id, { id: result.id, version: r.version, app_name: a.name, slug: result.slug, flow: result.flow, stage: 0, created_by: u.id });
  return { state: result.state, files: fresh.length, dupes };
}

/** Imports the chosen releases of a preview, one at a time, recording progress for the console to show. */
async function runImport(ctx: Ctx, u: CurrentUser, src: Target, p: Preview, keys: Set<string> | undefined, run: Run, trigger: "admin" | "watch") {
  const todo = p.apps.flatMap((a) => a.releases.filter((r) => r.action === "import" && (!keys || keys.has(r.key))).map((r) => ({ a, r })));
  run.total = todo.length;
  try {
    for (const { a, r } of todo) {
      run.current = `${a.name} ${r.version}`;
      try {
        const out = await importRelease(ctx, u, src, a, r);
        if ("skip" in out) run.result.skipped.push({ key: r.key, reason: out.skip });
        else {
          run.result.imported.push({ key: r.key, state: out.state, files: out.files });
          // A file left out because it's the same as another is still worth knowing about.
          for (const d of out.dupes) run.result.skipped.push({ key: r.key, reason: d });
        }
      } catch (err) {
        run.result.failed.push({ key: r.key, reason: (err as Error).message.slice(0, 300) });
      }
      run.done++;
    }
    run.status = "done";
  } catch (err) {
    run.status = "failed";
    run.error = (err as Error).message;
  } finally {
    busy.delete(u.storeId);
    run.current = undefined;
    run.finishedAt = new Date().toISOString();
    const summary = { at: run.finishedAt, trigger, imported: run.result.imported.length, skipped: run.result.skipped.length, failed: run.result.failed.length, failures: run.result.failed.slice(0, 5) };
    await ctx.db.query("UPDATE import_sources SET last_run_at = now(), last_result = $2 WHERE id = $1", [src.id, summary]).catch(() => {});
    if (trigger === "admin" || run.result.imported.length || run.result.failed.length) {
      await recordAudit(ctx.db, {
        storeId: u.storeId, actorId: u.id, source: trigger === "watch" ? "import" : "web", action: trigger === "watch" ? "import.watch" : "import.run", target: src.reader.label,
        details: { imported: run.result.imported.length, skipped: run.result.skipped.length, failed: run.result.failed.length },
      }).catch(() => {});
    }
  }
}

function startRun(ctx: Ctx, u: CurrentUser, src: Target, p: Preview, keys: Set<string> | undefined, trigger: "admin" | "watch"): Run {
  const run: Run = { id: crypto.randomUUID(), path: src.reader.label, status: "running", total: 0, done: 0, result: { imported: [], skipped: [], failed: [] }, startedAt: new Date().toISOString() };
  runs.set(run.id, run);
  busy.add(u.storeId);
  for (const [id, r] of runs) if (r.status !== "running" && runs.size > 20) runs.delete(id);
  const p2 = runImport(ctx, u, src, p, keys, run, trigger);
  pending.add(p2);
  void p2.finally(() => pending.delete(p2));
  return run;
}

const pending = new Set<Promise<unknown>>();
/** Resolves when imports running in the background are done (tests wait on it). */
export async function importsIdle(): Promise<void> {
  while (pending.size) await Promise.allSettled([...pending]);
}

/* ---------------- watched sources ---------------- */

const failedLook = (ctx: Ctx, id: string, error: string) =>
  ctx.db.query("UPDATE import_sources SET last_run_at = now(), last_result = $2 WHERE id = $1", [id, { at: new Date().toISOString(), trigger: "watch", error }]);

/** Looks in every watched source and imports what's new, as the admin who set the watch up. */
export async function checkWatchedSources(ctx: Ctx): Promise<void> {
  const store = await ctx.store();
  if (!store || busy.has(store.id)) return;
  const sources = await ctx.db.query<SourceRow & { user_id: string; email: string; name: string | null; role: string; status: string }>(
    `SELECT s.id, s.kind, s.path, s.location, s.secret_sealed, s.watch, s.review, u.id AS user_id, u.email, u.name, u.role, u.status
       FROM import_sources s JOIN users u ON u.id = s.created_by WHERE s.store_id = $1 AND s.watch ORDER BY s.created_at`, [store.id]);
  for (const s of sources) {
    // A watch runs with the rights of the admin who set it up, and stops when they're no longer an admin.
    if (s.role !== "admin" || s.status !== "active") { await failedLook(ctx, s.id, "The admin who set up this watch can't import any more. Turn the watch on again yourself."); continue; }
    let reader: SourceReader;
    let p: Preview;
    try {
      reader = await readerOf(ctx, s);
      p = await preview(ctx, reader);
    } catch (err) {
      await failedLook(ctx, s.id, err instanceof HttpError ? err.title : String(err));
      continue;
    }
    if (!p.totals.releases) { await ctx.db.query("UPDATE import_sources SET last_run_at = now() WHERE id = $1", [s.id]); continue; }
    const u: CurrentUser = { id: s.user_id, storeId: store.id, email: s.email, name: s.name, role: "admin", via: "session" };
    const run = startRun(ctx, u, { id: s.id, reader, review: s.review }, p, undefined, "watch");
    while (run.status === "running") await new Promise((r) => setTimeout(r, 200));
  }
}

export function startImportWatch(app: FastifyInstance, ctx: Ctx) {
  const t = setInterval(() => { checkWatchedSources(ctx).catch((err) => ctx.log?.warn({ err: String(err) }, "Watched import sources couldn't be checked")); }, WATCH_MS);
  t.unref();
  app.addHook("onClose", async () => clearInterval(t));
}

/* ---------------- routes ---------------- */

/** Which source a request means: a saved one by id, or a folder on this server by its path. */
const Which = z.union([z.object({ sourceId: z.string().max(40) }), z.object({ path: z.string().trim().min(1).max(1000) })]);
const RunBody = z.object({
  releases: z.array(z.string().max(200)).max(MAX_FILES).optional(),
  watch: z.boolean().default(false),
  review: z.boolean().default(true),
});
const SaveSource = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("s3"), location: S3Location, secret: z.string().max(500).optional() }),
  z.object({ kind: z.literal("smb"), location: SmbLocation, secret: z.string().max(500).regex(/^[^\n\r]*$/, "Passwords can't have line breaks").optional() }),
]);
const SourcePatch = z.object({ watch: z.boolean().optional(), review: z.boolean().optional() });

export function importRoutes(app: FastifyInstance, ctx: Ctx) {
  /** Finds the source a request names, checking the folder or unsealing the connection. */
  const target = async (storeId: string, body: unknown): Promise<{ row?: SourceRow; reader: SourceReader }> => {
    const w = Which.parse(body);
    if ("sourceId" in w) { const row = await sourceById(ctx, storeId, w.sourceId); return { row, reader: await readerOf(ctx, row) }; }
    const path = await allowedFolder(ctx.config.importDirs, w.path);
    const row = await ctx.db.one<SourceRow>(`SELECT ${SOURCE_COLUMNS} FROM import_sources WHERE store_id = $1 AND kind = 'local' AND path = $2`, [storeId, path]);
    return { row, reader: localReader(path) };
  };

  app.get("/api/v1/imports", async (req) => {
    const u = requireUser(req, "admin");
    const sources = await ctx.db.query<SourceRow & { lastRunAt: string | null; lastResult: unknown; createdBy: string | null }>(
      `SELECT s.id, s.kind, s.path, s.location, s.secret_sealed, s.watch, s.review, s.last_run_at AS "lastRunAt", s.last_result AS "lastResult", u.email AS "createdBy"
         FROM import_sources s LEFT JOIN users u ON u.id = s.created_by WHERE s.store_id = $1 ORDER BY s.created_at`, [u.storeId]);
    const active = [...runs.values()].find((r) => r.status === "running");
    return {
      roots: ctx.config.importDirs,
      // Secrets never leave the server: only whether one is saved.
      sources: sources.map(({ secret_sealed, ...s }) => ({ ...s, hasSecret: !!secret_sealed })),
      running: active ? { id: active.id, path: active.path } : null,
      watchMinutes: WATCH_MS / 60_000,
      // Whether SMB shares can be read here, and what the console should say to add the SMB add-on if not.
      smb: { ...(await smbSupport()), install: ctx.config.installMethod, image: `ghcr.io/${ctx.config.updateRepo.split("/")[0]!.toLowerCase()}/kofra:smb` },
    };
  });

  /** Saves an S3 bucket or SMB share after checking Kofra can read it. A blank secret keeps the saved one. */
  app.post("/api/v1/imports/sources", async (req, reply) => {
    const u = requireUser(req, "admin");
    const body = SaveSource.parse(req.body);
    const path = identityOf(body.kind, body.location);
    const existing = await ctx.db.one<{ id: string; location: Record<string, unknown>; secret_sealed: string | null }>("SELECT id, location, secret_sealed FROM import_sources WHERE store_id = $1 AND path = $2", [u.storeId, path]);
    const sealed = body.secret ? ctx.secrets.encrypt(body.secret) : existing?.secret_sealed ?? null;
    if (body.kind === "s3" && !sealed) throw new HttpError(422, "Enter the secret key");
    // Like the GitLab and Fortify addresses, a connection is only called once it's saved: the address in this
    // request is checked (no metadata or link-local hosts) and saved, then read back and tried. If Kofra can't read
    // it, the connection goes back to how it was.
    if (body.kind === "s3" && body.location.endpoint) outboundUrl(body.location.endpoint, "S3 endpoint");
    const row = (await ctx.db.one<{ id: string }>(
      `INSERT INTO import_sources (store_id, kind, path, location, secret_sealed, created_by) VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (store_id, path) DO UPDATE SET location = $4, secret_sealed = $5 RETURNING id`,
      [u.storeId, body.kind, path, body.location, sealed, u.id],
    ))!;
    let reader: SourceReader;
    try {
      reader = await readerOf(ctx, await sourceById(ctx, u.storeId, row.id));
      await reader.check();
    } catch (err) {
      if (existing) await ctx.db.query("UPDATE import_sources SET location = $2, secret_sealed = $3 WHERE id = $1", [existing.id, existing.location, existing.secret_sealed]);
      else await ctx.db.query("DELETE FROM import_sources WHERE id = $1", [row.id]);
      throw err;
    }
    req.auditTarget = reader.label;
    return reply.code(existing ? 200 : 201).send({ id: row.id, label: reader.label });
  });

  app.post("/api/v1/imports/preview", async (req) => {
    const u = requireUser(req, "admin");
    const { row, reader } = await target(u.storeId, req.body);
    return { ...(await preview(ctx, reader)), sourceId: row?.id ?? null };
  });

  app.post("/api/v1/imports/run", async (req, reply) => {
    const u = requireUser(req, "admin");
    const body = RunBody.parse(req.body);
    const { row, reader } = await target(u.storeId, req.body);
    if (busy.has(u.storeId)) throw new HttpError(409, "An import is already running. Wait for it to finish.");
    const p = await preview(ctx, reader);
    const saved = (await ctx.db.one<{ id: string }>(
      `INSERT INTO import_sources (store_id, kind, path, location, watch, review, created_by) VALUES ($1, 'local', $2, '{}', $3, $4, $5)
       ON CONFLICT (store_id, path) DO UPDATE SET watch = $3, review = $4, created_by = CASE WHEN $3 THEN $5::uuid ELSE import_sources.created_by END
       RETURNING id`,
      [u.storeId, row?.path ?? reader.label, body.watch, body.review, u.id],
    ))!;
    const run = startRun(ctx, u, { id: saved.id, reader, review: body.review }, p, body.releases ? new Set(body.releases) : undefined, "admin");
    return reply.code(202).send({ run: run.id, sourceId: saved.id });
  });

  app.get<{ Params: { id: string } }>("/api/v1/imports/runs/:id", async (req) => {
    requireUser(req, "admin");
    const run = runs.get(req.params.id);
    if (!run) throw new HttpError(404, "That import isn't running any more");
    return run;
  });

  app.patch<{ Params: { id: string } }>("/api/v1/imports/sources/:id", async (req) => {
    const u = requireUser(req, "admin");
    const body = SourcePatch.parse(req.body);
    await sourceById(ctx, u.storeId, req.params.id);
    // Turning a watch on makes it run with your rights from now on.
    await ctx.db.query(
      "UPDATE import_sources SET watch = coalesce($2, watch), review = coalesce($3, review), created_by = CASE WHEN $2 THEN $4::uuid ELSE created_by END WHERE id = $1",
      [req.params.id, body.watch ?? null, body.review ?? null, u.id],
    );
    return { ok: true };
  });

  app.delete<{ Params: { id: string } }>("/api/v1/imports/sources/:id", async (req) => {
    const u = requireUser(req, "admin");
    await sourceById(ctx, u.storeId, req.params.id);
    await ctx.db.query("DELETE FROM import_sources WHERE id = $1 AND store_id = $2", [req.params.id, u.storeId]);
    return { ok: true };
  });
}
