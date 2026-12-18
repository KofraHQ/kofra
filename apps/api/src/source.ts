import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { mkdtemp, open, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { Readable } from "node:stream";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { Db } from "./db.js";
import { type Ctx, type CurrentUser, HttpError, can, requireUser } from "./http.js";
import { outboundUrl } from "./outbound.js";
import { FileTooLargeError, type StoredFile } from "./storage.js";
import { policyOf } from "./store.js";
import { listZip, writeZip } from "./zip.js";
import { trimChar, trimEndChar } from "./text.js";

/*
 * Source code with each release.
 *
 * A publisher attaches the source three ways:
 *   - GitLab: they sign in to the company's GitLab once (OAuth, read-only), pick a project and a branch, tag or
 *     commit. An admin can also give Kofra a read-only service account token, used for people who haven't signed in
 *     (and for releases from CI).
 *   - SVN: a path in the company's SVN server at a revision, read with a read-only service account or with the
 *     publisher's own SVN user name and password. The server needs the `svn` command installed.
 *   - A zip upload, when the app isn't in source control.
 *
 * Whatever the way in, Kofra keeps a zip of the code exactly as it was at that commit or revision: the snapshot.
 * The scanner reads the snapshot, and reviewers can download it.
 *
 * Every token and password here is sealed with the server's key (secrets.ts) before it's stored, and none is ever
 * sent back to a browser.
 */

/* ---------------- settings ---------------- */

export interface GitlabSettings {
  baseUrl: string;
  /** The OAuth application an admin registered in GitLab (Admin Area > Applications), for people to sign in. */
  clientId?: string;
  clientSecretSealed?: string;
  /** A read-only service account's token (read_api), used when someone hasn't signed in, and for CI. */
  serviceTokenSealed?: string;
}

export interface SvnSettings {
  baseUrl: string;
  username?: string;
  passwordSealed?: string;
  /** Whether publishers may use their own SVN user name and password instead of the service account. */
  allowPersonal: boolean;
}

export interface SourceSettings {
  /** Every release must come with its source code. */
  requireSource: boolean;
  /** Publishers may upload a zip when their app isn't in source control. */
  allowZip: boolean;
  gitlab?: GitlabSettings;
  svn?: SvnSettings;
}

export function sourceSettingsOf(settings: Record<string, unknown> | undefined): SourceSettings {
  const s = (settings?.source ?? {}) as Partial<SourceSettings>;
  return { requireSource: !!s.requireSource, allowZip: s.allowZip !== false, gitlab: s.gitlab?.baseUrl ? s.gitlab : undefined, svn: s.svn?.baseUrl ? s.svn : undefined };
}

const cleanBase = (u: string) => trimEndChar(u.trim(), "/");
const HttpUrl = z.string().trim().max(500).regex(/^https?:\/\/[^\s/]+[^\s]*$/i, "Enter an address starting with https://");
/** An omitted secret keeps the saved one; an empty string removes it. */
const Secret = z.string().max(4000).optional();

const SourceBody = z.object({
  requireSource: z.boolean().default(false),
  allowZip: z.boolean().default(true),
  gitlab: z.object({ baseUrl: HttpUrl, clientId: z.string().trim().max(200).default(""), clientSecret: Secret, serviceToken: Secret }).nullable().default(null),
  svn: z.object({
    baseUrl: z.string().trim().max(500).regex(/^(https?|svn):\/\/[^\s/]+[^\s]*$/i, "Enter an address starting with https:// or svn://"),
    username: z.string().trim().max(200).default(""),
    password: Secret,
    allowPersonal: z.boolean().default(true),
  }).nullable().default(null),
});

/* ---------------- what a release carries ---------------- */

export type SourceKind = "gitlab" | "svn" | "zip";

/** What the publisher sent with a release: which way, and what they picked. */
export interface SourceRequest {
  kind: SourceKind;
  /** gitlab: the project's id. */
  project?: string;
  /** gitlab: a branch, tag or commit. */
  ref?: string;
  /** svn: a path under the SVN address, or a full address under it. */
  path?: string;
  /** svn: a revision number, or empty for the latest. */
  revision?: string;
  /** zip: the uploaded file, already stored. */
  archive?: StoredFile & { fileName: string };
}

/** A snapshot ready to be saved: the code at an exact commit or revision, stored as a zip. */
export interface FetchedSource {
  kind: SourceKind;
  repo: string;
  repoId: string | null;
  ref: string | null;
  revision: string | null;
  file: StoredFile;
}

/** Reads the source fields a release form or CI call sends. Undefined when none was sent. */
export function sourceRequestOf(fields: Record<string, string>, archive?: StoredFile & { fileName: string }): SourceRequest | undefined {
  const kind = (fields.sourceKind ?? (archive ? "zip" : "")).trim();
  if (!kind) return undefined;
  if (!["gitlab", "svn", "zip"].includes(kind)) throw new HttpError(422, "Source code: choose GitLab, SVN or a zip file");
  return { kind: kind as SourceKind, project: fields.sourceProject?.trim(), ref: fields.sourceRef?.trim(), path: fields.sourcePath?.trim(), revision: fields.sourceRevision?.trim(), archive };
}

/** Takes the snapshot: asks GitLab or SVN for the code at the exact commit or revision, or checks the uploaded zip. */
export async function fetchSource(ctx: Ctx, user: CurrentUser, req: SourceRequest): Promise<FetchedSource> {
  const store = (await ctx.store())!;
  const settings = sourceSettingsOf(store.settings);
  const max = policyOf(store).maxUploadBytes;
  if (req.kind === "zip") {
    if (!settings.allowZip) throw new HttpError(422, "This store doesn't take source code as a zip. Pick it from GitLab or SVN.");
    if (!req.archive) throw new HttpError(422, "Source code: attach the zip");
    if (!/\.zip$/i.test(req.archive.fileName)) throw new HttpError(422, "Source code: upload a .zip file");
    const { stream } = await ctx.storage.open(req.archive.key);
    const buf = await streamToBuffer(stream, max);
    let entries;
    try { entries = listZip(buf); } catch (err) { throw new HttpError(422, `Source code: ${(err as Error).message}`); }
    if (![...entries.keys()].some((n) => !n.endsWith("/"))) throw new HttpError(422, "Source code: the zip is empty");
    return { kind: "zip", repo: req.archive.fileName, repoId: null, ref: null, revision: req.archive.sha256.slice(0, 12), file: req.archive };
  }
  if (req.kind === "gitlab") {
    const gl = await gitlabFor(ctx, settings, user);
    if (!req.project || !/^\d+$/.test(req.project)) throw new HttpError(422, "Source code: pick a GitLab project");
    if (!req.ref) throw new HttpError(422, "Source code: pick a branch, tag or commit");
    const project = await gl.get<{ id: number; path_with_namespace: string }>(`/projects/${req.project}`);
    const commit = await gl.get<{ id: string }>(`/projects/${project.id}/repository/commits/${encodeURIComponent(req.ref)}`)
      .catch((err) => { if (err instanceof HttpError && err.status === 404) throw new HttpError(422, `Source code: ${req.ref} isn't a branch, tag or commit in ${project.path_with_namespace}`); throw err; });
    const res = await gl.raw(`/projects/${project.id}/repository/archive.zip?sha=${commit.id}`);
    const file = await putStream(ctx, Readable.fromWeb(res.body as never), max);
    return { kind: "gitlab", repo: project.path_with_namespace, repoId: String(project.id), ref: req.ref, revision: commit.id, file };
  }
  const svn = await svnFor(ctx, settings, user);
  const url = svnUrl(settings.svn!, req.path ?? "");
  const wanted = (req.revision ?? "").trim() || "HEAD";
  if (!/^(HEAD|\d{1,12})$/i.test(wanted)) throw new HttpError(422, "Source code: the SVN revision is a number, or leave it empty for the latest");
  const rev = await svn.revision(url, wanted);
  const zip = await svn.exportZip(url, rev, max);
  const file = await putStream(ctx, Readable.from(zip), max);
  return { kind: "svn", repo: url, repoId: null, ref: wanted.toUpperCase() === "HEAD" ? "HEAD" : wanted, revision: rev, file };
}

export async function saveSnapshot(db: Db, storeId: string, releaseId: string, userId: string, s: FetchedSource): Promise<string> {
  const row = await db.one<{ id: string }>(
    `INSERT INTO source_snapshots (store_id, release_id, kind, repo, repo_id, ref, revision, storage_key, size, sha256, created_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) RETURNING id`,
    [storeId, releaseId, s.kind, s.repo, s.repoId, s.ref, s.revision, s.file.key, s.file.size, s.file.sha256, userId],
  );
  return row!.id;
}

/** A snapshot as people see it. */
export interface SnapshotView { id: string; kind: SourceKind; repo: string; ref: string | null; revision: string | null; size: number; sha256: string; createdAt: string }

export async function latestSnapshot(db: Db, releaseId: string): Promise<SnapshotView | undefined> {
  return db.one<SnapshotView>(
    `SELECT id, kind, repo, ref, revision, size, sha256, created_at AS "createdAt" FROM source_snapshots WHERE release_id = $1 ORDER BY created_at DESC LIMIT 1`,
    [releaseId],
  );
}

async function streamToBuffer(stream: Readable, max: number): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let n = 0;
  for await (const c of stream) {
    n += (c as Buffer).length;
    if (n > max) throw new HttpError(413, `Source code can be at most ${Math.round(max / 1024 ** 2)} MB`);
    chunks.push(c as Buffer);
  }
  return Buffer.concat(chunks);
}

