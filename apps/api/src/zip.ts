import * as zlib from "node:zlib";
import { inflateRawSync } from "node:zlib";

/** A small zip reader (enough for .vsix files): lists the entries and extracts one. Zip64 and encryption aren't supported. */
export interface ZipEntry { name: string; method: number; compressed: number; size: number; offset: number }

export function listZip(buf: Buffer): Map<string, ZipEntry> {
  // The end-of-central-directory record is within the last 64 KB + 22 bytes.
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 65535); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error("Not a zip file");
  const count = buf.readUInt16LE(eocd + 10);
  let off = buf.readUInt32LE(eocd + 16);
  if (count === 0xffff || off === 0xffffffff) throw new Error("Zip64 files aren't supported");
  const out = new Map<string, ZipEntry>();
  for (let i = 0; i < count; i++) {
    if (buf.readUInt32LE(off) !== 0x02014b50) throw new Error("Damaged zip file");
    const nameLen = buf.readUInt16LE(off + 28), extraLen = buf.readUInt16LE(off + 30), commentLen = buf.readUInt16LE(off + 32);
    const name = buf.toString("utf8", off + 46, off + 46 + nameLen);
    out.set(name, { name, method: buf.readUInt16LE(off + 10), compressed: buf.readUInt32LE(off + 20), size: buf.readUInt32LE(off + 24), offset: buf.readUInt32LE(off + 42) });
    off += 46 + nameLen + extraLen + commentLen;
  }
  return out;
}

export function readZipEntry(buf: Buffer, e: ZipEntry, maxBytes = 50 * 1024 * 1024): Buffer {
  if (e.size > maxBytes) throw new Error(`${e.name} is too large`);
  if (buf.readUInt32LE(e.offset) !== 0x04034b50) throw new Error("Damaged zip file");
  const start = e.offset + 30 + buf.readUInt16LE(e.offset + 26) + buf.readUInt16LE(e.offset + 28);
  const data = buf.subarray(start, start + e.compressed);
  if (e.method === 0) return data;
  if (e.method === 8) return inflateRawSync(data, { maxOutputLength: maxBytes });
  throw new Error(`Unsupported zip compression (${e.method})`);
}

/** Looks a name up ignoring case, since readme.md, README.md and Readme.md all turn up in extensions. */
export function findZipEntry(entries: Map<string, ZipEntry>, name: string): ZipEntry | undefined {
  const want = name.toLowerCase();
  for (const [n, e] of entries) if (n.toLowerCase() === want) return e;
  return undefined;
}

/** Writes a zip from in-memory files (deflated). Enough for source snapshots; Zip64 isn't written, so keep it under 4 GB. */
export function writeZip(files: Array<{ name: string; data: Buffer }>): Buffer {
  const { crc32, deflateRawSync } = zlib;
  const local: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const f of files) {
    const name = Buffer.from(f.name.replace(/\\/g, "/"), "utf8");
    const packed = deflateRawSync(f.data);
    const stored = packed.length >= f.data.length;
    const body = stored ? f.data : packed;
    const crc = crc32(f.data) >>> 0;
    const h = Buffer.alloc(30);
    h.writeUInt32LE(0x04034b50, 0); h.writeUInt16LE(20, 4); h.writeUInt16LE(0x0800, 6); h.writeUInt16LE(stored ? 0 : 8, 8);
    h.writeUInt32LE(0, 10); h.writeUInt32LE(crc, 14); h.writeUInt32LE(body.length, 18); h.writeUInt32LE(f.data.length, 22);
    h.writeUInt16LE(name.length, 26); h.writeUInt16LE(0, 28);
    local.push(h, name, body);
    const c = Buffer.alloc(46);
    c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(20, 4); c.writeUInt16LE(20, 6); c.writeUInt16LE(0x0800, 8); c.writeUInt16LE(stored ? 0 : 8, 10);
    c.writeUInt32LE(0, 12); c.writeUInt32LE(crc, 16); c.writeUInt32LE(body.length, 20); c.writeUInt32LE(f.data.length, 24);
    c.writeUInt16LE(name.length, 28); c.writeUInt32LE(offset, 42);
    central.push(c, name);
    offset += 30 + name.length + body.length;
  }
  const cd = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...local, cd, end]);
}

/** A zip entry's name as a safe relative path, or undefined for folders and names that would leave the folder. */
export function safeEntryPath(name: string): string | undefined {
  const n = name.replace(/\\/g, "/");
  if (n.endsWith("/") || n.startsWith("/") || /^[a-z]:/i.test(n)) return undefined;
  const parts = n.split("/").filter((p) => p && p !== ".");
  if (!parts.length || parts.includes("..")) return undefined;
  return parts.join("/");
}
