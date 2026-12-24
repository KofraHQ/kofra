import rateLimit from "@fastify/rate-limit";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { createHash } from "node:crypto";
import { gzipSync } from "node:zlib";
import { serveArtifact } from "./catalogue.js";
import type { Ctx, StoreRow } from "./http.js";
import { type DebInfo, readDeb, readRpm, type RpmDep, type RpmInfo } from "./pkginfo.js";
import { HttpError } from "./http.js";
import { offeredOrOtherSql } from "./rollout.js";
import { accessSql } from "./teams.js";
import { mustSignIn } from "./store.js";
import type { CurrentUser } from "./http.js";
import { limiterOptions } from "./rate-limit.js";

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
/** PEP 503: runs of `-`, `_` and `.` are one dash, and case doesn't matter. */
export const normalizeProject = (name: string) => name.toLowerCase().replace(/[-_.]+/g, "-");
const PY_FILE = /\.(whl|tar\.gz|zip)$/i;

/** Package managers can't sign in through a page, so ask for a token with a basic-auth challenge. */
export async function requester(ctx: Ctx, req: FastifyRequest, reply: FastifyReply) {
  const store = await ctx.store();
  if (!store) throw new HttpError(503, "Store is not set up yet");
  if (!req.user && mustSignIn(ctx, store)) {
    reply.header("www-authenticate", 'Basic realm="Kofra", charset="UTF-8"');
    throw new HttpError(401, "Sign in first", "Use an API token as the password, with any user name.");
  }
  return { user: req.user, store };
}

/** Package details are read from the file once and kept with it. A file that can't be read is remembered too, and left out. */
export async function packageDetails<T>(ctx: Ctx, row: { id: string; file_name: string; storage_key: string; info: unknown; error: string | null }, kind: "deb" | "rpm" | "vsix", read: (s: import("node:stream").Readable) => Promise<T>): Promise<T | null> {
  if (row.info) return row.info as T;
  if (row.error) return null;
  const remember = (info: unknown, error: string | null) =>
    ctx.db.query("INSERT INTO package_meta (artifact_id, kind, info, error) VALUES ($1, $2, $3, $4) ON CONFLICT (artifact_id, kind) DO UPDATE SET info = EXCLUDED.info, error = EXCLUDED.error",
      [row.id, kind, info === null ? null : JSON.stringify(info), error]);
  try {
    const { stream } = await ctx.storage.open(row.storage_key);
    const info = await read(stream);
    await remember(info, null);
    return info;
  } catch (err) {
    ctx.log?.warn({ file: row.file_name, err: String((err as Error).message) }, `Can't list ${row.file_name} in the ${kind} repository`);
    await remember(null, String((err as Error).message));
    return null;
  }
}

/**
 * Package-manager views of the store. Apps that carry Python wheels or source files are served as a pip index
 * (PEP 503), so `pip install --index-url https://<token>@store/pypi/simple/ some-app` works. Access follows the
 * store's rules exactly, and every file is fetched through the normal download route, so installs are counted per person.
 */
/** Package managers fetch many files in a row, so the limit per address is high; it stops floods, not upgrades. */
const REPO_REQUESTS_PER_MINUTE = 600;

export function repoRoutes(root: FastifyInstance, ctx: Ctx) {
  root.register(async (app) => {
    await app.register(rateLimit, limiterOptions("Too many repository requests from this address. Try again in a minute."));
    repoScope(app, ctx);
  });
}

