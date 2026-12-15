/** Builds a minimal but structurally real .rpm (lead, signature header, main header, a stand-in payload). */
type Entry = { tag: number; type: 4 | 6 | 8 | 9; value: string | string[] | number[] };

function header(entries: Entry[]): Buffer {
  const store: Buffer[] = [];
  let size = 0;
  const index = Buffer.alloc(entries.length * 16);
  entries.forEach((e, i) => {
    let data: Buffer, count: number;
    if (e.type === 4) {
      const nums = e.value as number[];
      while (size % 4) { store.push(Buffer.alloc(1)); size++; }
      data = Buffer.alloc(nums.length * 4);
      nums.forEach((n, k) => data.writeUInt32BE(n, k * 4));
      count = nums.length;
    } else if (e.type === 8) {
      const list = e.value as string[];
      data = Buffer.concat(list.map((s) => Buffer.concat([Buffer.from(s), Buffer.alloc(1)])));
      count = list.length;
    } else {
      data = Buffer.concat([Buffer.from(e.value as string), Buffer.alloc(1)]);
      count = 1;
    }
    index.writeUInt32BE(e.tag, i * 16); index.writeUInt32BE(e.type, i * 16 + 4); index.writeUInt32BE(size, i * 16 + 8); index.writeUInt32BE(count, i * 16 + 12);
    store.push(data); size += data.length;
  });
  const intro = Buffer.alloc(16);
  intro.writeUInt32BE(0x8eade801, 0); intro.writeUInt32BE(entries.length, 8); intro.writeUInt32BE(size, 12);
  return Buffer.concat([intro, index, ...store]);
}

export function buildRpm(o: { name: string; version: string; release: string; arch: string; summary?: string; requires?: Array<[string, number, string]> }): Buffer {
  const lead = Buffer.alloc(96);
  lead.writeUInt32BE(0xedabeedb, 0); lead.writeUInt8(3, 4);
  const sig = header([{ tag: 1000, type: 4, value: [4096] }, { tag: 1007, type: 4, value: [123456] }]);
  const pad = Buffer.alloc((8 - (sig.length % 8)) % 8);
  const req = o.requires ?? [["/bin/sh", 0, ""], ["rpmlib(CompressedFileNames)", 0x1000000a, "3.0.4-1"], ["libc.so.6()(64bit)", 0, ""], ["bench-lib", 0x0c, "1.0-1"]];
  const main = header([
    { tag: 1000, type: 6, value: o.name }, { tag: 1001, type: 6, value: o.version }, { tag: 1002, type: 6, value: o.release },
    { tag: 1004, type: 9, value: o.summary ?? "A bench tool" }, { tag: 1005, type: 9, value: "Controls the bench rig." },
    { tag: 1006, type: 4, value: [1_700_000_000] }, { tag: 1009, type: 4, value: [20480] },
    { tag: 1014, type: 6, value: "MIT" }, { tag: 1020, type: 6, value: "https://example.com/bench" }, { tag: 1022, type: 6, value: o.arch },
    { tag: 1044, type: 6, value: `${o.name}-${o.version}-${o.release}.src.rpm` },
    { tag: 1047, type: 8, value: [o.name, `${o.name}(x86-64)`] }, { tag: 1112, type: 4, value: [0x08, 0x08] }, { tag: 1113, type: 8, value: [`${o.version}-${o.release}`, `${o.version}-${o.release}`] },
    { tag: 1049, type: 8, value: req.map((r) => r[0]) }, { tag: 1048, type: 4, value: req.map((r) => r[1]) }, { tag: 1050, type: 8, value: req.map((r) => r[2]) },
  ]);
  return Buffer.concat([lead, sig, pad, main, Buffer.from("payload-placeholder")]);
}
