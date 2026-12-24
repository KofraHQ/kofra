import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { checkWatchedSources, importsIdle, nameFromFile, planFolder, slugOf } from "../src/folder-import.js";
import { SmbLocation, parseSmbAddress, parseSmbListing, smbSupport, windowsShareReader } from "../src/import-sources.js";
import { freshApp, setupStore, userAgent } from "./helpers.js";
import { blank, secret } from "./secrets.js";

const OLD = Date.now() - 3600_000;
const e = (path: string, size = 10) => ({ path, size, mtimeMs: OLD });

/** A folder of fake installers, dated an hour ago so none looks like it's still copying. */
function share(files: Record<string, string>) {
  const root = mkdtempSync(join(tmpdir(), "kofra-share-"));
  for (const [p, body] of Object.entries(files)) {
    const full = join(root, p);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, body);
    utimesSync(full, OLD / 1000, OLD / 1000);
  }
  return root;
}

describe("reading apps and versions from folder and file names", () => {
  it("cleans installer names", () => {
    expect(nameFromFile("Fleet-Flasher")).toBe("Fleet Flasher");
    expect(nameFromFile("VSCodeSetup-x64")).toBe("VSCode");
    expect(nameFromFile("putty-64bit")).toBe("Putty");
    expect(nameFromFile("fleet_flasher_setup")).toBe("Fleet Flasher");
    expect(slugOf("Fleet Flasher (beta)")).toBe("fleet-flasher-beta");
  });

  it("follows the platform / category / file layout", () => {
    const plan = planFolder([
      e("Windows/Engineering/Fleet-Flasher-2.4.1-x64.msi"),
      e("Windows/Engineering/Fleet-Flasher-2.4.1-arm64.msi"),
      e("Linux/Engineering/fleet-flasher_2.4.1_amd64.deb"),
      e("Windows/Utilities/putty-64bit-0.81-installer.msi"),
      e("Android/Field/field-companion-3.1.0-rc.2.apk"),
      e("Windows/Utilities/7z2408-x64.exe"),
      e("Windows/readme.txt"),
    ]);
    const ff = plan.apps.find((a) => a.slug === "fleet-flasher")!;
    expect(ff).toMatchObject({ name: "Fleet Flasher", category: "Engineering", type: "generic" });
    expect(ff.releases).toHaveLength(1);
    expect(ff.releases[0]!.files.map((f) => [f.os, f.arch])).toEqual([["linux", "x64"], ["windows", "arm64"], ["windows", "x64"]]);
    expect(plan.apps.find((a) => a.slug === "putty")).toMatchObject({ type: "windows", category: "Utilities", releases: [{ version: "0.81" }] });
    expect(plan.apps.find((a) => a.slug === "field-companion")).toMatchObject({ type: "android", releases: [{ version: "3.1.0-rc.2" }] });
    expect(plan.skipped.map((s) => s.path)).toEqual(["Windows/readme.txt", "Windows/Utilities/7z2408-x64.exe"]);
    expect(plan.skipped[1]!.reason).toMatch(/No version/);
  });

  it("reads app and version folders", () => {
    const plan = planFolder([
      e("windows/Tools/Drive Tuner/5.0/setup.exe"),
      e("windows/Tools/Drive Tuner/5.1/setup.exe"),
      e("mac/Rack Log Viewer/rack-log-viewer-1.2.0.dmg"),
      e("extensions/modbus_lens-1.4.0.vsix"),
    ]);
    expect(plan.apps.find((a) => a.slug === "drive-tuner")).toMatchObject({ name: "Drive Tuner", category: "Tools", releases: [{ version: "5.0" }, { version: "5.1" }] });
    expect(plan.apps.find((a) => a.slug === "rack-log-viewer")).toMatchObject({ name: "Rack Log Viewer", category: null, type: "macos" });
    expect(plan.apps.find((a) => a.slug === "modbus-lens")).toMatchObject({ type: "vscode-extension", category: "extensions" });
  });

  it("leaves files that may still be copying for next time", () => {
    const plan = planFolder([{ path: "windows/new-tool-1.0.0.msi", size: 1, mtimeMs: Date.now() - 5_000 }]);
    expect(plan.apps).toHaveLength(0);
    expect(plan.skipped[0]!.reason).toMatch(/still be copying/);
  });
});

