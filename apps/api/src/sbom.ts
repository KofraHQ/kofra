import { randomUUID } from "node:crypto";
import { Readable } from "node:stream";
import type { Db } from "./db.js";
import { type Ctx, HttpError } from "./http.js";
import { VERSION } from "./version.js";
import { type ZipEntry, listZip, readZipEntry } from "./zip.js";

/*
 * A software bill of materials (SBOM) for each release: the libraries and packages inside it, with their versions and
 * licences, so IT can check a release against a vulnerability list or a licence policy without unpacking it.
 *
 * Publishers send one with the release (or later), made in their pipeline by a tool such as Syft or cdxgen. Kofra
 * reads CycloneDX and SPDX, both as JSON. A release sent without one gets one made by Kofra from the lock files in its
 * source code and the packages bundled in its files. That one only lists what those files name, so it says so.
 */

export type SbomFormat = "cyclonedx" | "spdx";
export type SbomOrigin = "publisher" | "kofra";

export interface Component {
  name: string;
  version: string | null;
  purl: string | null;
  licenses: string[];
}

export interface ParsedSbom {
  format: SbomFormat;
  specVersion: string;
  components: Component[];
}

/** SBOMs from large apps run to tens of megabytes; this is well above that. */
export const MAX_SBOM_BYTES = 100 * 1024 * 1024;
/** How many components are kept for the store's own list and search. The file itself always keeps all of them. */
const MAX_LISTED = 20_000;

const str = (v: unknown, max = 500): string | null => (typeof v === "string" && v.trim() ? v.trim().slice(0, max) : null);
const NO_LICENSE = new Set(["NOASSERTION", "NONE"]);

/** Reads a CycloneDX or SPDX document sent as JSON. Throws a 422 that says what's wrong. */
export function parseSbom(buf: Buffer): ParsedSbom {
  const text = buf.toString("utf8").replace(/^\uFEFF/, "");
  const first = text.trimStart()[0];
  if (first === "<") throw new HttpError(422, "Send the SBOM as JSON. CycloneDX XML isn't read yet: export it as CycloneDX JSON or SPDX JSON.");
  if (first !== "{") throw new HttpError(422, "Send the SBOM as JSON (CycloneDX or SPDX). SPDX tag-value files aren't read yet.");
  let doc: Record<string, unknown>;
  try {
    doc = JSON.parse(text) as Record<string, unknown>;
  } catch {
    throw new HttpError(422, "The SBOM isn't valid JSON");
  }
  if (doc.bomFormat === "CycloneDX") {
    const specVersion = str(doc.specVersion, 10);
    if (!specVersion) throw new HttpError(422, "The CycloneDX SBOM has no specVersion");
    const out: Component[] = [];
    const walk = (list: unknown, depth: number) => {
      if (!Array.isArray(list) || depth > 20) return;
      for (const c of list as Array<Record<string, unknown>>) {
        if (!c || typeof c !== "object") continue;
        const name = str(c.name);
        if (name) {
          const group = str(c.group);
          out.push({ name: group ? `${group}/${name}` : name, version: str(c.version, 200), purl: str(c.purl, 1000), licenses: cdxLicenses(c.licenses) });
        }
        walk(c.components, depth + 1);
      }
    };
    walk(doc.components, 0);
    return { format: "cyclonedx", specVersion, components: out };
  }
  if (typeof doc.spdxVersion === "string" && doc.spdxVersion.startsWith("SPDX-")) {
    const packages = Array.isArray(doc.packages) ? (doc.packages as Array<Record<string, unknown>>) : [];
    // The document "describes" the app itself; leave it out of the list of what's inside, unless it's all there is.
    const roots = new Set(Array.isArray(doc.documentDescribes) ? (doc.documentDescribes as unknown[]).filter((x) => typeof x === "string") : []);
    const inside = packages.filter((p) => p && typeof p === "object" && !roots.has(p.SPDXID as string));
    const out: Component[] = [];
    for (const p of inside.length ? inside : packages) {
      const name = str(p?.name);
      if (!name) continue;
      const refs = Array.isArray(p.externalRefs) ? (p.externalRefs as Array<Record<string, unknown>>) : [];
      const purl = refs.find((r) => r?.referenceType === "purl");
      const licenses = [p.licenseConcluded, p.licenseDeclared].map((l) => str(l, 300)).filter((l): l is string => !!l && !NO_LICENSE.has(l));
      out.push({ name, version: str(p.versionInfo, 200), purl: str(purl?.referenceLocator, 1000), licenses: [...new Set(licenses)].slice(0, 1) });
    }
    return { format: "spdx", specVersion: doc.spdxVersion.slice(5, 15), components: out };
  }
  throw new HttpError(422, "That isn't a CycloneDX or SPDX SBOM. CycloneDX files have \"bomFormat\": \"CycloneDX\"; SPDX files have \"spdxVersion\".");
}