async function putStream(ctx: Ctx, stream: Readable, max: number): Promise<StoredFile> {
  try { return await ctx.storage.put(stream, max); } catch (err) {
    if (err instanceof FileTooLargeError) throw new HttpError(413, `Source code can be at most ${Math.round(max / 1024 ** 2)} MB`);
    throw err;
  }
}

/* ---------------- GitLab ---------------- */

interface GitlabClient {
  base: string;
  /** Whose access is used: the person's own sign-in, or the service account. */
  as: "user" | "service";
  get<T>(path: string): Promise<T>;
  raw(path: string): Promise<Response>;
}

function gitlabClient(ctx: Ctx, baseUrl: string, token: string, as: "user" | "service"): GitlabClient {
  const doFetch = ctx.fetch ?? fetch;
  const base = outboundUrl(baseUrl, "GitLab");
  const raw = async (path: string) => {
    let res: Response;
    try {
      res = await doFetch(`${base}/api/v4${path}`, { headers: { authorization: `Bearer ${token}`, accept: "application/json" }, signal: AbortSignal.timeout(120_000) });
    } catch (err) {
      throw new HttpError(502, `Kofra couldn't reach GitLab at ${base}: ${String((err as Error).message ?? err).slice(0, 200)}`);
    }
    if (res.status === 401) throw new HttpError(as === "user" ? 409 : 502, as === "user" ? "Your GitLab sign-in has expired. Connect GitLab again." : "GitLab refused the service account token. An admin needs to replace it.", { reconnect: as === "user" });
    if (res.status === 404) throw new HttpError(404, "GitLab says that doesn't exist, or you can't see it");
    if (res.status === 403) throw new HttpError(403, "GitLab says you don't have access to that project");
    if (!res.ok) throw new HttpError(502, `GitLab answered ${res.status}`);
    return res;
  };
  return { base, as, raw, get: async <T>(path: string) => (await (await raw(path)).json()) as T };
}

