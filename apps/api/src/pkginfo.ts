// A namespace import, because zstd only exists in Node 22.15+ and a named import would stop the server from starting on older ones.
import * as zlib from "node:zlib";
import type { Readable } from "node:stream";
import * as xzModule from "xz-decompress";
// xz-decompress is an older CommonJS package: Node's own loader exposes it only as the default export, bundlers and test runners also as named ones.
const { XzReadableStream } = ((xzModule as unknown as { default?: typeof xzModule }).default ?? xzModule);

/*
 * Reads the package details that APT and RPM repositories list (name, version, architecture, dependencies) out of
 * the start of a .deb or .rpm file, without reading the whole file.
 */

/** Reads exact byte counts from a stream, one piece at a time. */
class Bytes {
  private buf: Buffer = Buffer.alloc(0);
  private it: AsyncIterator<Buffer | string>;
  constructor(stream: Readable) { this.it = stream[Symbol.asyncIterator](); }
  async take(n: number): Promise<Buffer> {
    while (this.buf.length < n) {
      const { value, done } = await this.it.next();
      if (done) throw new Error("File ends too early");
      this.buf = Buffer.concat([this.buf, Buffer.isBuffer(value) ? value : Buffer.from(value)]);
    }
    const out = this.buf.subarray(0, n);
    this.buf = this.buf.subarray(n);
    return out;
  }
  async skip(n: number) {
    while (n > 0) {
      if (!this.buf.length) {
        const { value, done } = await this.it.next();
        if (done) throw new Error("File ends too early");
        this.buf = Buffer.isBuffer(value) ? value : Buffer.from(value);
      }
      const k = Math.min(n, this.buf.length);
      this.buf = this.buf.subarray(k);
      n -= k;
    }
  }
  async close() { await this.it.return?.(); }
}

/* ---------- .deb ---------- */

export interface DebInfo {
  control: string;
  name: string;
  version: string;
  architecture: string;
}

async function inflate(name: string, data: Buffer): Promise<Buffer> {
  if (name.endsWith(".gz")) return zlib.gunzipSync(data);
  if (name.endsWith(".xz")) return Buffer.from(await new Response(new XzReadableStream(new Blob([new Uint8Array(data)]).stream())).arrayBuffer());
  if (name.endsWith(".zst")) {
    const zstd = (zlib as { zstdDecompressSync?: (b: Buffer) => Buffer }).zstdDecompressSync;
    if (typeof zstd !== "function") throw new Error("This server's Node.js can't read zstd-compressed packages (needs 22.15 or later)");
    return zstd(data);
  }
  if (name === "control.tar") return data;
  throw new Error(`Unsupported package compression: ${name}`);
}