function cdxLicenses(v: unknown): string[] {
  if (!Array.isArray(v)) return [];
  const out: string[] = [];
  for (const l of v as Array<Record<string, unknown>>) {
    const lic = l?.license as Record<string, unknown> | undefined;
    const name = str(l?.expression, 300) ?? str(lic?.id, 300) ?? str(lic?.name, 300);
    if (name && !out.includes(name)) out.push(name);
  }
  return out.slice(0, 5);
}

/* ---------------- making one from what Kofra can see ---------------- */

/** What a file inside the source or a bundled package says is in the release. */
type Reader = (text: string) => Component[];

const npmPurl = (name: string, version: string) => `pkg:npm/${name.startsWith("@") ? `%40${name.slice(1)}` : name}@${version}`;
const pypiName = (n: string) => n.toLowerCase().replace(/[_.]+/g, "-");

const readers: Array<{ test: (path: string) => boolean; read: Reader; label: string }> = [
  { label: "package-lock.json", test: (p) => base(p) === "package-lock.json" || base(p) === "npm-shrinkwrap.json", read: readPackageLock },
  { label: "Cargo.lock", test: (p) => base(p) === "Cargo.lock", read: readCargoLock },
  { label: "poetry.lock", test: (p) => base(p) === "poetry.lock", read: readPoetryLock },
  { label: "requirements.txt", test: (p) => /^requirements[\w.-]*\.txt$/i.test(base(p)) && !/dev|test/i.test(base(p)), read: readRequirements },
  { label: "go.mod", test: (p) => base(p) === "go.mod", read: readGoMod },
];

function base(p: string): string {
  const i = p.lastIndexOf("/");
  return i < 0 ? p : p.slice(i + 1);
}

function readPackageLock(text: string): Component[] {
  const lock = JSON.parse(text) as { packages?: Record<string, Record<string, unknown>>; dependencies?: Record<string, Record<string, unknown>> };
  const out: Component[] = [];
  if (lock.packages) {
    for (const [key, v] of Object.entries(lock.packages)) {
      const at = key.lastIndexOf("node_modules/");
      if (at < 0 || v.dev === true || v.link === true) continue;
      const name = str(v.name) ?? key.slice(at + 13);
      const version = str(v.version, 200);
      if (!version) continue;
      out.push({ name, version, purl: npmPurl(name, version), licenses: str(v.license) ? [str(v.license)!] : [] });
    }
    return out;
  }
  // lockfileVersion 1
  const walk = (deps: Record<string, Record<string, unknown>> | undefined, depth: number) => {
    if (!deps || depth > 50) return;
    for (const [name, v] of Object.entries(deps)) {
      const version = str(v.version, 200);
      if (v.dev !== true && version) out.push({ name, version, purl: npmPurl(name, version), licenses: [] });
      walk(v.dependencies as Record<string, Record<string, unknown>> | undefined, depth + 1);
    }
  };
  walk(lock.dependencies, 0);
  return out;
}

/** `[[package]]` tables with `name = "…"` and `version = "…"`, as in Cargo.lock and poetry.lock. */
function tomlPackages(text: string): Array<Record<string, string>> {
  const out: Array<Record<string, string>> = [];
  let cur: Record<string, string> | undefined;
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (line === "[[package]]") { cur = {}; out.push(cur); continue; }
    if (line.startsWith("[")) { cur = undefined; continue; }
    if (!cur) continue;
    const eq = line.indexOf("=");
    if (eq < 1) continue;
    const key = line.slice(0, eq).trim();
    const value = line.slice(eq + 1).trim();
    if (value.length >= 2 && value.startsWith("\"") && value.endsWith("\"")) cur[key] = value.slice(1, -1);
  }
  return out;
}