/** GitLab with the person's own sign-in when they have one, otherwise the service account. */
async function gitlabFor(ctx: Ctx, settings: SourceSettings, user: CurrentUser): Promise<GitlabClient> {
  const gl = settings.gitlab;
  if (!gl) throw new HttpError(422, "GitLab isn't connected to this store. Ask an admin to set it up in the console.");
  const base = cleanBase(gl.baseUrl);
  const mine = await userToken(ctx, gl, user);
  if (mine) return gitlabClient(ctx, base, mine, "user");
  const service = gl.serviceTokenSealed ? ctx.secrets.decrypt(gl.serviceTokenSealed) : undefined;
  if (service) return gitlabClient(ctx, base, service, "service");
  throw new HttpError(409, "Connect your GitLab account first", { connect: true });
}

/** The person's GitLab access token, refreshed when it has expired. */
async function userToken(ctx: Ctx, gl: GitlabSettings, user: CurrentUser): Promise<string | undefined> {
  const row = await ctx.db.one<{ id: string; secret_sealed: string; refresh_sealed: string | null; expires_at: string | null }>(
    "SELECT id, secret_sealed, refresh_sealed, expires_at FROM scm_connections WHERE user_id = $1 AND provider = 'gitlab'", [user.id]);
  if (!row) return undefined;
  const token = ctx.secrets.decrypt(row.secret_sealed);
  const fresh = !row.expires_at || new Date(row.expires_at).getTime() > Date.now() + 60_000;
  if (token && fresh) return token;
  const refresh = row.refresh_sealed ? ctx.secrets.decrypt(row.refresh_sealed) : undefined;
  const secret = gl.clientSecretSealed ? ctx.secrets.decrypt(gl.clientSecretSealed) : undefined;
  if (!refresh || !gl.clientId || !secret || !ctx.config.publicUrl) return undefined;
  const t = await tokenRequest(ctx, gl, { grant_type: "refresh_token", refresh_token: refresh, client_id: gl.clientId, client_secret: secret, redirect_uri: gitlabRedirect(ctx) }).catch(() => undefined);
  if (!t) {
    await ctx.db.query("DELETE FROM scm_connections WHERE id = $1", [row.id]);
    return undefined;
  }
  await ctx.db.query("UPDATE scm_connections SET secret_sealed = $2, refresh_sealed = $3, expires_at = $4, updated_at = now() WHERE id = $1",
    [row.id, ctx.secrets.encrypt(t.access_token), t.refresh_token ? ctx.secrets.encrypt(t.refresh_token) : row.refresh_sealed, t.expires_in ? new Date(Date.now() + t.expires_in * 1000) : null]);
  return t.access_token;
}

async function tokenRequest(ctx: Ctx, gl: GitlabSettings, body: Record<string, string>) {
  const res = await (ctx.fetch ?? fetch)(`${outboundUrl(gl.baseUrl, "GitLab")}/oauth/token`, {
    method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" }, body: new URLSearchParams(body), signal: AbortSignal.timeout(30_000),
  });
  if (!res.ok) throw new Error(`GitLab token request failed (${res.status})`);
  const t = (await res.json()) as { access_token?: string; refresh_token?: string; expires_in?: number };
  if (!t.access_token) throw new Error("GitLab sent no access token");
  return t as { access_token: string; refresh_token?: string; expires_in?: number };
}