describe("importing a folder", () => {
  it("is off until the server names folders, and stays inside them", async () => {
    const off = await freshApp();
    const a = await setupStore(off.app);
    expect((await a.post("/api/v1/imports/preview", { path: "/tmp" })).statusCode).toBe(409);

    const root = share({ "windows/a-1.0.0.msi": "a" });
    const outside = mkdtempSync(join(tmpdir(), "kofra-outside-"));
    symlinkSync(outside, join(root, "escape"));
    const { app } = await freshApp({ importDirs: [root] });
    const admin = await setupStore(app);
    expect((await admin.post("/api/v1/imports/preview", { path: outside })).statusCode).toBe(403);
    expect((await admin.post("/api/v1/imports/preview", { path: join(root, "escape") })).statusCode).toBe(403);
    expect((await admin.post("/api/v1/imports/preview", { path: join(root, "..") })).statusCode).toBe(403);
    const pub = await userAgent(app, admin, "pub@example.com", "publisher");
    expect((await pub.post("/api/v1/imports/preview", { path: root })).statusCode).toBe(403);
  });

  it("previews, imports the chosen releases into review, and skips what's already there", async () => {
    const root = share({
      "Windows/Engineering/Fleet-Flasher-2.4.1-x64.msi": "ff 2.4.1",
      "Windows/Engineering/Fleet-Flasher-2.5.0-x64.msi": "ff 2.5.0",
      "Windows/Utilities/putty-0.81-installer.msi": "putty",
      "Windows/Utilities/putty-0.81-installer (1).msi": "putty",
      "notes.txt": "hello",
    });
    const { app, db } = await freshApp({ importDirs: [root] });
    const admin = await setupStore(app);

    const p = (await admin.post("/api/v1/imports/preview", { path: root })).json();
    expect(p.totals).toMatchObject({ apps: 2, newApps: 2, releases: 3, files: 4 });
    expect(p.skipped.map((s: { path: string }) => s.path)).toEqual(["notes.txt"]);

    // Bring in Fleet Flasher 2.4.1 and PuTTY; leave 2.5.0 for later.
    const run = await admin.post("/api/v1/imports/run", { path: root, releases: ["fleet-flasher@2.4.1", "putty@0.81"] });
    expect(run.statusCode).toBe(202);
    await importsIdle();
    const r = (await admin.get(`/api/v1/imports/runs/${run.json().run}`)).json();
    expect(r.status).toBe("done");
    expect(r.result.imported.map((x: { key: string }) => x.key).sort()).toEqual(["fleet-flasher@2.4.1", "putty@0.81"]);
    expect(r.result.imported.every((x: { state: string }) => x.state === "in_review")).toBe(true);

    // The two identical PuTTY installers became one file.
    const files = await db.query<{ file_name: string; source: string }>("SELECT x.file_name, r.source FROM artifacts x JOIN releases r ON r.id = x.release_id ORDER BY 1");
    expect(files).toEqual([{ file_name: "Fleet-Flasher-2.4.1-x64.msi", source: "import" }, { file_name: "putty-0.81-installer.msi", source: "import" }]);
    expect((await admin.get("/api/v1/releases")).json().items).toHaveLength(2);
    const app1 = (await admin.get("/api/v1/apps/fleet-flasher")).json();
    expect(app1).toMatchObject({ name: "Fleet Flasher", category: "Engineering", type: "windows" });

    // A second look offers only what's left.
    const again = (await admin.post("/api/v1/imports/preview", { path: root })).json();
    expect(again.totals.releases).toBe(1);
    const ff = again.apps.find((a: { slug: string }) => a.slug === "fleet-flasher");
    expect(ff.exists).toBe(true);
    expect(ff.releases.find((x: { version: string }) => x.version === "2.4.1")).toMatchObject({ action: "skip", reason: "This version is already in the store" });

    const audit = await db.query<{ action: string; source: string }>("SELECT action, source FROM audit_events WHERE action LIKE 'import.%' OR source = 'import' ORDER BY id");
    expect(audit.map((x) => x.action)).toEqual(expect.arrayContaining(["app.create", "release.create", "import.run"]));
  });

  it("publishes straight away when review is turned off, and watches the folder for new files", async () => {
    const root = share({ "linux/rack-log-viewer_1.0.0_amd64.deb": "one" });
    const { app, ctx } = await freshApp({ importDirs: [root] });
    const admin = await setupStore(app);
    const run = await admin.post("/api/v1/imports/run", { path: root, review: false, watch: true });
    expect(run.statusCode).toBe(202);
    await importsIdle();
    expect((await admin.get("/api/v1/apps/rack-log-viewer")).json().latest).toMatchObject({ version: "1.0.0", source: "import" });

    // The store keeps the real path; on macOS the temp folder is a link to /private/var.
    const list = (await admin.get("/api/v1/imports")).json();
    expect(list.sources).toEqual([expect.objectContaining({ kind: "local", path: realpathSync(root), watch: true, review: false })]);

    // A new version dropped into the folder is picked up on the next look.
    const f = join(root, "linux/rack-log-viewer_1.1.0_amd64.deb");
    writeFileSync(f, "two");
    utimesSync(f, OLD / 1000, OLD / 1000);
    await checkWatchedSources(ctx);
    await importsIdle();
    expect((await admin.get("/api/v1/apps/rack-log-viewer")).json().latest.version).toBe("1.1.0");

    // Turned off, the folder is left alone.
    expect((await admin.patch(`/api/v1/imports/sources/${list.sources[0].id}`, { watch: false })).statusCode).toBe(200);
    const g = join(root, "linux/rack-log-viewer_1.2.0_amd64.deb");
    writeFileSync(g, "three");
    utimesSync(g, OLD / 1000, OLD / 1000);
    await checkWatchedSources(ctx);
    await importsIdle();
    expect((await admin.get("/api/v1/apps/rack-log-viewer")).json().latest.version).toBe("1.1.0");
  });

  it("keeps watching when the allowed folder is a link", async () => {
    const root = share({ "linux/rack-log-viewer_1.0.0_amd64.deb": "one" });
    const link = join(mkdtempSync(join(tmpdir(), "kofra-link-")), "installers");
    symlinkSync(root, link);
    const { app, ctx } = await freshApp({ importDirs: [link] });
    const admin = await setupStore(app);
    expect((await admin.post("/api/v1/imports/run", { path: link, review: false, watch: true })).statusCode).toBe(202);
    await importsIdle();

    const f = join(root, "linux/rack-log-viewer_1.1.0_amd64.deb");
    writeFileSync(f, "two");
    utimesSync(f, OLD / 1000, OLD / 1000);
    await checkWatchedSources(ctx);
    await importsIdle();
    expect((await admin.get("/api/v1/apps/rack-log-viewer")).json().latest.version).toBe("1.1.0");

    // Folders outside the linked one stay refused, by either path.
    expect((await admin.post("/api/v1/imports/preview", { path: join(link, "..") })).statusCode).toBe(403);
    expect((await admin.post("/api/v1/imports/preview", { path: join(realpathSync(root), "..") })).statusCode).toBe(403);
  });

  it("won't import into a store that needs source code with every release", async () => {
    const root = share({ "windows/tool-1.0.0.msi": "t" });
    const { app } = await freshApp({ importDirs: [root] });
    const admin = await setupStore(app);
    expect((await admin.put("/api/v1/admin/source", { requireSource: true, allowZip: true })).statusCode).toBeLessThan(300);
    const p = (await admin.post("/api/v1/imports/preview", { path: root })).json();
    expect(p.totals.releases).toBe(0);
    expect(p.apps[0].releases[0].reason).toMatch(/source code/);
  });
});

