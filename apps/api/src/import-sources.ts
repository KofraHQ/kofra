import { spawn } from "node:child_process";
import { createReadStream } from "node:fs";
import { readdir, realpath, stat } from "node:fs/promises";
import { join, relative, resolve, sep } from "node:path";
import { PassThrough, Readable } from "node:stream";
import { z } from "zod";
import { HttpError } from "./http.js";
import { outboundUrl } from "./outbound.js";
import { signV4 } from "./s3.js";

/*
 * Where a folder import reads from: a folder on this server, an S3-compatible bucket, or an SMB (Windows) share.
 * Each gives the same two things: a list of files with their sizes and dates, and a way to read one file. Every
 * source is read-only: Kofra lists and downloads, and never writes, renames or deletes anything there.
 *
 * S3 requests are signed with the same Signature Version 4 code as S3 storage, so nothing extra is installed. SMB
 * uses the smbclient command from Samba, as SVN uses the svn command; it must be installed on the server. Commands
 * go to smbclient on its standard input, one per line, and the password in a file only Kofra can read that is
 * deleted straight after, so neither shows in the server's process list.
 */

export const MAX_FILES = 10_000;
export const MAX_DEPTH = 8;

export interface FolderEntry { path: string; size: number; mtimeMs: number }

export interface SourceReader {
  /** What people see: /mnt/nas/installers, s3://bucket/prefix, \\nas\share\folder */
  label: string;
  /** Names a file of this source in the record of imported files. */
  idOf(path: string): string;
  /** The start of every idOf() of this source. */
  idPrefix: string;
  list(): Promise<{ entries: FolderEntry[]; truncated: boolean }>;
  open(path: string): Promise<Readable>;
  /** Files appear whole (S3), so a new one needn't wait in case it's still being copied. */
  atomic?: boolean;
  /** Proves the address and sign-in work, without reading the whole tree. */
  check(): Promise<void>;
}

/* ---------------- settings ---------------- */

export const S3Location = z.object({
  bucket: z.string().trim().min(3).max(63).regex(/^[a-z0-9][a-z0-9.-]+[a-z0-9]$/, "Bucket names use lowercase letters, numbers, dots and dashes"),
  prefix: z.string().trim().max(500).default("").transform((p) => p.replace(/^\/+|\/+$/g, "")),
  region: z.string().trim().max(40).regex(/^[a-z0-9-]*$/).default("us-east-1").transform((r) => r || "us-east-1"),
  endpoint: z.string().trim().max(300).optional().transform((e) => e || undefined),
  accessKey: z.string().trim().min(1, "Enter the access key").max(200),
  pathStyle: z.boolean().optional(),
});
export type S3Location = z.infer<typeof S3Location>;