function readCargoLock(text: string): Component[] {
  // Crates without a source are the project's own workspace members.
  return tomlPackages(text).filter((p) => p.name && p.version && p.source)
    .map((p) => ({ name: p.name!, version: p.version!, purl: `pkg:cargo/${p.name}@${p.version}`, licenses: [] }));
}

function readPoetryLock(text: string): Component[] {
  return tomlPackages(text).filter((p) => p.name && p.version && p.category !== "dev")
    .map((p) => ({ name: p.name!, version: p.version!, purl: `pkg:pypi/${pypiName(p.name!)}@${p.version}`, licenses: [] }));
}

function readRequirements(text: string): Component[] {
  const out: Component[] = [];
  for (const raw of text.split("\n")) {
    const hash = raw.indexOf("#");
    const line = (hash < 0 ? raw : raw.slice(0, hash)).trim();
    const eq = line.indexOf("==");
    if (eq < 1 || line.startsWith("-")) continue;
    const bracket = line.indexOf("[");
    const name = line.slice(0, bracket > 0 && bracket < eq ? bracket : eq).trim();
    const version = line.slice(eq + 2).split(/[;,\s]/)[0]!.trim();
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(name) || !version) continue;
    out.push({ name, version, purl: `pkg:pypi/${pypiName(name)}@${version}`, licenses: [] });
  }
  return out;
}

function readGoMod(text: string): Component[] {
  const out: Component[] = [];
  let inBlock = false;
  for (const raw of text.split("\n")) {
    const slash = raw.indexOf("//");
    let line = (slash < 0 ? raw : raw.slice(0, slash)).trim();
    if (line === "require (") { inBlock = true; continue; }
    if (inBlock && line === ")") { inBlock = false; continue; }
    if (!inBlock) {
      if (!line.startsWith("require ")) continue;
      line = line.slice(8).trim();
    }
    const [path, version] = line.split(/\s+/);
    if (path && version?.startsWith("v")) out.push({ name: path, version, purl: `pkg:golang/${path}@${version}`, licenses: [] });
  }
  return out;
}

/** A package bundled inside a .vsix or .zip, such as node_modules/<name>/package.json. */
const BUNDLED_NPM = /(?:^|\/)node_modules\/((?:@[^/]+\/)?[^/]+)\/package\.json$/;

export interface Scanned { components: Component[]; read: string[] }

/** Collects components from the entries of a zip (the source snapshot, or a .vsix / .zip release file). */
export function scanZip(buf: Buffer, where: string, into: Scanned = { components: [], read: [] }): Scanned {
  let entries: Map<string, ZipEntry>;
  try { entries = listZip(buf); } catch { return into; }
  for (const [path, e] of entries) {
    if (path.endsWith("/") || e.size > 20 * 1024 * 1024) continue;
    const bundled = BUNDLED_NPM.exec(path);
    try {
      if (bundled) {
        const pkg = JSON.parse(readZipEntry(buf, e).toString("utf8")) as Record<string, unknown>;
        const name = str(pkg.name) ?? bundled[1]!;
        const version = str(pkg.version, 200);
        if (version) into.components.push({ name, version, purl: npmPurl(name, version), licenses: str(pkg.license) ? [str(pkg.license)!] : [] });
        if (!into.read.includes(`${where}: bundled npm packages`)) into.read.push(`${where}: bundled npm packages`);
        continue;
      }
      if (path.includes("node_modules/")) continue;
      const reader = readers.find((r) => r.test(path));
      if (!reader) continue;
      into.components.push(...reader.read(readZipEntry(buf, e).toString("utf8")));
      into.read.push(`${where}: ${path}`);
    } catch {
      // A file that doesn't parse is skipped; the rest still count.
    }
  }
  return into;
}

export function dedupe(list: Component[]): Component[] {
  const seen = new Map<string, Component>();
  for (const c of list) {
    const key = c.purl ?? `${c.name}@${c.version ?? ""}`;
    if (!seen.has(key)) seen.set(key, c);
  }
  return [...seen.values()].sort((a, b) => a.name.localeCompare(b.name) || (a.version ?? "").localeCompare(b.version ?? ""));
}