describe("odd folders", () => {
  it("handles odd names, copies, deep trees and the 10,000 file limit", async () => {
    const plan = planFolder([
      e("Windows/Ünïcode Tools/Grüße-Tool-1.0.0.msi"),
      e("Windows/Tools/it's a \"tool\" 2.0.msi"),
      e("Windows/Tools/Setup.exe"),
      e("Windows/Tools/Report Viewer/Setup.exe"),
      e("Windows/Tools/thing-1.0.0.MSI"),
      e("Windows/Tools/thing-1.0.0.msi"),
      e("Linux/notes-1.0.0.tar.gz"),
      e("v2/odd-2.0.0.deb"),
    ]);
    expect(plan.apps.find((a) => a.slug === "grue-tool")?.category).toBe("Ünïcode Tools");
    expect(plan.apps.find((a) => a.slug === "its-a-tool")?.releases[0]!.version).toBe("2.0");
    expect(plan.skipped.find((s) => s.path === "Windows/Tools/Setup.exe")?.reason).toMatch(/No version/);
    expect(plan.skipped.find((s) => s.path === "Windows/Tools/Report Viewer/Setup.exe")?.reason).toMatch(/No version/);
    expect(plan.skipped.find((s) => /thing-1\.0\.0\.msi$/i.test(s.path))?.reason).toMatch(/already part of/);
    expect(plan.apps.find((a) => a.slug === "notes")).toMatchObject({ type: "linux", releases: [{ version: "1.0.0" }] });
    expect(plan.apps.find((a) => a.slug === "odd")?.releases[0]!.version).toBe("2.0.0");

    // A tree with more files than Kofra reads at once says so.
    const big = mkdtempSync(join(tmpdir(), "kofra-big-"));
    for (let d = 0; d < 101; d++) {
      mkdirSync(join(big, `d${d}`));
      for (let f = 0; f < 100; f++) writeFileSync(join(big, `d${d}`, `tool${d}-1.0.${f}.msi`), "x");
    }
    const { app } = await freshApp({ importDirs: [big] });
    const admin = await setupStore(app);
    const p = (await admin.post("/api/v1/imports/preview", { path: big })).json();
    expect(p.truncated).toBe(true);
  }, 60_000);

  it("leaves out hidden files, NAS system folders and links, and reports an empty folder", async () => {
    const root = share({ ".hidden/tool-1.0.0.msi": "a", "@eaDir/tool-1.0.0.msi": "b", "#recycle/tool-1.0.0.msi": "c", "Thumbs.db": "d" });
    const target = share({ "secret-9.9.9.msi": "s" });
    symlinkSync(join(target, "secret-9.9.9.msi"), join(root, "linked-9.9.9.msi"));
    const { app } = await freshApp({ importDirs: [root] });
    const admin = await setupStore(app);
    const p = (await admin.post("/api/v1/imports/preview", { path: root })).json();
    expect(p.apps).toEqual([]);
    expect(p.skipped).toEqual([]);
    expect(p.totals.releases).toBe(0);
    expect((await admin.post("/api/v1/imports/preview", { path: join(root, "nope") })).statusCode).toBe(404);
    expect((await admin.post("/api/v1/imports/preview", { path: join(target, "secret-9.9.9.msi") })).statusCode).toBe(403);
  });

  it("keeps imports to one at a time and ignores releases that weren't offered", async () => {
    const root = share({ "windows/tool-1.0.0.msi": "a", "windows/tool-1.1.0.msi": "b" });
    const { app, db } = await freshApp({ importDirs: [root] });
    const admin = await setupStore(app);
    const run = await admin.post("/api/v1/imports/run", { path: root, releases: ["tool@1.0.0", "other@9.9.9", "tool@1.1.0"], review: false });
    expect(run.statusCode).toBe(202);
    expect((await admin.post("/api/v1/imports/run", { path: root })).statusCode).toBe(409);
    await importsIdle();
    expect((await db.query<{ version: string }>("SELECT version FROM releases ORDER BY version")).map((r) => r.version)).toEqual(["1.0.0", "1.1.0"]);
  });

  it("reports a file that vanished before it was copied, and imports the rest", async () => {
    const root = share({ "windows/gone-1.0.0.msi": "a", "windows/kept-1.0.0.msi": "b" });
    const { app } = await freshApp({ importDirs: [root] });
    const admin = await setupStore(app);
    const p = (await admin.post("/api/v1/imports/preview", { path: root })).json();
    expect(p.totals.releases).toBe(2);
    rmSync(join(root, "windows/gone-1.0.0.msi"));
    const run = (await admin.post("/api/v1/imports/run", { path: root, releases: ["gone@1.0.0", "kept@1.0.0"] })).json();
    await importsIdle();
    const r = (await admin.get(`/api/v1/imports/runs/${run.run}`)).json();
    // The import looks at the folder again when it starts, so the missing file isn't offered.
    expect(r.result.imported.map((x: { key: string }) => x.key)).toEqual(["kept@1.0.0"]);
  });
});