export const SmbLocation = z.object({
  host: z.string().trim().min(1, "Enter the server's name or address").max(253).regex(/^[A-Za-z0-9.-]+$|^\[[0-9a-fA-F:]+\]$/, "Enter just the server's name or address, such as nas.local"),
  port: z.number().int().min(1).max(65535).optional(),
  share: z.string().trim().min(1, "Enter the share's name").max(80).regex(/^[^\\/:*?"<>|\x00-\x1f]+$/, "That isn't a share name"),
  path: z.string().trim().max(500).default("").transform((p) => p.replace(/\\/g, "/").replace(/^\/+|\/+$/g, "")),
  // "%" would split a password off the name, and a leading "-" could read as an option to smbclient.
  username: z.string().trim().max(200).regex(/^(?!-)[^%\x00-\x1f]*$/, "That isn't a user name").default(""),
  domain: z.string().trim().max(100).regex(/^(?!-)[^%\x00-\x1f]*$/, "That isn't a domain").default(""),
});
export type SmbLocation = z.infer<typeof SmbLocation>;

/** Reads \\nas\share\folder, //nas/share/folder or smb://nas/share/folder into its parts. */
export function parseSmbAddress(raw: string): { host: string; share: string; path: string } | undefined {
  const m = /^(?:smb:)?[\\/]{2}([^\\/]+)[\\/]+([^\\/]+)(?:[\\/]+(.*))?$/i.exec(raw.trim());
  if (!m) return undefined;
  return { host: m[1]!, share: m[2]!, path: (m[3] ?? "").replace(/\\/g, "/").replace(/\/+$/, "") };
}

const BAD_NAME = /["\x00-\x1f]/;

/* ---------------- a folder on this server ---------------- */

/** The folder, resolved, if it lies inside one the server allows; otherwise an error naming the allowed ones. */
export async function allowedFolder(importDirs: string[], path: string): Promise<string> {
  if (!importDirs.length) throw new HttpError(409, "Importing from this server's folders is off. Set KOFRA_IMPORT_DIRS to the folders admins may import from, under Console → Server.");
  const asked = resolve(path);
  // An allowed folder can itself be a link. Saved sources hold the real path, so both spellings name it.
  const realDirs = (await Promise.all(importDirs.map((d) => realpath(d).catch(() => undefined)))).filter((d) => d !== undefined);
  for (const dir of [...importDirs, ...realDirs]) {
    const root = resolve(dir);
    // The path must name a folder inside an allowed one before Kofra looks at the disk at all...
    const inside = asked === root ? root : asked.startsWith(root + sep) ? asked : undefined;
    if (inside === undefined) continue;
    let real: string;
    try { real = await realpath(inside); } catch { throw new HttpError(404, "That folder doesn't exist on the server, or Kofra can't read it"); }
    // ...and still be inside an allowed one once links are resolved, so a link can't lead out.
    for (const r of realDirs) {
      const kept = real === r ? r : real.startsWith(r + sep) ? real : undefined;
      if (kept === undefined) continue;
      if (!(await stat(kept)).isDirectory()) throw new HttpError(422, "That's a file, not a folder");
      return kept;
    }
    break;
  }
  throw new HttpError(403, `Kofra may only import from ${importDirs.join(", ")} and the folders inside them`);
}

const IGNORED_DIRS = new Set(["@eaDir", "#recycle", "#snapshot", "$RECYCLE.BIN", "System Volume Information", ".snapshot"]);
const ignored = (name: string) => name.startsWith(".") || name.startsWith("~$") || IGNORED_DIRS.has(name) || name === "Thumbs.db" || name === "desktop.ini";

export function localReader(root: string): SourceReader {
  return {
    label: root,
    idPrefix: root + sep,
    idOf: (p) => join(root, p),
    async list() {
      const entries: FolderEntry[] = [];
      let truncated = false;
      const walk = async (dir: string, depth: number): Promise<void> => {
        if (depth > MAX_DEPTH || truncated) return;
        let list;
        try { list = await readdir(dir, { withFileTypes: true }); } catch (err) {
          // The top folder must be readable; a subfolder Kofra can't open is just left out.
          if (dir === root) throw new HttpError(403, `Kofra can't read ${root}: ${(err as NodeJS.ErrnoException).code ?? "permission denied"}`);
          return;
        }
        for (const d of list.sort((a, b) => a.name.localeCompare(b.name))) {
          if (ignored(d.name)) continue;
          const full = join(dir, d.name);
          // Links are never followed, so nothing outside the folder can be reached through one.
          if (d.isDirectory()) await walk(full, depth + 1);
          else if (d.isFile()) {
            if (entries.length >= MAX_FILES) { truncated = true; return; }
            const s = await stat(full).catch(() => undefined);
            if (s) entries.push({ path: relative(root, full).split(sep).join("/"), size: s.size, mtimeMs: Math.floor(s.mtimeMs) });
          }
        }
      };
      await walk(root, 0);
      return { entries, truncated };
    },
    async check() {},
    async open(p) {
      const full = join(root, p);
      // Checked again when the file is read, in case the folder changed since it was listed.
      const real = await realpath(full).catch(() => undefined);
      if (!real || !real.startsWith(root + sep)) throw new Error(`${p} is no longer in the folder`);
      return createReadStream(real);
    },
  };
}

/* ---------------- S3 ---------------- */

const rfc3986 = (s: string) => encodeURIComponent(s).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
const EMPTY_SHA = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";
const xmlText = (s: string) => s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&");

export function s3Reader(loc: S3Location, secretKey: string, fetchImpl: typeof fetch = fetch): SourceReader {
  const endpoint = new URL(loc.endpoint ? outboundUrl(loc.endpoint, "S3 endpoint") : `https://s3.${loc.region}.amazonaws.com`);
  const pathStyle = loc.pathStyle ?? !!loc.endpoint;
  const base = pathStyle ? endpoint : new URL(`${endpoint.protocol}//${loc.bucket}.${endpoint.host}`);
  const bucketPath = pathStyle ? `/${loc.bucket}` : "";
  const prefix = loc.prefix ? `${loc.prefix}/` : "";
  const where = `s3://${loc.bucket}${loc.prefix ? `/${loc.prefix}` : ""}`;

  const call = async (path: string, query: Record<string, string> = {}) => {
    const signed = signV4({ method: "GET", host: base.host, path: path || "/", query, payloadHash: EMPTY_SHA, region: loc.region, accessKey: loc.accessKey, secretKey });
    const qs = Object.entries(query).map(([k, v]) => `${rfc3986(k)}=${rfc3986(v)}`).sort().join("&");
    const { host: _h, ...headers } = signed.headers;
    let res: Response;
    try {
      res = await fetchImpl(`${base.protocol}//${base.host}${path || "/"}${qs ? `?${qs}` : ""}`, { headers: { ...headers, authorization: signed.authorization }, signal: AbortSignal.timeout(60_000) });
    } catch (err) {
      throw new HttpError(502, `Couldn't reach ${base.host}: ${(err as Error).cause ? String(((err as Error).cause as Error).message ?? (err as Error).cause) : (err as Error).message}`);
    }
    if (res.ok) return res;
    const text = await res.text().catch(() => "");
    const code = /<Code>([^<]+)<\/Code>/.exec(text)?.[1] ?? "";
    if (code === "NoSuchBucket") throw new HttpError(404, `There's no bucket named ${loc.bucket} there`);
    if (["InvalidAccessKeyId", "SignatureDoesNotMatch"].includes(code)) throw new HttpError(403, "S3 refused the access key or secret key");
    if (code === "AuthorizationHeaderMalformed" || code === "PermanentRedirect" || res.status === 301) throw new HttpError(422, "The bucket is in another region. Check the region.");
    if (code === "AccessDenied" || res.status === 403) throw new HttpError(403, `The access key can't read ${where}. It needs permission to list the bucket and read its files.`);
    if (code === "NoSuchKey" || res.status === 404) throw new HttpError(404, "A file is no longer in the bucket");
    throw new HttpError(502, `S3 answered ${res.status}${code ? ` (${code})` : ""}`);
  };

  return {
    label: where,
    atomic: true,
    idPrefix: `s3://${endpoint.host}/${loc.bucket}/${prefix}`,
    idOf: (p) => `s3://${endpoint.host}/${loc.bucket}/${prefix}${p}`,
    async list() {
      const entries: FolderEntry[] = [];
      let token: string | undefined;
      do {
        const res = await call(bucketPath, { "list-type": "2", prefix, "max-keys": "1000", ...(token ? { "continuation-token": token } : {}) });
        const xml = await res.text();
        for (const m of xml.matchAll(/<Contents>([\s\S]*?)<\/Contents>/g)) {
          const key = xmlText(/<Key>([\s\S]*?)<\/Key>/.exec(m[1]!)?.[1] ?? "");
          const rel = key.slice(prefix.length);
          // Keys ending in "/" are the empty "folder" objects some tools make; they hold nothing.
          if (!rel || rel.endsWith("/") || rel.split("/").length > MAX_DEPTH + 1 || rel.split("/").some(ignored)) continue;
          if (entries.length >= MAX_FILES) return { entries, truncated: true };
          entries.push({ path: rel, size: Number(/<Size>(\d+)<\/Size>/.exec(m[1]!)?.[1] ?? 0), mtimeMs: Date.parse(/<LastModified>([^<]+)<\/LastModified>/.exec(m[1]!)?.[1] ?? "") || 0 });
        }
        token = /<IsTruncated>true<\/IsTruncated>/.test(xml) ? xmlText(/<NextContinuationToken>([^<]+)<\/NextContinuationToken>/.exec(xml)?.[1] ?? "") || undefined : undefined;
      } while (token);
      return { entries, truncated: false };
    },
    async check() {
      await call(bucketPath, { "list-type": "2", prefix, "max-keys": "1" });
    },
    async open(p) {
      const res = await call(`${bucketPath}/${`${prefix}${p}`.split("/").map(rfc3986).join("/")}`);
      return Readable.fromWeb(res.body as never);
    },
  };
}

/* ---------------- SMB ---------------- */

/**
 * How this server reads SMB shares. Windows reads them itself. Elsewhere Kofra runs Samba's smbclient, which is an
 * add-on: the Docker image has a separate ":smb" tag with it, and the .deb only suggests it.
 */
export interface SmbSupport { available: boolean; via: "windows" | "smbclient" | null }
const smbclientFound = new Set<string>();

export async function smbSupport(platform: string = process.platform, command = process.env.KOFRA_SMBCLIENT_COMMAND || "smbclient"): Promise<SmbSupport> {
  if (platform === "win32") return { available: true, via: "windows" };
  // A found smbclient is remembered; a missing one is looked for again each time, so installing it needs no restart.
  if (smbclientFound.has(command)) return { available: true, via: "smbclient" };
  const ok = await new Promise<boolean>((resolve) => {
    const p = spawn(command, ["--version"], { stdio: "ignore" });
    const timer = setTimeout(() => { p.kill("SIGKILL"); resolve(false); }, 5000);
    p.on("error", () => { clearTimeout(timer); resolve(false); });
    p.on("close", (code) => { clearTimeout(timer); resolve(code === 0); });
  });
  if (ok) smbclientFound.add(command);
  return { available: ok, via: ok ? "smbclient" : null };
}

export const SMB_ADDON_MISSING = "Importing from SMB shares needs the SMB add-on: Samba's smbclient isn't installed on the Kofra server. Console → Import from a folder shows how to add it.";

/**
 * On a Windows server: the share read as a folder, \\server\share\folder, by the account Kofra's service runs as.
 * `pathOf` turns the share's address into the path to read; tests point it at a local folder.
 */
export async function windowsShareReader(loc: SmbLocation, pathOf: (unc: string) => string = (u) => u): Promise<SourceReader> {
  outboundUrl(`https://${loc.host.replace(/^\[|\]$/g, "")}`, "SMB server");
  if (loc.port && loc.port !== 445) throw new HttpError(422, "On a Windows server, Kofra reaches shares on the usual port, 445, only.");
  if (loc.username) throw new HttpError(422, "On a Windows server, Kofra reads shares as the account its service runs as, so it doesn't use a user name or password. Leave them empty, and give that account read access to the share.");
  const unc = `\\\\${loc.host}\\${loc.share}${loc.path ? `\\${loc.path.replace(/\//g, "\\")}` : ""}`;
  let real: string;
  try { real = await realpath(pathOf(unc)); } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === "EACCES" || code === "EPERM") throw new HttpError(403, `The account Kofra's service runs as can't read ${unc}`);
    throw new HttpError(404, `Kofra can't open ${unc}. Check the server, share and folder names, and that the server can be reached.`);
  }
  if (!(await stat(real)).isDirectory()) throw new HttpError(422, "That's a file, not a folder");
  return { ...localReader(real), label: unc };
}

export function smbReader(loc: SmbLocation, password: string, command = process.env.KOFRA_SMBCLIENT_COMMAND || "smbclient"): SourceReader {
  // The host goes through the same check as other addresses Kofra calls, which keeps cloud metadata services out.
  outboundUrl(`https://${loc.host.replace(/^\[|\]$/g, "")}`, "SMB server");
  const unc = `//${loc.host}/${loc.share}`;
  const label = `\\\\${loc.host}${loc.port && loc.port !== 445 ? `:${loc.port}` : ""}\\${loc.share}${loc.path ? `\\${loc.path.replace(/\//g, "\\")}` : ""}`;
  const dir = loc.path;
  const smbPath = (p: string) => [dir, p].filter(Boolean).join("/").replace(/\//g, "\\");

  /** Runs smbclient with commands on standard input. `out` receives standard output, for downloads. */
  const run = async (commands: string[], out?: PassThrough, partialOk = false): Promise<string> => {
    // The password goes to smbclient in its PASSWD environment variable, which only this process and its owner can
    // read: never on the command line, where other users could see it, and never written to disk.
    // -E sends smbclient's own messages to standard error, which keeps a download on standard output clean.
    // Listings are written to standard output only without it.
    const args = [unc, ...(loc.port ? ["-p", String(loc.port)] : []),
      ...(loc.username ? ["-U", loc.username, ...(loc.domain ? ["-W", loc.domain] : [])] : ["-N"]), ...(out ? ["-E"] : [])];
    const env: NodeJS.ProcessEnv = { ...process.env, LC_ALL: "C" };
    delete env.PASSWD;
    if (loc.username) env.PASSWD = password;
    return await new Promise<string>((resolve, reject) => {
      const p = spawn(command, args, { stdio: ["pipe", "pipe", "pipe"], env });
      let text = "", err = "";
      const timer = setTimeout(() => p.kill("SIGKILL"), out ? 60 * 60_000 : 5 * 60_000);
      if (out) p.stdout.pipe(out, { end: false }); else p.stdout.on("data", (d) => { if (text.length < 20_000_000) text += d; });
      p.stderr.on("data", (d) => { if (err.length < 20_000) err += d; });
      p.on("error", (e) => {
        clearTimeout(timer);
        reject((e as NodeJS.ErrnoException).code === "ENOENT"
          ? new HttpError(409, SMB_ADDON_MISSING)
          : new HttpError(502, `smbclient failed: ${e.message}`));
      });
      p.on("close", (code) => {
        clearTimeout(timer);
        const all = `${err}\n${out ? "" : text}`;
        const nt = /NT_STATUS_[A-Z_]+/.exec(all)?.[0];
        if (!nt && code === 0) return resolve(text);
        // A subfolder the account can't open is left out of a listing, rather than failing it.
        if (partialOk && nt === "NT_STATUS_ACCESS_DENIED" && /^ {2}\.\s/m.test(text)) return resolve(text);
        if (nt === "NT_STATUS_LOGON_FAILURE" || nt === "NT_STATUS_WRONG_PASSWORD" || nt === "NT_STATUS_NO_SUCH_USER") return reject(new HttpError(403, "The SMB server refused the user name or password"));
        if (nt === "NT_STATUS_ACCOUNT_DISABLED" || nt === "NT_STATUS_ACCOUNT_LOCKED_OUT" || nt === "NT_STATUS_PASSWORD_EXPIRED") return reject(new HttpError(403, "The SMB server says that account can't sign in now"));
        if (nt === "NT_STATUS_BAD_NETWORK_NAME") return reject(new HttpError(404, `There's no share named ${loc.share} on ${loc.host}`));
        if (nt === "NT_STATUS_ACCESS_DENIED") return reject(new HttpError(403, `The account can't read ${label}`));
        if (nt === "NT_STATUS_OBJECT_NAME_NOT_FOUND" || nt === "NT_STATUS_OBJECT_PATH_NOT_FOUND" || nt === "NT_STATUS_NO_SUCH_FILE") {
          return reject(new HttpError(404, out ? "A file is no longer in the share" : `There's no folder ${loc.path} in the share`));
        }
        if (/NT_STATUS_(CONNECTION_REFUSED|HOST_UNREACHABLE|NETWORK_UNREACHABLE|IO_TIMEOUT|CONNECTION_DISCONNECTED|RESOURCE_NAME_NOT_FOUND|UNSUCCESSFUL)/.test(nt ?? "") || /Connection to .* failed|not known|Name or service/.test(all)) {
          return reject(new HttpError(502, `Couldn't reach the SMB server ${loc.host}`));
        }
        reject(new HttpError(502, `smbclient: ${nt ?? (err.trim().split("\n").pop() || `exited with ${code}`)}`.slice(0, 300)));
      });
      p.stdin.end(`${commands.join("\n")}\nexit\n`);
    });
  };

  return {
    label,
    idPrefix: `smb://${loc.host}/${loc.share}/${dir ? `${dir}/` : ""}`,
    idOf: (p) => `smb://${loc.host}/${loc.share}/${dir ? `${dir}/` : ""}${p}`,
    async list() {
      const listing = await run([...(dir ? [`cd "${smbPath("")}"`] : []), "recurse ON", "ls"], undefined, true);
      return parseSmbListing(listing, dir);
    },
    async check() {
      await run([dir ? `cd "${smbPath("")}"` : "", "ls"].filter(Boolean));
    },
    async open(p) {
      if (BAD_NAME.test(p)) throw new Error("This file name can't be read over SMB");
      const out = new PassThrough();
      // smbclient writes the file to standard output when it's asked to get it as "-".
      run([`get "${smbPath(p)}" -`], out).then(() => out.end(), (err) => out.destroy(err));
      return out;
    },
  };
}

/**
 * Reads smbclient's recursive listing. Files show as "  name   A   1234  Mon Dec 21 10:00:00 2026" under a line naming
 * their folder ("\Windows\Engineering"). Folders (D) and the . and .. entries are skipped.
 */
export function parseSmbListing(text: string, dir: string): { entries: FolderEntry[]; truncated: boolean } {
  const entries: FolderEntry[] = [];
  const base = dir ? `\\${dir.replace(/\//g, "\\")}` : "";
  let folder = "";
  for (const line of text.split(/\r?\n/)) {
    if (/^\\/.test(line)) {
      const f = line.trim();
      const rel = base && f.toLowerCase().startsWith(base.toLowerCase()) ? f.slice(base.length) : f;
      folder = rel.replace(/^\\+/, "").replace(/\\/g, "/");
      continue;
    }
    const m = /^ {2}(.+?)\s+([A-Za-z]*)\s+(\d+)\s+(\w{3} \w{3} +\d{1,2} \d\d:\d\d:\d\d \d{4})$/.exec(line);
    if (!m) continue;
    const [, name, attrs, size, date] = m;
    if (name === "." || name === ".." || attrs!.includes("D")) continue;
    const path = folder ? `${folder}/${name}` : name!;
    if (path.split("/").some(ignored) || BAD_NAME.test(path) || path.split("/").length > MAX_DEPTH + 1) continue;
    if (entries.length >= MAX_FILES) return { entries, truncated: true };
    entries.push({ path, size: Number(size), mtimeMs: Date.parse(date!) || 0 });
  }
  return { entries, truncated: false };
}