/** Writes a CycloneDX 1.6 JSON document for an app version. */
export function cycloneDx(app: { slug: string; version: string; name?: string }, components: Component[]): Buffer {
  const doc = {
    $schema: "http://cyclonedx.org/schema/bom-1.6.schema.json",
    bomFormat: "CycloneDX",
    specVersion: "1.6",
    serialNumber: `urn:uuid:${randomUUID()}`,
    version: 1,
    metadata: {
      timestamp: new Date().toISOString(),
      tools: { components: [{ type: "application", name: "Kofra", version: VERSION }] },
      component: { type: "application", "bom-ref": "app", name: app.slug, version: app.version, ...(app.name ? { description: app.name } : {}) },
    },
    components: components.map((c, i) => ({
      type: "library",
      "bom-ref": c.purl ?? `component-${i}`,
      name: c.name,
      ...(c.version ? { version: c.version } : {}),
      ...(c.purl ? { purl: c.purl } : {}),
      ...(c.licenses.length ? { licenses: c.licenses.map((l) => (/ (OR|AND|WITH) /.test(l) ? { expression: l } : { license: { name: l } })) } : {}),
    })),
  };
  return Buffer.from(`${JSON.stringify(doc, null, 2)}\n`);
}

/* ---------------- storing and reading ---------------- */

export interface SbomView {
  id: string;
  format: SbomFormat;
  specVersion: string;
  origin: SbomOrigin;
  components: number;
  fileName: string;
  size: number;
  sha256: string;
  note: string | null;
  createdAt: string;
}

const VIEW_COLUMNS = `id, format, spec_version AS "specVersion", origin, component_count AS components, file_name AS "fileName", size, sha256, note, created_at AS "createdAt"`;

export const sbomFileName = (slug: string, version: string, format: SbomFormat) =>
  `${slug}-${version}.${format === "cyclonedx" ? "cdx" : "spdx"}.json`.replace(/[^\w.@+-]/g, "_");

/** Stores an SBOM file for a release and lists what's in it. The newest one is the release's SBOM; earlier ones are kept. */
export async function saveSbom(
  db: Db,
  r: { storeId: string; releaseId: string; slug: string; version: string; userId: string | null },
  file: { key: string; size: number; sha256: string }, parsed: ParsedSbom, origin: SbomOrigin, note: string | null,
): Promise<string> {
  const listed = dedupe(parsed.components);
  const row = await db.one<{ id: string }>(
    `INSERT INTO release_sboms (store_id, release_id, format, spec_version, origin, file_name, storage_key, size, sha256, component_count, components, note, created_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13) RETURNING id`,
    [r.storeId, r.releaseId, parsed.format, parsed.specVersion, origin, sbomFileName(r.slug, r.version, parsed.format), file.key, file.size, file.sha256,
      listed.length, JSON.stringify(listed.slice(0, MAX_LISTED)), note, r.userId],
  );
  await db.query(
    "INSERT INTO audit_events (store_id, actor_id, source, action, target, details, hash) VALUES ($1, $2, $3, 'release.sbom', $4, $5, md5($4 || now()::text))",
    [r.storeId, r.userId, origin === "kofra" ? "system" : "web", `${r.slug}@${r.version}`, { format: parsed.format, origin, components: listed.length }],
  );
  return row!.id;
}

export async function latestSboms(db: Db, releaseIds: string[]): Promise<Map<string, SbomView>> {
  if (!releaseIds.length) return new Map();
  const rows = await db.query<SbomView & { release_id: string }>(
    `SELECT DISTINCT ON (release_id) release_id, ${VIEW_COLUMNS} FROM release_sboms WHERE release_id = ANY($1) ORDER BY release_id, created_at DESC`,
    [releaseIds],
  );
  return new Map(rows.map(({ release_id, ...v }) => [release_id, v]));
}

export async function latestSbom(db: Db, releaseId: string): Promise<(SbomView & { storageKey: string; list: Component[] }) | undefined> {
  return db.one(`SELECT ${VIEW_COLUMNS}, storage_key AS "storageKey", components AS list FROM release_sboms WHERE release_id = $1 ORDER BY created_at DESC LIMIT 1`, [releaseId]);
}

async function readAll(ctx: Ctx, key: string, max: number): Promise<Buffer | undefined> {
  const { stream, size } = await ctx.storage.open(key);
  if (size > max) { stream.destroy(); return undefined; }
  const chunks: Buffer[] = [];
  for await (const c of stream) chunks.push(c as Buffer);
  return Buffer.concat(chunks);
}

const pending = new Set<Promise<unknown>>();

