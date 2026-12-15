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