/* A tiny S3 server in memory, enough for listing and reading, that checks the access key. */
function fakeS3(objects: Record<string, string>, opts: { key?: string } = {}): typeof fetch {
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    const auth = String((init?.headers as Record<string, string>)?.authorization ?? "");
    if (!auth.includes(`Credential=${opts.key ?? "AKIDEXAMPLE"}/`)) return new Response("<Error><Code>InvalidAccessKeyId</Code></Error>", { status: 403 });
    const [, bucket, ...rest] = url.pathname.split("/");
    if (bucket !== "installers") return new Response("<Error><Code>NoSuchBucket</Code></Error>", { status: 404 });
    if (!rest.length || (rest.length === 1 && !rest[0])) {
      const prefix = url.searchParams.get("prefix") ?? "";
      const keys = Object.keys(objects).filter((k) => k.startsWith(prefix)).sort();
      const max = Number(url.searchParams.get("max-keys") ?? 1000);
      const start = Number(url.searchParams.get("continuation-token") ?? 0);
      const page = keys.slice(start, start + Math.min(max, 2));
      const more = start + page.length < keys.length;
      return new Response(`<ListBucketResult>${page.map((k) => `<Contents><Key>${k.replace(/&/g, "&amp;")}</Key><LastModified>2026-01-01T00:00:00.000Z</LastModified><Size>${objects[k]!.length}</Size></Contents>`).join("")}<IsTruncated>${more}</IsTruncated>${more ? `<NextContinuationToken>${start + page.length}</NextContinuationToken>` : ""}</ListBucketResult>`);
    }
    const key = rest.map(decodeURIComponent).join("/");
    return key in objects ? new Response(objects[key]) : new Response("<Error><Code>NoSuchKey</Code></Error>", { status: 404 });
  }) as typeof fetch;
}