/** Finds `control` in a tar file. */
function tarFile(tar: Buffer, wanted: string): Buffer | undefined {
  let off = 0;
  while (off + 512 <= tar.length) {
    const head = tar.subarray(off, off + 512);
    if (head.every((b) => b === 0)) return undefined;
    const name = head.subarray(0, 100).toString("utf8").replace(/\0.*$/, "").replace(/^\.\//, "");
    const size = parseInt(head.subarray(124, 136).toString("ascii").replace(/\0.*$/, "").trim() || "0", 8);
    const type = String.fromCharCode(head[156] || 48);
    off += 512;
    if (name === wanted && (type === "0" || type === "\0")) return tar.subarray(off, off + size);
    off += Math.ceil(size / 512) * 512;
  }
  return undefined;
}

export function parseControl(text: string): Record<string, string> {
  const fields: Record<string, string> = {};
  let last = "";
  for (const line of text.split("\n")) {
    if (/^\s/.test(line) && last) fields[last] += `\n${line}`;
    else {
      const m = /^([A-Za-z0-9-]+):\s*(.*)$/.exec(line);
      if (m) { last = m[1]!; fields[last] = m[2]!; }
    }
  }
  return fields;
}

export async function readDeb(stream: Readable): Promise<DebInfo> {
  const r = new Bytes(stream);
  try {
    if ((await r.take(8)).toString("latin1") !== "!<arch>\n") throw new Error("Not a .deb file");
    for (let i = 0; i < 6; i++) {
      const h = await r.take(60);
      const name = h.subarray(0, 16).toString("latin1").trim().replace(/\/$/, "");
      const size = parseInt(h.subarray(48, 58).toString("latin1").trim(), 10);
      if (!Number.isFinite(size)) throw new Error("Damaged .deb file");
      if (name.startsWith("control.tar")) {
        if (size > 64 * 1024 * 1024) throw new Error("Control section too large");
        const control = tarFile(await inflate(name, await r.take(size)), "control");
        if (!control) throw new Error("The package has no control file");
        const text = control.toString("utf8").replace(/\r/g, "").trimEnd();
        const f = parseControl(text);
        if (!f.Package || !f.Version || !f.Architecture) throw new Error("The control file lacks Package, Version or Architecture");
        return { control: text, name: f.Package, version: f.Version, architecture: f.Architecture };
      }
      await r.skip(size + (size % 2));
    }
    throw new Error("The package has no control section");
  } finally {
    await r.close();
  }
}

/* ---------- .rpm ---------- */

export interface RpmDep { name: string; flags: string | null; epoch: string | null; ver: string | null; rel: string | null }
export interface RpmInfo {
  name: string; epoch: string; version: string; release: string; arch: string;
  summary: string; description: string; license: string; url: string; vendor: string; group: string; packager: string; buildHost: string; sourceRpm: string;
  buildTime: number; installedSize: number; archiveSize: number;
  headerStart: number; headerEnd: number;
  provides: RpmDep[]; requires: RpmDep[];
}

const TAGS = {
  name: 1000, version: 1001, release: 1002, summary: 1004, description: 1005, buildTime: 1006, buildHost: 1007, size: 1009, vendor: 1011, license: 1014,
  packager: 1015, group: 1016, url: 1020, arch: 1022, sourceRpm: 1044, epoch: 1003,
  provideName: 1047, provideFlags: 1112, provideVersion: 1113, requireFlags: 1048, requireName: 1049, requireVersion: 1050,
  archiveSize: 1046 /* RPMTAG_ARCHIVESIZE */,
};
const SIG_ARCHIVE_SIZE = 1007; // in the signature header: payload size
const SIG_LONG_ARCHIVE = 270;

interface Section { total: number; tags: Map<number, { type: number; offset: number; count: number }>; store: Buffer }

async function readSection(r: Bytes): Promise<Section> {
  const intro = await r.take(16);
  if (intro.readUInt32BE(0) !== 0x8eade801) throw new Error("Damaged .rpm header");
  const nindex = intro.readUInt32BE(8), hsize = intro.readUInt32BE(12);
  if (nindex > 100_000 || hsize > 256 * 1024 * 1024) throw new Error("Damaged .rpm header");
  const entries = await r.take(nindex * 16);
  const store = Buffer.from(await r.take(hsize));
  const tags = new Map<number, { type: number; offset: number; count: number }>();
  for (let i = 0; i < nindex; i++) {
    const o = i * 16;
    tags.set(entries.readUInt32BE(o), { type: entries.readUInt32BE(o + 4), offset: entries.readUInt32BE(o + 8), count: entries.readUInt32BE(o + 12) });
  }
  return { total: 16 + nindex * 16 + hsize, tags, store };
}

const cstr = (store: Buffer, at: number) => { const end = store.indexOf(0, at); return store.toString("utf8", at, end < 0 ? store.length : end); };
function str(s: Section, tag: number): string {
  const t = s.tags.get(tag);
  return t && [6, 9].includes(t.type) ? cstr(s.store, t.offset) : "";
}
function strs(s: Section, tag: number): string[] {
  const t = s.tags.get(tag);
  if (!t || ![6, 8, 9].includes(t.type)) return [];
  const out: string[] = [];
  let at = t.offset;
  for (let i = 0; i < t.count; i++) { const v = cstr(s.store, at); out.push(v); at += Buffer.byteLength(v) + 1; }
  return out;
}
function ints(s: Section, tag: number): number[] {
  const t = s.tags.get(tag);
  if (!t) return [];
  const out: number[] = [];
  for (let i = 0; i < t.count; i++) {
    if (t.type === 4) out.push(s.store.readUInt32BE(t.offset + i * 4));
    else if (t.type === 3) out.push(s.store.readUInt16BE(t.offset + i * 2));
    else if (t.type === 5) out.push(Number(s.store.readBigUInt64BE(t.offset + i * 8)));
  }
  return out;
}

function deps(s: Section, names: number, flags: number, versions: number, skipRpmlib: boolean): RpmDep[] {
  const n = strs(s, names), f = ints(s, flags), v = strs(s, versions);
  const out: RpmDep[] = [];
  for (let i = 0; i < n.length; i++) {
    if (skipRpmlib && n[i]!.startsWith("rpmlib(")) continue;
    const bits = (f[i] ?? 0) & 0x0e;
    const op = bits === 0x08 ? "EQ" : bits === 0x02 ? "LT" : bits === 0x04 ? "GT" : bits === 0x0a ? "LE" : bits === 0x0c ? "GE" : null;
    let epoch: string | null = null, ver: string | null = null, rel: string | null = null;
    if (op && v[i]) {
      const m = /^(?:(\d+):)?([^-]*)(?:-(.*))?$/.exec(v[i]!);
      epoch = m?.[1] ?? "0"; ver = m?.[2] ?? v[i]!; rel = m?.[3] ?? null;
    }
    out.push({ name: n[i]!, flags: op, epoch, ver, rel });
  }
  return out;
}

export async function readRpm(stream: Readable): Promise<RpmInfo> {
  const r = new Bytes(stream);
  try {
    const lead = await r.take(96);
    if (lead.readUInt32BE(0) !== 0xedabeedb) throw new Error("Not an .rpm file");
    const sig = await readSection(r);
    const pad = (8 - (sig.total % 8)) % 8;
    if (pad) await r.skip(pad);
    const hdr = await readSection(r);
    const headerStart = 96 + sig.total + pad;
    const archive = ints(sig, SIG_LONG_ARCHIVE)[0] ?? ints(sig, SIG_ARCHIVE_SIZE)[0] ?? 0;
    const name = str(hdr, TAGS.name), version = str(hdr, TAGS.version), release = str(hdr, TAGS.release), arch = str(hdr, TAGS.arch);
    if (!name || !version || !release) throw new Error("The package lacks a name, version or release");
    return {
      name, version, release, arch: arch || "noarch", epoch: String(ints(hdr, TAGS.epoch)[0] ?? 0),
      summary: str(hdr, TAGS.summary), description: str(hdr, TAGS.description), license: str(hdr, TAGS.license), url: str(hdr, TAGS.url),
      vendor: str(hdr, TAGS.vendor), group: str(hdr, TAGS.group), packager: str(hdr, TAGS.packager), buildHost: str(hdr, TAGS.buildHost), sourceRpm: str(hdr, TAGS.sourceRpm),
      buildTime: ints(hdr, TAGS.buildTime)[0] ?? 0, installedSize: ints(hdr, TAGS.size)[0] ?? 0, archiveSize: archive,
      headerStart, headerEnd: headerStart + hdr.total,
      provides: deps(hdr, TAGS.provideName, TAGS.provideFlags, TAGS.provideVersion, false),
      requires: deps(hdr, TAGS.requireName, TAGS.requireFlags, TAGS.requireVersion, true),
    };
  } finally {
    await r.close();
  }
}