const gitlabRedirect = (ctx: Ctx) => `${ctx.config.publicUrl}/api/v1/scm/gitlab/callback`;
const GITLAB_COOKIE = "kofra_gitlab";
const GITLAB_SCOPES = "read_api";
const b64 = (b: Buffer) => b.toString("base64url");
const safeNext = (n: unknown) => (typeof n === "string" && n.startsWith("/") && !n.startsWith("//") && !n.startsWith("/\\") ? n : "/my-apps");

/* ---------------- SVN ---------------- */

/** The address to read: a path under the SVN address, or a full address that starts with it. Nothing else. */
export function svnUrl(svn: SvnSettings, path: string): string {
  const base = cleanBase(svn.baseUrl);
  const p = path.trim();
  const url = /^(https?|svn):\/\//i.test(p) ? cleanBase(p) : p ? `${base}/${trimChar(p, "/")}` : base;
  if (url !== base && !url.startsWith(`${base}/`)) throw new HttpError(422, `Source code: the SVN path must be inside ${base}`);
  if (/(^|\/)\.\.(\/|$)|[\s@]/.test(url.slice(base.length))) throw new HttpError(422, "Source code: that SVN path isn't valid");
  return url;
}

interface SvnClient {
  revision(url: string, rev: string): Promise<string>;
  exportZip(url: string, rev: string, max: number): Promise<Buffer>;
  info(url: string): Promise<{ revision: string; root: string }>;
}

async function svnFor(ctx: Ctx, settings: SourceSettings, user: CurrentUser): Promise<SvnClient> {
  const svn = settings.svn;
  if (!svn) throw new HttpError(422, "SVN isn't connected to this store. Ask an admin to set it up in the console.");
  if (svn.allowPersonal) {
    const mine = await ctx.db.one<{ username: string; secret_sealed: string }>("SELECT username, secret_sealed FROM scm_connections WHERE user_id = $1 AND provider = 'svn'", [user.id]);
    const pw = mine && ctx.secrets.decrypt(mine.secret_sealed);
    if (mine && pw) return svnClient({ username: mine.username, password: pw });
  }
  const pw = svn.passwordSealed ? ctx.secrets.decrypt(svn.passwordSealed) : undefined;
  if (svn.username && pw) return svnClient({ username: svn.username, password: pw });
  if (svn.username || svn.passwordSealed) throw new HttpError(502, "The SVN service account isn't complete. An admin needs to check it.");
  if (svn.allowPersonal) throw new HttpError(409, "Add your SVN user name and password first", { svnCredentials: true });
  return svnClient(undefined);
}