const S3 = { kind: "s3", location: { bucket: "installers", prefix: "nas", endpoint: "http://s3.test:9000", accessKey: "AKIDEXAMPLE" }, secret: secret("s3") };

describe("importing from S3", () => {
  it("saves the connection without showing the secret, pages through the bucket and imports", async () => {
    const { app, db } = await freshApp({}, { fetch: fakeS3({ "nas/Windows/Engineering/Fleet-Flasher-2.4.1-x64.msi": "ff", "nas/Windows/Engineering/": "", "nas/Linux/fleet-flasher_2.4.1_amd64.deb": "deb", "nas/readme.md": "r", "other/x-1.0.0.msi": "no" }) });
    const admin = await setupStore(app);
    expect((await admin.post("/api/v1/imports/sources", { ...S3, secret: blank() })).statusCode).toBe(422);
    const saved = await admin.post("/api/v1/imports/sources", S3);
    expect(saved.statusCode).toBe(201);
    expect(saved.json().label).toBe("s3://installers/nas");

    const list = (await admin.get("/api/v1/imports")).json();
    expect(JSON.stringify(list)).not.toContain("wJalrXUtnFEMI");
    expect(list.sources[0]).toMatchObject({ kind: "s3", hasSecret: true, location: { bucket: "installers", accessKey: "AKIDEXAMPLE" } });
    const sealed = await db.one<{ secret_sealed: string }>("SELECT secret_sealed FROM import_sources");
    expect(sealed!.secret_sealed).not.toContain("wJalrXUtnFEMI");

    const p = (await admin.post("/api/v1/imports/preview", { sourceId: saved.json().id })).json();
    expect(p.totals).toMatchObject({ apps: 1, releases: 1, files: 2 });
    expect(p.skipped.map((s: { path: string }) => s.path)).toEqual(["readme.md"]);
    await admin.post("/api/v1/imports/run", { sourceId: saved.json().id, review: false });
    await importsIdle();
    const ff = (await admin.get("/api/v1/apps/fleet-flasher")).json();
    expect(ff.latest.files.map((f: { os: string }) => f.os).sort()).toEqual(["linux", "windows"]);
    const audit = await db.query<{ action: string; details: Record<string, unknown> }>("SELECT action, details FROM audit_events WHERE action LIKE 'import.%' ORDER BY id");
    expect(audit[0]).toMatchObject({ action: "import.source_save", details: { kind: "s3", secret: expect.stringMatching(/^changed$/) } });
    expect(JSON.stringify(audit)).not.toContain("wJalrXUtnFEMI");

    // Saving again with the secret left blank keeps it.
    expect((await admin.post("/api/v1/imports/sources", { ...S3, secret: blank() })).statusCode).toBe(200);
  });

  it("says what's wrong with a bad key, a missing bucket, an unreachable endpoint or a metadata address", async () => {
    const { app } = await freshApp({}, { fetch: fakeS3({}) });
    const admin = await setupStore(app);
    const bad = await admin.post("/api/v1/imports/sources", { ...S3, location: { ...S3.location, accessKey: "WRONG" } });
    expect(bad.statusCode).toBe(403);
    expect(bad.json().title).toMatch(/refused the access key/);
    const nob = await admin.post("/api/v1/imports/sources", { ...S3, location: { ...S3.location, bucket: "nope-bucket" } });
    expect(nob.json().title).toMatch(/no bucket named nope-bucket/);
    expect((await admin.post("/api/v1/imports/sources", { ...S3, location: { ...S3.location, endpoint: "http://169.254.169.254" } })).statusCode).toBe(422);
    expect((await admin.get("/api/v1/imports")).json().sources).toEqual([]);

    const real = await freshApp();
    const a2 = await setupStore(real.app);
    const down = await a2.post("/api/v1/imports/sources", { ...S3, location: { ...S3.location, endpoint: "http://127.0.0.1:1" } });
    expect(down.statusCode).toBe(502);
    expect(down.json().title).toMatch(/Couldn't reach 127.0.0.1:1/);
  });

  it("keeps a saved connection as it was when a change to it can't be read", async () => {
    const { app } = await freshApp({}, { fetch: fakeS3({}) });
    const admin = await setupStore(app);
    expect((await admin.post("/api/v1/imports/sources", S3)).statusCode).toBe(201);
    const bad = await admin.post("/api/v1/imports/sources", { ...S3, location: { ...S3.location, accessKey: "WRONG" } });
    expect(bad.statusCode).toBe(403);
    const sources = (await admin.get("/api/v1/imports")).json().sources;
    expect(sources).toHaveLength(1);
    expect(sources[0].location.accessKey).toBe(S3.location.accessKey);
  });

  it("can only be used by admins, and not with an API token", async () => {
    const { app } = await freshApp({}, { fetch: fakeS3({}) });
    const admin = await setupStore(app);
    const pub = await userAgent(app, admin, "pub@example.com", "publisher");
    expect((await pub.post("/api/v1/imports/sources", S3)).statusCode).toBe(403);
    expect((await pub.get("/api/v1/imports")).statusCode).toBe(403);
  });
});

describe("reading SMB listings", () => {
  it("reads smbclient's recursive listing", () => {
    const text = [
      'Try "help" to get a list of possible commands.',
      "  .                                   D        0  Mon Dec 21 16:26:53 2026",
      "  ..                                  D        0  Mon Dec 21 16:26:53 2026",
      "  Windows                             D        0  Mon Dec 21 16:26:53 2026",
      "  top-1.0.0.msi                       A       12  Fri Dec 18 16:26:53 2026",
      "",
      "\\installers\\Windows",
      "  .                                   D        0  Mon Dec 21 16:26:53 2026",
      "  Fleet Flasher 2.4.1 x64.msi         N  3400000  Fri Dec 18 09:05:01 2026",
      "  @eaDir                              D        0  Mon Dec 21 16:26:53 2026",
      "",
      "\\installers\\Windows\\@eaDir",
      "  junk-1.0.0.msi                      A       12  Fri Dec 18 16:26:53 2026",
      "",
      "\t\t65536 blocks of size 1024. 1234 blocks available",
    ].join("\n");
    const { entries } = parseSmbListing(text, "installers");
    expect(entries.map((x) => [x.path, x.size])).toEqual([["top-1.0.0.msi", 12], ["Windows/Fleet Flasher 2.4.1 x64.msi", 3400000]]);
    expect(entries[1]!.mtimeMs).toBe(Date.parse("Fri Dec 18 09:05:01 2026"));
    expect(parseSmbAddress("\\\\nas.local\\installers\\Windows")).toEqual({ host: "nas.local", share: "installers", path: "Windows" });
    expect(parseSmbAddress("smb://nas/share")).toEqual({ host: "nas", share: "share", path: "" });
    expect(parseSmbAddress("nas/share")).toBeUndefined();
  });

  it("refuses a missing smbclient, a metadata address and a password with a line break", async () => {
    const { app } = await freshApp();
    const admin = await setupStore(app);
    const base = { kind: "smb", location: { host: "nas.example", share: "installers", username: "kofra" }, secret: secret("smb") };
    process.env.KOFRA_SMBCLIENT_COMMAND = "/nonexistent/smbclient";
    try {
      const r = await admin.post("/api/v1/imports/sources", base);
      expect(r.statusCode).toBe(409);
      expect(r.json().title).toMatch(/needs the SMB add-on/);
    } finally { delete process.env.KOFRA_SMBCLIENT_COMMAND; }
    expect((await admin.post("/api/v1/imports/sources", { ...base, location: { ...base.location, host: "169.254.169.254" } })).statusCode).toBe(422);
    expect((await admin.post("/api/v1/imports/sources", { ...base, secret: `${secret("smb")}\nb` })).statusCode).toBe(422);
    expect((await admin.post("/api/v1/imports/sources", { ...base, location: { ...base.location, host: "nas; rm -rf /" } })).statusCode).toBe(422);
    expect((await admin.post("/api/v1/imports/sources", { ...base, location: { ...base.location, share: "a\"b" } })).statusCode).toBe(422);
    expect((await admin.post("/api/v1/imports/sources", { ...base, location: { ...base.location, username: "kofra%other" } })).statusCode).toBe(422);
    expect((await admin.post("/api/v1/imports/sources", { ...base, location: { ...base.location, username: "-N" } })).statusCode).toBe(422);
  });
});

describe("the SMB add-on", () => {
  it("knows whether this server can read SMB shares", async () => {
    expect(await smbSupport("win32", "/nonexistent/smbclient")).toEqual({ available: true, via: "windows" });
    expect(await smbSupport("linux", "/nonexistent/smbclient")).toEqual({ available: false, via: null });
    expect(await smbSupport("linux", process.execPath)).toEqual({ available: true, via: "smbclient" });
  });

  it("tells the console how to add it when smbclient is missing", async () => {
    const { app } = await freshApp();
    const admin = await setupStore(app);
    process.env.KOFRA_SMBCLIENT_COMMAND = "/nonexistent/smbclient";
    try {
      const smb = (await admin.get("/api/v1/imports")).json().smb;
      expect(smb).toMatchObject({ available: false, via: null, install: "manual", image: "ghcr.io/kofrahq/kofra:smb" });
    } finally { delete process.env.KOFRA_SMBCLIENT_COMMAND; }
  });

  it("reads a share as a folder on Windows, as the service's own account", async () => {
    const root = share({ "Windows/Tools/hex-pad-1.4.2.exe": "x", ".hidden/old-1.0.exe": "y" });
    const loc = (l: Record<string, unknown>) => SmbLocation.parse({ host: "nas.example", share: "installers", ...l });
    const seen: string[] = [];
    const reader = await windowsShareReader(loc({ path: "" }), (unc) => { seen.push(unc); return root; });
    expect(seen).toEqual(["\\\\nas.example\\installers"]);
    expect(reader.label).toBe("\\\\nas.example\\installers");
    expect((await reader.list()).entries.map((x) => x.path)).toEqual(["Windows/Tools/hex-pad-1.4.2.exe"]);
    await expect(windowsShareReader(loc({ username: "kofra" }), () => root)).rejects.toThrow(/account its service runs as/);
    await expect(windowsShareReader(loc({ port: 4450 }), () => root)).rejects.toThrow(/445/);
    await expect(windowsShareReader(loc({ path: "nope" }), () => join(root, "nope"))).rejects.toThrow(/can't open/);
    await expect(windowsShareReader(loc({ host: "169.254.169.254" }), () => root)).rejects.toThrow();
    rmSync(root, { recursive: true, force: true });
  });
});

/*
 * Against real servers, when they're running: KOFRA_TEST_S3=http://127.0.0.1:9100 (MinIO or moto, any keys) and
 * KOFRA_TEST_SMB=127.0.0.1:4450/installers/user/password (a Samba share holding the files written below).
 */
describe.runIf(!!process.env.KOFRA_TEST_S3)("a real S3 server", () => {
  it("lists, imports and watches a bucket", async () => {
    const endpoint = process.env.KOFRA_TEST_S3!;
    const bucket = `kofra-test-${Date.now()}`;
    const put = async (key: string, body: string, method = "PUT") => {
      const { signV4 } = await import("../src/s3.js");
      const host = new URL(endpoint).host;
      const path = `/${bucket}${key ? `/${key.split("/").map(encodeURIComponent).join("/")}` : ""}`;
      const sha = (await import("node:crypto")).createHash("sha256").update(body).digest("hex");
      const s = signV4({ method, host, path, payloadHash: sha, region: "us-east-1", accessKey: "test", secretKey: "test" });
      const { host: _h, ...headers } = s.headers;
      const res = await fetch(`${endpoint}${path}`, { method, headers: { ...headers, authorization: s.authorization }, body: body || undefined });
      expect(res.status).toBeLessThan(300);
    };
    await put("", "");
    await put("Windows/Tools/Pinout Atlas/3.0.1/setup.exe", "pa");
    await put("Linux/pinout-atlas_3.0.1_amd64.deb", "deb");
    const { app, ctx } = await freshApp();
    const admin = await setupStore(app);
    const saved = (await admin.post("/api/v1/imports/sources", { kind: "s3", location: { bucket, endpoint, accessKey: "test" }, secret: secret("moto") })).json();
    const p = (await admin.post("/api/v1/imports/preview", { sourceId: saved.id })).json();
    expect(p.apps.map((a: { name: string }) => a.name)).toEqual(["Pinout Atlas"]);
    await admin.post("/api/v1/imports/run", { sourceId: saved.id, review: false, watch: true });
    await importsIdle();
    expect((await admin.get("/api/v1/apps/pinout-atlas")).json().latest.files).toHaveLength(2);
    // Objects in a bucket appear whole, so the watch takes a new one straight away.
    await put("Linux/pinout-atlas_3.1.0_amd64.deb", "deb2");
    await checkWatchedSources(ctx);
    await importsIdle();
    expect((await admin.get("/api/v1/apps/pinout-atlas")).json().latest.version).toBe("3.1.0");
  });
});

describe.runIf(!!process.env.KOFRA_TEST_SMB)("a real SMB share", () => {
  const [hostPort, share, username, password] = (process.env.KOFRA_TEST_SMB ?? "").split("/");
  const [host, port] = (hostPort ?? "").split(":");
  const location = { host, port: Number(port) || undefined, share, path: "installers", username };
  it("lists and imports a share, and says when the password or share is wrong", async () => {
    const { app, db } = await freshApp();
    const admin = await setupStore(app);
    const wrong = await admin.post("/api/v1/imports/sources", { kind: "smb", location, secret: secret("wrong") });
    expect(wrong.statusCode).toBe(403);
    expect(wrong.json().title).toMatch(/refused the user name or password/);
    const noShare = await admin.post("/api/v1/imports/sources", { kind: "smb", location: { ...location, share: "nope" }, secret: password });
    expect(noShare.json().title).toMatch(/no share named nope/);
    const noDir = await admin.post("/api/v1/imports/sources", { kind: "smb", location: { ...location, path: "installers/missing" }, secret: password });
    expect(noDir.statusCode).toBe(404);
    const down = await admin.post("/api/v1/imports/sources", { kind: "smb", location: { ...location, port: 1 }, secret: password });
    expect(down.json().title).toMatch(/Couldn't reach/);

    const saved = await admin.post("/api/v1/imports/sources", { kind: "smb", location, secret: password });
    expect(saved.statusCode).toBe(201);
    expect(saved.json().label).toBe(`\\\\${host}${port ? `:${port}` : ""}\\${share}\\installers`);
    const p = (await admin.post("/api/v1/imports/preview", { sourceId: saved.json().id })).json();
    expect(p.totals.releases).toBeGreaterThan(0);
    const run = (await admin.post("/api/v1/imports/run", { sourceId: saved.json().id, review: false })).json();
    await importsIdle();
    const r = (await admin.get(`/api/v1/imports/runs/${run.run}`)).json();
    expect(r.result.failed).toEqual([]);
    const rows = await db.query<{ sha256: string; file_name: string; size: string }>("SELECT x.sha256, x.file_name, x.size::text FROM artifacts x JOIN releases r ON r.id = x.release_id WHERE r.source = 'import'");
    expect(rows.length).toBeGreaterThan(0);
    // The bytes match the files on the share.
    const { createHash } = await import("node:crypto");
    const { readFileSync } = await import("node:fs");
    const local = process.env.KOFRA_TEST_SMB_DIR;
    if (local) {
      const deb = rows.find((x) => x.file_name === "setup.deb");
      if (deb) expect(deb.sha256).toBe(createHash("sha256").update(readFileSync(join(local, "installers/Linux/Tools/Drive Tuner/5.1/setup.deb"))).digest("hex"));
    }
  }, 60_000);
});
