import { readFileSync } from "node:fs";
import { Readable } from "node:stream";
import * as zlib from "node:zlib";
import { describe, expect, it } from "vitest";
import { readDeb, readRpm } from "../src/pkginfo.js";
import { buildRpm } from "./rpm-fixture.js";

const deb = (ext: string) => Readable.from([readFileSync(new URL(`./fixtures/bench-tool_${ext}.deb`, import.meta.url))]);

describe("reading .deb files", () => {
  for (const ext of ["gz", "xz", "zst"]) {
    // zstd needs Node 22.15 or later; the test machine may be older.
    it.skipIf(ext === "zst" && !("zstdDecompressSync" in zlib))(`reads the control file from a ${ext}-compressed package`, async () => {
      const info = await readDeb(deb(ext));
      expect(info).toMatchObject({ name: "bench-tool", version: "1.2.0-1", architecture: "amd64" });
      expect(info.control).toContain("Depends: libc6 (>= 2.31), libssl3");
      expect(info.control).toContain(" Controls the bench rig from the command line.");
    });
  }

  it("reads it even when the file arrives in tiny pieces", async () => {
    const bytes = readFileSync(new URL("./fixtures/bench-tool_xz.deb", import.meta.url));
    const pieces = Array.from({ length: Math.ceil(bytes.length / 7) }, (_, i) => bytes.subarray(i * 7, i * 7 + 7));
    expect((await readDeb(Readable.from(pieces))).name).toBe("bench-tool");
  });

  it("rejects files that aren't packages", async () => {
    await expect(readDeb(Readable.from([Buffer.from("hello world, definitely not a package at all")]))).rejects.toThrow(/Not a .deb/);
    await expect(readDeb(Readable.from([readFileSync(new URL("./fixtures/bench-tool_gz.deb", import.meta.url)).subarray(0, 100)]))).rejects.toThrow();
  });
});

describe("reading .rpm files", () => {
  it("reads the name, version, size and dependencies", async () => {
    const info = await readRpm(Readable.from([buildRpm({ name: "bench-tool", version: "1.2.0", release: "1", arch: "x86_64" })]));
    expect(info).toMatchObject({ name: "bench-tool", version: "1.2.0", release: "1", arch: "x86_64", epoch: "0", license: "MIT", installedSize: 20480, archiveSize: 123456, buildTime: 1_700_000_000 });
    expect(info.provides.map((p) => p.name)).toEqual(["bench-tool", "bench-tool(x86-64)"]);
    expect(info.provides[0]).toMatchObject({ flags: "EQ", epoch: "0", ver: "1.2.0", rel: "1" });
    // rpmlib() requirements are the package manager's own business, and versionless ones stay versionless.
    expect(info.requires.map((r) => r.name)).toEqual(["/bin/sh", "libc.so.6()(64bit)", "bench-lib"]);
    expect(info.requires[0]).toMatchObject({ flags: null, ver: null });
    expect(info.requires[2]).toMatchObject({ flags: "GE", ver: "1.0", rel: "1" });
  });

  it("finds where the header starts and ends so clients can fetch just it", async () => {
    const bytes = buildRpm({ name: "x", version: "1", release: "1", arch: "noarch" });
    const info = await readRpm(Readable.from([bytes]));
    expect(bytes.readUInt32BE(info.headerStart)).toBe(0x8eade801);
    expect(bytes.subarray(info.headerEnd).toString()).toBe("payload-placeholder");
  });

  it("rejects other files", async () => {
    await expect(readRpm(Readable.from([Buffer.alloc(200)]))).rejects.toThrow(/Not an .rpm/);
  });
});
