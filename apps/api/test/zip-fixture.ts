import { deflateRawSync } from "node:zlib";

function crc32(b: Buffer) {
  let crc = ~0;
  for (const x of b) { let c = (crc ^ x) & 0xff; for (let k = 0; k < 8; k++) c = c & 1 ? (c >>> 1) ^ 0xedb88320 : c >>> 1; crc = (crc >>> 8) ^ c; }
  return ~crc >>> 0;
}

/** A real zip file: deflated entries, local headers, central directory. */
export function buildZip(files: Record<string, Buffer | string>): Buffer {
  const parts: Buffer[] = [], central: Buffer[] = [];
  let off = 0;
  for (const [name, content] of Object.entries(files)) {
    const n = Buffer.from(name), raw = Buffer.from(content), data = deflateRawSync(raw), crc = crc32(raw);
    const h = Buffer.alloc(30);
    h.writeUInt32LE(0x04034b50, 0); h.writeUInt16LE(20, 4); h.writeUInt16LE(8, 8); h.writeUInt32LE(crc, 14);
    h.writeUInt32LE(data.length, 18); h.writeUInt32LE(raw.length, 22); h.writeUInt16LE(n.length, 26);
    parts.push(h, n, data);
    const c = Buffer.alloc(46);
    c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(20, 4); c.writeUInt16LE(20, 6); c.writeUInt16LE(8, 10); c.writeUInt32LE(crc, 16);
    c.writeUInt32LE(data.length, 20); c.writeUInt32LE(raw.length, 24); c.writeUInt16LE(n.length, 28); c.writeUInt32LE(off, 42);
    central.push(c, n);
    off += 30 + n.length + data.length;
  }
  const cd = Buffer.concat(central), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(central.length / 2, 8); end.writeUInt16LE(central.length / 2, 10);
  end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(off, 16);
  return Buffer.concat([...parts, cd, end]);
}

export function buildVsix(o: { publisher: string; name: string; version: string; displayName?: string; description?: string; engine?: string; keywords?: string[]; withIcon?: boolean }): Buffer {
  const manifest = {
    name: o.name, publisher: o.publisher, version: o.version, displayName: o.displayName ?? o.name, description: o.description ?? "An extension",
    engines: { vscode: o.engine ?? "^1.80.0" }, categories: ["Other"], keywords: o.keywords ?? [], ...(o.withIcon ? { icon: "images/icon.png" } : {}),
    extensionDependencies: ["ms-python.python"],
  };
  return buildZip({
    "[Content_Types].xml": "<Types/>", "extension.vsixmanifest": "<PackageManifest/>",
    "extension/package.json": JSON.stringify(manifest),
    "extension/README.md": `# ${o.displayName ?? o.name}\n\nHello.`,
    ...(o.withIcon ? { "extension/images/icon.png": Buffer.from("89504e470d0a1a0a", "hex") } : {}),
  });
}