/** Resolves when SBOMs being made in the background are done (tests wait on it). */
export async function sbomsIdle(): Promise<void> {
  while (pending.size) await Promise.allSettled([...pending]);
}

/** Makes an SBOM for a release in the background, unless it already has one. */
export function queueSbom(ctx: Ctx, releaseId: string): void {
  const p = generateSbom(ctx, releaseId).catch((err) => ctx.log?.warn({ err: (err as Error).message, releaseId }, "couldn't make the SBOM"));
  pending.add(p);
  void p.finally(() => pending.delete(p));
}

/** Zips Kofra opens to look for bundled packages. Installers (.msi, .exe…) aren't unpacked. */
const OPENABLE = /\.(vsix|zip)$/i;
const MAX_OPEN = 512 * 1024 * 1024;

export async function generateSbom(ctx: Ctx, releaseId: string): Promise<string | undefined> {
  const r = await ctx.db.one<{ store_id: string; version: string; slug: string; name: string | null }>(
    `SELECT r.store_id, r.version, a.slug, l.title AS name FROM releases r JOIN apps a ON a.id = r.app_id
       LEFT JOIN listings l ON l.app_id = a.id AND l.locale = 'en' WHERE r.id = $1`,
    [releaseId],
  );
  if (!r || (await ctx.db.one("SELECT 1 FROM release_sboms WHERE release_id = $1", [releaseId]))) return undefined;
  const scanned: Scanned = { components: [], read: [] };
  const snapshot = await ctx.db.one<{ storage_key: string }>("SELECT storage_key FROM source_snapshots WHERE release_id = $1 ORDER BY created_at DESC LIMIT 1", [releaseId]);
  if (snapshot) {
    const buf = await readAll(ctx, snapshot.storage_key, MAX_OPEN);
    if (buf) scanZip(buf, "source code", scanned);
  }
  const files = await ctx.db.query<{ file_name: string; storage_key: string; size: number }>("SELECT file_name, storage_key, size FROM artifacts WHERE release_id = $1", [releaseId]);
  for (const f of files) {
    if (!OPENABLE.test(f.file_name) || Number(f.size) > MAX_OPEN) continue;
    const buf = await readAll(ctx, f.storage_key, MAX_OPEN);
    if (buf) scanZip(buf, f.file_name, scanned);
  }
  const components = dedupe(scanned.components);
  const doc = cycloneDx({ slug: r.slug, version: r.version, name: r.name ?? undefined }, components);
  const stored = await ctx.storage.put(Readable.from([doc]), MAX_SBOM_BYTES);
  const note = scanned.read.length
    ? `Made by Kofra from ${scanned.read.slice(0, 10).join(", ")}${scanned.read.length > 10 ? ` and ${scanned.read.length - 10} more` : ""}. It lists only what those files name.`
    : "Made by Kofra, which found no lock files in the source code and no bundled packages in the files, so it lists nothing. Send an SBOM from your build for the full list.";
  return ctx.db.tx(async (db) => {
    if (await db.one("SELECT 1 FROM release_sboms WHERE release_id = $1", [releaseId])) return undefined;
    return saveSbom(db, { storeId: r.store_id, releaseId, slug: r.slug, version: r.version, userId: null }, stored,
      { format: "cyclonedx", specVersion: "1.6", components }, "kofra", note);
  });
}

/** Reads an uploaded SBOM part fully, refusing what's too large to be one. */
export async function readSbomPart(stream: NodeJS.ReadableStream & { truncated?: boolean }): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let n = 0;
  for await (const c of stream) {
    n += (c as Buffer).length;
    if (n > MAX_SBOM_BYTES) throw new HttpError(413, `An SBOM can be at most ${MAX_SBOM_BYTES / 1024 ** 2} MB`);
    chunks.push(c as Buffer);
  }
  return Buffer.concat(chunks);
}

/** Filters the stored component list for the store's pages. */
export function searchComponents(list: Component[], q: string | undefined, page: number, size = 50) {
  const needle = q?.trim().toLowerCase();
  const hits = needle ? list.filter((c) => c.name.toLowerCase().includes(needle) || c.licenses.some((l) => l.toLowerCase().includes(needle)) || (c.purl ?? "").toLowerCase().includes(needle)) : list;
  return { total: hits.length, page, pageSize: size, items: hits.slice(page * size, page * size + size) };
}