function repoScope(app: FastifyInstance, ctx: Ctx) {
  const limit = { config: { rateLimit: { max: REPO_REQUESTS_PER_MINUTE, timeWindow: "1 minute" } } };
  const who = (req: FastifyRequest, reply: FastifyReply) => requester(ctx, req, reply);

  const page = (title: string, body: string) =>
    `<!DOCTYPE html>\n<html><head><meta charset="utf-8"><meta name="pypi:repository-version" content="1.0"><title>${esc(title)}</title></head>\n<body>\n${body}\n</body></html>\n`;

  app.get("/pypi/simple", limit, (_req, reply) => reply.redirect("/pypi/simple/", 301));
  app.get("/pypi/simple/", limit, async (req, reply) => {
    const { user, store } = await who(req, reply);
    const params: unknown[] = [store.id];
    const rows = await ctx.db.query<{ slug: string }>(
      `SELECT DISTINCT a.slug FROM apps a JOIN releases r ON r.app_id = a.id AND r.state IN ('published', 'deprecated')
         JOIN artifacts f ON f.release_id = r.id AND f.file_name ~* '\\.(whl|tar\\.gz|zip)$'
        WHERE a.store_id = $1 AND a.archived_at IS NULL AND ${accessSql(user, params)} AND ${offeredOrOtherSql(user, params)} ORDER BY a.slug`, params);
    return reply.type("text/html; charset=utf-8").header("cache-control", "private, no-cache").send(
      page("Simple index", rows.map((r) => `<a href="${ctx.config.basePath}/pypi/simple/${esc(normalizeProject(r.slug))}/">${esc(r.slug)}</a><br>`).join("\n")));
  });

  app.get<{ Params: { project: string } }>("/pypi/simple/:project", limit, (req, reply) => reply.redirect(`/pypi/simple/${encodeURIComponent(req.params.project)}/`, 301));
  app.get<{ Params: { project: string } }>("/pypi/simple/:project/", limit, async (req, reply) => {
    const { user, store } = await who(req, reply);
    const params: unknown[] = [store.id, normalizeProject(req.params.project)];
    const rows = await ctx.db.query<{ id: string; file_name: string; sha256: string }>(
      `SELECT f.id, f.file_name, f.sha256
         FROM apps a JOIN releases r ON r.app_id = a.id AND r.state IN ('published', 'deprecated')
         JOIN artifacts f ON f.release_id = r.id AND f.file_name ~* '\\.(whl|tar\\.gz|zip)$'
        WHERE a.store_id = $1 AND a.archived_at IS NULL AND regexp_replace(lower(a.slug), '[-_.]+', '-', 'g') = $2 AND ${accessSql(user, params)} AND ${offeredOrOtherSql(user, params)}
        ORDER BY r.created_at, f.file_name`, params);
    if (!rows.length) throw new HttpError(404, "No such project");
    const links = rows.filter((r) => PY_FILE.test(r.file_name)).map((r) =>
      `<a href="${ctx.config.basePath}/download/${r.id}/${encodeURIComponent(r.file_name)}#sha256=${r.sha256}">${esc(r.file_name)}</a><br>`);
    return reply.type("text/html; charset=utf-8").header("cache-control", "private, no-cache").send(
      page(`Links for ${req.params.project}`, `<h1>Links for ${esc(req.params.project)}</h1>\n${links.join("\n")}`));
  });

  /* ---------- shared: the package files a person may use ---------- */

  type Row = { id: string; file_name: string; size: string; sha256: string; storage_key: string; info: unknown; error: string | null };

  async function files(user: CurrentUser | undefined, store: StoreRow, ext: "deb" | "rpm"): Promise<Row[]> {
    const params: unknown[] = [store.id];
    return ctx.db.query<Row>(
      `SELECT f.id, f.file_name, f.size, f.sha256, f.storage_key, m.info, m.error
         FROM apps a JOIN releases r ON r.app_id = a.id AND r.state IN ('published', 'deprecated')
         JOIN artifacts f ON f.release_id = r.id AND f.file_name ~* '\\.${ext}$'
         LEFT JOIN package_meta m ON m.artifact_id = f.id AND m.kind = '${ext}'
        WHERE a.store_id = $1 AND a.archived_at IS NULL AND ${accessSql(user, params)} AND ${offeredOrOtherSql(user, params)} ORDER BY a.slug, r.created_at, f.file_name`, params);
  }

  const details = <T,>(row: Row, kind: "deb" | "rpm", read: (s: import("node:stream").Readable) => Promise<T>) => packageDetails<T>(ctx, row, kind, read);

  /** The name in a pool address is for people reading logs; the id decides what is served. */
  const plain = (n: string) => n.replace(/[^A-Za-z0-9._+~-]/g, "_");
  const sha256hex = (b: Buffer | string) => createHash("sha256").update(b).digest("hex");

  /* ---------- APT: a flat repository at /apt/ ---------- */

  async function packagesFile(user: CurrentUser | undefined, store: StoreRow) {
    const entries: string[] = [];
    const archs = new Set<string>();
    for (const row of await files(user, store, "deb")) {
      const info = await details<DebInfo>(row, "deb", readDeb);
      if (!info) continue;
      archs.add(info.architecture);
      entries.push(`${info.control}\nFilename: pool/${row.id}/${plain(row.file_name)}\nSize: ${row.size}\nSHA256: ${row.sha256}`);
    }
    return { text: entries.length ? `${entries.join("\n\n")}\n` : "", archs: [...archs] };
  }

  const aptAuth = async (req: FastifyRequest, reply: FastifyReply) => who(req, reply);

  app.get("/apt/Packages", limit, async (req, reply) => {
    const { user, store } = await aptAuth(req, reply);
    return reply.type("text/plain; charset=utf-8").header("cache-control", "private, no-cache").send((await packagesFile(user, store)).text);
  });
  app.get("/apt/Packages.gz", limit, async (req, reply) => {
    const { user, store } = await aptAuth(req, reply);
    return reply.type("application/gzip").header("cache-control", "private, no-cache").send(gzipSync((await packagesFile(user, store)).text));
  });
  app.get("/apt/Release", limit, async (req, reply) => {
    const { user, store } = await aptAuth(req, reply);
    const { text, archs } = await packagesFile(user, store);
    const gz = gzipSync(text);
    const line = (b: Buffer | string, n: string) => ` ${sha256hex(b)} ${Buffer.byteLength(b)} ${n}`;
    const release = [
      `Origin: ${store.name}`, `Label: ${store.name}`, "Suite: stable", `Architectures: ${archs.length ? archs.join(" ") : "all"}`,
      `Date: ${new Date().toUTCString().replace("GMT", "UTC")}`, "SHA256:", line(text, "Packages"), line(gz, "Packages.gz"),
    ].join("\n") + "\n";
    return reply.type("text/plain; charset=utf-8").header("cache-control", "private, no-cache").send(release);
  });
  // This repository is not signed, so there is no InRelease. Clients use [trusted=yes] over HTTPS.
  app.get<{ Params: { id: string } }>("/apt/pool/:id/:name", limit, async (req, reply) => { await aptAuth(req, reply); return serveArtifact(ctx, req, reply, req.params.id); });

  /* ---------- RPM / dnf / yum: a repository at /rpm/ ---------- */

  const xml = (v: string | number) => String(v).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  const entry = (d: RpmDep) => `<rpm:entry name="${xml(d.name)}"${d.flags ? ` flags="${d.flags}" epoch="${xml(d.epoch ?? "0")}" ver="${xml(d.ver ?? "")}"${d.rel ? ` rel="${xml(d.rel)}"` : ""}` : ""}/>`;

  async function primary(user: CurrentUser | undefined, store: StoreRow) {
    const out: string[] = [];
    for (const row of await files(user, store, "rpm")) {
      const i = await details<RpmInfo>(row, "rpm", readRpm);
      if (!i) continue;
      out.push(`<package type="rpm"><name>${xml(i.name)}</name><arch>${xml(i.arch)}</arch><version epoch="${xml(i.epoch)}" ver="${xml(i.version)}" rel="${xml(i.release)}"/>
<checksum type="sha256" pkgid="YES">${row.sha256}</checksum><summary>${xml(i.summary)}</summary><description>${xml(i.description)}</description><packager>${xml(i.packager)}</packager><url>${xml(i.url)}</url>
<time file="${Math.floor(Date.now() / 1000)}" build="${i.buildTime}"/><size package="${row.size}" installed="${i.installedSize}" archive="${i.archiveSize}"/>
<location href="pool/${row.id}/${plain(row.file_name)}"/>
<format><rpm:license>${xml(i.license)}</rpm:license><rpm:vendor>${xml(i.vendor)}</rpm:vendor><rpm:group>${xml(i.group)}</rpm:group><rpm:buildhost>${xml(i.buildHost)}</rpm:buildhost><rpm:sourcerpm>${xml(i.sourceRpm)}</rpm:sourcerpm><rpm:header-range start="${i.headerStart}" end="${i.headerEnd}"/>
<rpm:provides>${i.provides.map(entry).join("")}</rpm:provides><rpm:requires>${i.requires.map(entry).join("")}</rpm:requires></format></package>`);
    }
    const raw = Buffer.from(`<?xml version="1.0" encoding="UTF-8"?>\n<metadata xmlns="http://linux.duke.edu/metadata/common" xmlns:rpm="http://linux.duke.edu/metadata/rpm" packages="${out.length}">\n${out.join("\n")}\n</metadata>\n`);
    return { raw, gz: gzipSync(raw) };
  }

  app.get("/rpm/repodata/repomd.xml", limit, async (req, reply) => {
    const { user, store } = await who(req, reply);
    const { raw, gz } = await primary(user, store);
    const ts = Math.floor(Date.now() / 1000);
    const name = `${sha256hex(gz)}-primary.xml.gz`;
    return reply.type("application/xml").header("cache-control", "private, no-cache").send(
      `<?xml version="1.0" encoding="UTF-8"?>\n<repomd xmlns="http://linux.duke.edu/metadata/repo" xmlns:rpm="http://linux.duke.edu/metadata/rpm">\n<revision>${ts}</revision>\n<data type="primary"><checksum type="sha256">${sha256hex(gz)}</checksum><open-checksum type="sha256">${sha256hex(raw)}</open-checksum><location href="repodata/${name}"/><timestamp>${ts}</timestamp><size>${gz.length}</size><open-size>${raw.length}</open-size></data>\n</repomd>\n`);
  });
  // The file name carries its checksum, so a client that fetched the index a moment ago and the files changed since gets a clean "not found".
  app.get<{ Params: { file: string } }>("/rpm/repodata/:file", limit, async (req, reply) => {
    const { user, store } = await who(req, reply);
    const m = /^([0-9a-f]{64})-primary\.xml\.gz$/.exec(req.params.file);
    if (!m) throw new HttpError(404, "Not found");
    const { gz } = await primary(user, store);
    if (sha256hex(gz) !== m[1]) throw new HttpError(404, "The repository changed. Run the command again.");
    return reply.type("application/gzip").header("cache-control", "private, no-cache").send(gz);
  });
  app.get<{ Params: { id: string } }>("/rpm/pool/:id/:name", limit, async (req, reply) => { await who(req, reply); return serveArtifact(ctx, req, reply, req.params.id); });
}