export function svnClient(cred: { username: string; password: string } | undefined, command = process.env.KOFRA_SVN_COMMAND || "svn"): SvnClient {
  const auth = cred ? ["--username", cred.username, "--password-from-stdin"] : [];
  const run = (args: string[], cwd?: string) => new Promise<string>((resolve, reject) => {
    const p = spawn(command, ["--non-interactive", "--no-auth-cache", ...auth, ...args], { cwd, stdio: ["pipe", "pipe", "pipe"], env: { ...process.env, LC_ALL: "C" } });
    let out = "", err = "";
    const timer = setTimeout(() => p.kill("SIGKILL"), 15 * 60_000);
    p.stdout.on("data", (d) => { if (out.length < 1_000_000) out += d; });
    p.stderr.on("data", (d) => { if (err.length < 20_000) err += d; });
    p.on("error", (e) => { clearTimeout(timer); reject(new HttpError(502, (e as NodeJS.ErrnoException).code === "ENOENT" ? "The svn command isn't installed on the Kofra server" : `svn failed: ${e.message}`)); });
    p.on("close", (code) => {
      clearTimeout(timer);
      if (code === 0) return resolve(out);
      const msg = err.trim().split("\n").filter((l) => l.startsWith("svn: E")).pop() ?? err.trim().split("\n").pop() ?? "";
      if (/E170001|E215004|[Aa]uthori[sz]ation failed/.test(err)) return reject(new HttpError(cred ? 403 : 502, "SVN refused the user name or password"));
      if (/E170000|E160013|E195012|non-existent|path not found/i.test(err)) return reject(new HttpError(422, "Source code: SVN says that path or revision doesn't exist"));
      reject(new HttpError(502, `SVN: ${msg.replace(/^svn: E\d+: /, "").slice(0, 300) || `exited with ${code}`}`));
    });
    p.stdin.end(cred ? `${cred.password}\n` : "");
  });
  const info = async (url: string) => {
    const xml = await run(["info", "--xml", url]);
    const revision = /<commit\s+revision="(\d+)"/.exec(xml)?.[1] ?? /<entry[^>]*revision="(\d+)"/.exec(xml)?.[1];
    if (!revision) throw new HttpError(502, "SVN sent an answer Kofra couldn't read");
    return { revision, root: /<root>([^<]+)<\/root>/.exec(xml)?.[1] ?? url };
  };
  return {
    info,
    // The last revision that changed this path, at or before the one asked for, so the snapshot names a real change.
    revision: async (url, rev) => (await info(`${url}@${rev.toUpperCase()}`)).revision,
    exportZip: async (url, rev, max) => {
      const dir = await mkdtemp(join(tmpdir(), "kofra-svn-"));
      try {
        const target = join(dir, "src");
        await run(["export", "--quiet", "--ignore-externals", `${url}@${rev}`, target]);
        const files: Array<{ name: string; data: Buffer }> = [];
        let total = 0;
        const walk = async (d: string) => {
          for (const e of await readdir(d, { withFileTypes: true })) {
            const p = join(d, e.name);
            if (e.isDirectory()) await walk(p);
            else if (e.isFile()) {
              // Size and contents come from one open file, so the size checked is the size read.
              const fh = await open(p, "r");
              try {
                total += (await fh.stat()).size;
                if (total > max) throw new HttpError(413, `Source code can be at most ${Math.round(max / 1024 ** 2)} MB`);
                files.push({ name: relative(target, p).split("\\").join("/"), data: await fh.readFile() });
              } finally {
                await fh.close();
              }
            }
          }
        };
        await walk(target);
        if (!files.length) throw new HttpError(422, "Source code: that SVN path has no files");
        return writeZip(files.sort((a, b) => a.name.localeCompare(b.name)));
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    },
  };
}

/* ---------------- routes ---------------- */

/** Who may see a release's source: its publisher, the app's managers, reviewers, and the people approving it. */
export async function canSeeSource(db: Db, u: CurrentUser, releaseId: string): Promise<boolean> {
  if (u.role === "admin" || can(u, "apps.manage") || can(u, "releases.review")) return true;
  const r = await db.one<{ owner_id: string | null; created_by: string | null }>(
    "SELECT a.owner_id, r.created_by FROM releases r JOIN apps a ON a.id = r.app_id WHERE r.id = $1 AND r.store_id = $2", [releaseId, u.storeId]);
  if (r && (r.owner_id === u.id || r.created_by === u.id)) return true;
  const { isApprover } = await import("./approvals.js");
  return isApprover(db, u);
}

export function sourceRoutes(app: FastifyInstance, ctx: Ctx) {
  const settings = async () => sourceSettingsOf((await ctx.store())!.settings);
  const save = async (key: string, value: unknown) => {
    const store = (await ctx.store())!;
    await ctx.db.query("UPDATE stores SET settings = $2 WHERE id = $1", [store.id, { ...store.settings, [key]: value }]);
    ctx.invalidateStore();
  };
  const seal = (next: string | undefined, previous: string | undefined) => (next === undefined ? previous : next ? ctx.secrets.encrypt(next) : undefined);

  /* --- admin: GitLab and SVN connections --- */

  const adminView = (s: SourceSettings) => ({
    requireSource: s.requireSource,
    allowZip: s.allowZip,
    gitlab: s.gitlab ? { baseUrl: s.gitlab.baseUrl, clientId: s.gitlab.clientId ?? "", hasClientSecret: !!s.gitlab.clientSecretSealed, hasServiceToken: !!s.gitlab.serviceTokenSealed } : null,
    svn: s.svn ? { baseUrl: s.svn.baseUrl, username: s.svn.username ?? "", hasPassword: !!s.svn.passwordSealed, allowPersonal: s.svn.allowPersonal } : null,
    redirectUri: ctx.config.publicUrl ? gitlabRedirect(ctx) : null,
  });

  app.get("/api/v1/admin/source", async (req) => {
    requireUser(req, "admin");
    return adminView(await settings());
  });

  app.put("/api/v1/admin/source", async (req) => {
    const u = requireUser(req, "admin");
    const body = SourceBody.parse(req.body);
    const prev = await settings();
    const next: SourceSettings = {
      requireSource: body.requireSource,
      allowZip: body.allowZip,
      gitlab: body.gitlab ? {
        baseUrl: outboundUrl(body.gitlab.baseUrl, "GitLab"),
        clientId: body.gitlab.clientId || undefined,
        clientSecretSealed: body.gitlab.clientId ? seal(body.gitlab.clientSecret, prev.gitlab?.clientSecretSealed) : undefined,
        serviceTokenSealed: seal(body.gitlab.serviceToken, prev.gitlab?.serviceTokenSealed),
      } : undefined,
      svn: body.svn ? {
        baseUrl: cleanBase(body.svn.baseUrl),
        username: body.svn.username || undefined,
        passwordSealed: body.svn.username ? seal(body.svn.password, prev.svn?.passwordSealed) : undefined,
        allowPersonal: body.svn.allowPersonal,
      } : undefined,
    };
    if (next.gitlab && !next.gitlab.clientId && !next.gitlab.serviceTokenSealed) throw new HttpError(422, "GitLab: add the sign-in application's ID and secret, a service account token, or both");
    if (next.gitlab?.clientId && !next.gitlab.clientSecretSealed) throw new HttpError(422, "GitLab: add the sign-in application's secret");
    if (!next.allowZip && !next.gitlab && !next.svn && next.requireSource) throw new HttpError(422, "Connect GitLab or SVN, or allow zip uploads, before asking for source code with every release");
    await save("source", next);
    await ctx.db.query(
      "INSERT INTO audit_events (store_id, actor_id, source, action, target, details, hash) VALUES ($1, $2, 'web', 'settings.source', 'source', $3, md5('source' || now()::text))",
      [u.storeId, u.id, { requireSource: next.requireSource, allowZip: next.allowZip, gitlab: next.gitlab?.baseUrl ?? null, svn: next.svn?.baseUrl ?? null }],
    );
    return adminView(next);
  });

  /** Checks the saved GitLab connection: that GitLab answers, and that the service token works when one is saved. */
  app.post("/api/v1/admin/source/gitlab/test", async (req) => {
    requireUser(req, "admin");
    const gitlab = (await settings()).gitlab;
    if (!gitlab) throw new HttpError(409, "Save the GitLab settings first, then test them");
    const base = outboundUrl(gitlab.baseUrl, "GitLab");
    const token = gitlab.serviceTokenSealed ? ctx.secrets.decrypt(gitlab.serviceTokenSealed) : undefined;
    if (token) {
      const gl = gitlabClient(ctx, base, token, "service");
      const v = await gl.get<{ version?: string }>("/version");
      const me = await gl.get<{ username?: string }>("/user").catch(() => ({ username: undefined }));
      return { ok: true, version: v.version ?? null, serviceAccount: me.username ?? null };
    }
    let res: Response;
    try { res = await (ctx.fetch ?? fetch)(`${base}/api/v4/projects?per_page=1`, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(20_000) }); }
    catch (err) { throw new HttpError(502, `Kofra couldn't reach GitLab at ${base}: ${String((err as Error).message).slice(0, 200)}`); }
    if (!res.ok && res.status !== 401 && res.status !== 403) throw new HttpError(502, `GitLab answered ${res.status}`);
    return { ok: true, version: null, serviceAccount: null };
  });

  app.post("/api/v1/admin/source/svn/test", async (req) => {
    requireUser(req, "admin");
    const body = z.object({ baseUrl: z.string().trim().max(500), username: z.string().trim().max(200).default(""), password: Secret }).parse(req.body);
    const prev = (await settings()).svn;
    const pw = body.password || (prev?.passwordSealed && prev.username === body.username ? ctx.secrets.decrypt(prev.passwordSealed) : undefined);
    const info = await svnClient(body.username && pw ? { username: body.username, password: pw } : undefined).info(cleanBase(body.baseUrl));
    return { ok: true, revision: info.revision, root: info.root };
  });

  /* --- publishers: what they can use --- */

  app.get("/api/v1/source/options", async (req) => {
    const u = requireUser(req, "publisher");
    const s = await settings();
    const conns = await ctx.db.query<{ provider: string; username: string | null }>("SELECT provider, username FROM scm_connections WHERE user_id = $1", [u.id]);
    const gl = conns.find((c) => c.provider === "gitlab");
    const sv = conns.find((c) => c.provider === "svn");
    const { scannerSummary } = await import("./scan.js");
    return {
      required: s.requireSource,
      zip: s.allowZip,
      gitlab: s.gitlab ? {
        baseUrl: s.gitlab.baseUrl,
        canSignIn: !!s.gitlab.clientId && !!ctx.config.publicUrl,
        connected: !!gl, username: gl?.username ?? null,
        service: !!s.gitlab.serviceTokenSealed,
      } : null,
      svn: s.svn ? { baseUrl: s.svn.baseUrl, allowPersonal: s.svn.allowPersonal, service: !!(s.svn.username && s.svn.passwordSealed), personal: sv ? { username: sv.username } : null } : null,
      scanning: await scannerSummary(ctx),
    };
  });

  /* --- GitLab sign-in --- */

  app.get<{ Querystring: { next?: string } }>("/api/v1/scm/gitlab/connect", async (req, reply) => {
    const u = requireUser(req, "publisher");
    if (u.via === "token") throw new HttpError(403, "Sign in to connect GitLab");
    const gl = (await settings()).gitlab;
    if (!gl?.clientId || !gl.clientSecretSealed) throw new HttpError(422, "GitLab sign-in isn't set up. Ask an admin.");
    if (!ctx.config.publicUrl) throw new HttpError(503, "GitLab sign-in needs the store's public address", "Set KOFRA_PUBLIC_URL to the address people use.");
    const a = { state: b64(randomBytes(16)), verifier: b64(randomBytes(32)), next: safeNext(req.query.next), user: u.id, exp: Date.now() + 10 * 60_000 };
    reply.setCookie(GITLAB_COOKIE, ctx.secrets.encrypt(JSON.stringify(a)), { path: `${ctx.config.basePath}/api/v1/scm/gitlab`, httpOnly: true, sameSite: "lax", secure: ctx.config.publicUrl.startsWith("https://"), maxAge: 600 });
    const url = new URL(`${cleanBase(gl.baseUrl)}/oauth/authorize`);
    url.search = new URLSearchParams({
      client_id: gl.clientId, redirect_uri: gitlabRedirect(ctx), response_type: "code", scope: GITLAB_SCOPES, state: a.state,
      code_challenge: b64(createHash("sha256").update(a.verifier).digest()), code_challenge_method: "S256",
    }).toString();
    return reply.redirect(url.toString());
  });

  app.get<{ Querystring: { code?: string; state?: string; error?: string } }>("/api/v1/scm/gitlab/callback", async (req, reply) => {
    const u = requireUser(req, "publisher");
    let a: { state: string; verifier: string; next: string; user: string; exp: number } | undefined;
    try { a = JSON.parse(ctx.secrets.decrypt(req.cookies?.[GITLAB_COOKIE] ?? "") ?? ""); } catch { a = undefined; }
    reply.clearCookie(GITLAB_COOKIE, { path: `${ctx.config.basePath}/api/v1/scm/gitlab` });
    const back = (outcome: string) => reply.redirect(`${a?.next ?? "/my-apps"}${(a?.next ?? "").includes("?") ? "&" : "?"}gitlab=${outcome}`);
    if (!a || a.exp < Date.now() || a.user !== u.id || req.query.state !== a.state) return back("expired");
    if (req.query.error || !req.query.code) return back(req.query.error === "access_denied" ? "denied" : "failed");
    const gl = (await settings()).gitlab;
    const secret = gl?.clientSecretSealed && ctx.secrets.decrypt(gl.clientSecretSealed);
    if (!gl?.clientId || !secret) return back("failed");
    try {
      const t = await tokenRequest(ctx, gl, { grant_type: "authorization_code", code: req.query.code, client_id: gl.clientId, client_secret: secret, redirect_uri: gitlabRedirect(ctx), code_verifier: a.verifier });
      const me = await gitlabClient(ctx, cleanBase(gl.baseUrl), t.access_token, "user").get<{ username: string }>("/user");
      await ctx.db.query(
        `INSERT INTO scm_connections (store_id, user_id, provider, username, secret_sealed, refresh_sealed, expires_at)
         VALUES ($1, $2, 'gitlab', $3, $4, $5, $6)
         ON CONFLICT (user_id, provider) DO UPDATE SET username = $3, secret_sealed = $4, refresh_sealed = $5, expires_at = $6, updated_at = now()`,
        [u.storeId, u.id, me.username, ctx.secrets.encrypt(t.access_token), t.refresh_token ? ctx.secrets.encrypt(t.refresh_token) : null, t.expires_in ? new Date(Date.now() + t.expires_in * 1000) : null],
      );
      return back("connected");
    } catch (err) {
      req.log.warn({ err: String(err) }, "GitLab sign-in failed");
      return back("failed");
    }
  });

  app.delete("/api/v1/scm/gitlab", async (req) => {
    const u = requireUser(req, "publisher");
    await ctx.db.query("DELETE FROM scm_connections WHERE user_id = $1 AND provider = 'gitlab'", [u.id]);
    return { ok: true };
  });

  /* --- GitLab: pick a project, then a branch, tag or commit --- */

  app.get<{ Querystring: { search?: string } }>("/api/v1/scm/gitlab/projects", async (req) => {
    const u = requireUser(req, "publisher");
    const gl = await gitlabFor(ctx, await settings(), u);
    const q = new URLSearchParams({ membership: "true", simple: "true", per_page: "30", order_by: "last_activity_at", archived: "false" });
    if (req.query.search?.trim()) q.set("search", req.query.search.trim().slice(0, 100));
    const items = await gl.get<Array<{ id: number; path_with_namespace: string; name: string; default_branch?: string; last_activity_at?: string; web_url?: string }>>(`/projects?${q}`);
    return { as: gl.as, items: items.map((p) => ({ id: p.id, path: p.path_with_namespace, name: p.name, defaultBranch: p.default_branch ?? null, lastActivity: p.last_activity_at ?? null })) };
  });

  app.get<{ Params: { id: string } }>("/api/v1/scm/gitlab/projects/:id/refs", async (req) => {
    const u = requireUser(req, "publisher");
    if (!/^\d+$/.test(req.params.id)) throw new HttpError(404, "Project not found");
    const gl = await gitlabFor(ctx, await settings(), u);
    const [project, branches, tags] = await Promise.all([
      gl.get<{ default_branch?: string }>(`/projects/${req.params.id}`),
      gl.get<Array<{ name: string; commit: { id: string; title?: string; committed_date?: string } }>>(`/projects/${req.params.id}/repository/branches?per_page=50`),
      gl.get<Array<{ name: string; commit: { id: string; title?: string; committed_date?: string } }>>(`/projects/${req.params.id}/repository/tags?per_page=30&order_by=updated`),
    ]);
    const ref = (r: { name: string; commit: { id: string; title?: string; committed_date?: string } }) => ({ name: r.name, commit: r.commit.id, title: r.commit.title ?? "", date: r.commit.committed_date ?? null });
    return { defaultBranch: project.default_branch ?? null, branches: branches.map(ref), tags: tags.map(ref) };
  });

  app.get<{ Params: { id: string }; Querystring: { ref?: string } }>("/api/v1/scm/gitlab/projects/:id/commits", async (req) => {
    const u = requireUser(req, "publisher");
    if (!/^\d+$/.test(req.params.id)) throw new HttpError(404, "Project not found");
    const gl = await gitlabFor(ctx, await settings(), u);
    const q = new URLSearchParams({ per_page: "20" });
    if (req.query.ref) q.set("ref_name", req.query.ref.slice(0, 200));
    const items = await gl.get<Array<{ id: string; short_id: string; title: string; author_name: string; committed_date: string }>>(`/projects/${req.params.id}/repository/commits?${q}`);
    return { items: items.map((c) => ({ id: c.id, shortId: c.short_id, title: c.title, author: c.author_name, date: c.committed_date })) };
  });

  /* --- SVN: the publisher's own credentials, and checking a path --- */

  app.put("/api/v1/scm/svn/credentials", async (req) => {
    const u = requireUser(req, "publisher");
    const s = await settings();
    if (!s.svn?.allowPersonal) throw new HttpError(422, "This store uses its own SVN account");
    const body = z.object({ username: z.string().trim().min(1).max(200), password: z.string().min(1).max(1000) }).parse(req.body);
    // Checked before it's kept, so a typo shows up now and not at release time.
    await svnClient(body).info(cleanBase(s.svn.baseUrl));
    await ctx.db.query(
      `INSERT INTO scm_connections (store_id, user_id, provider, username, secret_sealed) VALUES ($1, $2, 'svn', $3, $4)
       ON CONFLICT (user_id, provider) DO UPDATE SET username = $3, secret_sealed = $4, updated_at = now()`,
      [u.storeId, u.id, body.username, ctx.secrets.encrypt(body.password)],
    );
    return { ok: true, username: body.username };
  });

  app.delete("/api/v1/scm/svn/credentials", async (req) => {
    const u = requireUser(req, "publisher");
    await ctx.db.query("DELETE FROM scm_connections WHERE user_id = $1 AND provider = 'svn'", [u.id]);
    return { ok: true };
  });

  /** Checks an SVN path and says which revision a snapshot would take, before the release is sent. */
  app.post("/api/v1/scm/svn/resolve", async (req) => {
    const u = requireUser(req, "publisher");
    const body = z.object({ path: z.string().max(500).default(""), revision: z.string().max(20).default("") }).parse(req.body);
    const s = await settings();
    const svn = await svnFor(ctx, s, u);
    const url = svnUrl(s.svn!, body.path);
    const wanted = body.revision.trim() || "HEAD";
    if (!/^(HEAD|\d{1,12})$/i.test(wanted)) throw new HttpError(422, "The revision is a number, or leave it empty for the latest");
    return { url, revision: await svn.revision(url, wanted) };
  });

  /* --- the snapshot itself, for reviewers and the publisher --- */

  app.get<{ Params: { id: string } }>("/api/v1/releases/:id/source", async (req, reply) => {
    const u = requireUser(req);
    if (!/^[0-9a-f-]{36}$/.test(req.params.id) || !(await canSeeSource(ctx.db, u, req.params.id))) throw new HttpError(404, "Release not found");
    const s = await ctx.db.one<{ storage_key: string; size: number; kind: string; repo: string; revision: string | null; slug: string; version: string }>(
      `SELECT s.storage_key, s.size, s.kind, s.repo, s.revision, a.slug, r.version FROM source_snapshots s
         JOIN releases r ON r.id = s.release_id JOIN apps a ON a.id = r.app_id
        WHERE s.release_id = $1 AND s.store_id = $2 ORDER BY s.created_at DESC LIMIT 1`,
      [req.params.id, u.storeId],
    );
    if (!s) throw new HttpError(404, "This release has no source code");
    const { stream, size } = await ctx.storage.open(s.storage_key);
    const name = `${s.slug}-${s.version}-source${s.revision && s.kind !== "zip" ? `-${s.revision.slice(0, 12)}` : ""}.zip`.replace(/[^\w.@-]/g, "_");
    return reply.header("content-type", "application/zip").header("content-length", size).header("content-disposition", `attachment; filename="${name}"`).send(stream);
  });
}

