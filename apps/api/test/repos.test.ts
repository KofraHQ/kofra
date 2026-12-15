import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { buildRpm } from "./rpm-fixture.js";
import { freshApp, releaseForm, setupStore, userAgent } from "./helpers.js";

const basic = (token: string) => `Basic ${Buffer.from(`__token__:${token}`).toString("base64")}`;

async function setup(requireSignIn = false) {
  const { app } = await freshApp();
  const admin = await setupStore(app, { reviewMode: "auto", requireSignIn });
  const pub = await userAgent(app, admin, "pub@example.com", "publisher");
  const member = await userAgent(app, admin, "ana@example.com", "member");
  const made = await pub.post("/api/v1/apps", { slug: "bench-lib", name: "Bench Lib", type: "python", summary: "Rig helpers", description: "x" });
  expect(made.statusCode, made.body).toBe(201);
  const rel = await pub.post("/api/v1/apps/bench-lib/releases", releaseForm("1.2.0", { "bench_lib-1.2.0-py3-none-any.whl": "wheel bytes", "bench-lib-1.2.0.tar.gz": "sdist bytes", "notes.txt": "ignored" }));
  expect(rel.statusCode).toBe(201);
  return { app, admin, pub, member };
}

describe("pip index", () => {
  it("lists projects and links their Python files with checksums", async () => {
    const { app } = await setup();
    const root = await app.inject({ method: "GET", url: "/pypi/simple/" });
    expect(root.statusCode).toBe(200);
    expect(root.headers["content-type"]).toContain("text/html");
    expect(root.body).toContain('<a href="/pypi/simple/bench-lib/">bench-lib</a>');

    // PEP 503: any spelling of the name reaches the same project.
    const page = await app.inject({ method: "GET", url: "/pypi/simple/Bench_Lib/" });
    expect(page.statusCode).toBe(200);
    expect(page.body).toMatch(/href="\/download\/[0-9a-f-]{36}\/bench_lib-1\.2\.0-py3-none-any\.whl#sha256=[0-9a-f]{64}"/);
    expect(page.body).toContain("bench-lib-1.2.0.tar.gz");
    expect(page.body).not.toContain("notes.txt");
    expect((await app.inject({ method: "GET", url: "/pypi/simple/nothing/" })).statusCode).toBe(404);
    expect((await app.inject({ method: "GET", url: "/pypi/simple/bench-lib" })).statusCode).toBe(301);

    // The linked file downloads, by id with or without the name.
    const href = /href="([^"#]+\.whl)/.exec(page.body)![1]!;
    const file = await app.inject({ method: "GET", url: href });
    expect(file.statusCode).toBe(200);
    expect(file.body).toBe("wheel bytes");
  });

  it("asks for a token when sign-in is required, and read-only tokens work for members", async () => {
    const { app, member } = await setup(true);
    const anon = await app.inject({ method: "GET", url: "/pypi/simple/" });
    expect(anon.statusCode).toBe(401);
    expect(anon.headers["www-authenticate"]).toContain("Basic");

    const made = await member.post("/api/v1/tokens", { name: "pip", scopes: ["publish"] });
    expect(made.statusCode).toBe(201);
    const token = made.json().token as string;
    const ok = await app.inject({ method: "GET", url: "/pypi/simple/bench-lib/", headers: { authorization: basic(token) } });
    expect(ok.statusCode).toBe(200);
    // Members only ever get read-only tokens, and those can't change anything.
    expect((await app.inject({ method: "PUT", url: "/api/v1/apps/bench-lib/like", headers: { authorization: `Bearer ${token}` } })).statusCode).toBe(403);
    const href = /href="([^"#]+)/.exec(ok.body)![1]!;
    expect((await app.inject({ method: "GET", url: href, headers: { authorization: basic(token) } })).statusCode).toBe(200);
    expect((await app.inject({ method: "GET", url: "/pypi/simple/", headers: { authorization: basic("kfr_wrong") } })).statusCode).toBe(401);
  });

  it("keeps private apps out of the index for people who can't use them", async () => {
    const { app, admin, pub, member } = await setup();
    const team = (await admin.post("/api/v1/teams", { name: "Hardware" })).json();
    await admin.post(`/api/v1/teams/${team.id}/members`, { email: "pub@example.com" });
    await pub.patch("/api/v1/apps/bench-lib", { visibility: "request", teamIds: [team.id] });
    for (const who of [pub, member]) {
      const r = await who.get("/pypi/simple/bench-lib/");
      expect(r.statusCode).toBe(who === pub ? 200 : 404);
    }
    expect((await app.inject({ method: "GET", url: "/pypi/simple/" })).body).not.toContain("bench-lib");
  });
});

describe("APT and RPM repositories", () => {
  let db: Awaited<ReturnType<typeof freshApp>>["db"];
  const fixture = (n: string) => readFileSync(new URL(`./fixtures/${n}`, import.meta.url));
  async function withPackages() {
    const { app, db: database } = await freshApp();
    db = database;
    const admin = await setupStore(app, { reviewMode: "auto", requireSignIn: false });
    const pub = await userAgent(app, admin, "pub@example.com", "publisher");
    const member = await userAgent(app, admin, "ana@example.com", "member");
    await pub.post("/api/v1/apps", { slug: "bench-tool", name: "Bench Tool", type: "linux", summary: "s", description: "d" });
    const fd = new FormData();
    fd.append("version", "1.2.0");
    fd.append("files", new Blob([new Uint8Array(fixture("bench-tool_gz.deb"))]), "bench-tool_1.2.0-1_amd64.deb");
    fd.append("files", new Blob([new Uint8Array(buildRpm({ name: "bench-tool", version: "1.2.0", release: "1", arch: "x86_64" }))]), "bench-tool-1.2.0-1.x86_64.rpm");
    fd.append("files", new Blob(["not really a package"]), "broken_1.0_amd64.deb");
    expect((await pub.post("/api/v1/apps/bench-tool/releases", fd)).statusCode).toBe(201);
    return { app, admin, pub, member };
  }

  it("serves an APT repository with the package details, a Release file with matching hashes, and the files", async () => {
    const { app } = await withPackages();
    const packages = (await app.inject({ method: "GET", url: "/apt/Packages" })).body;
    expect(packages).toContain("Package: bench-tool\nVersion: 1.2.0-1\nArchitecture: amd64");
    expect(packages).toContain("Depends: libc6 (>= 2.31), libssl3");
    expect(packages).toMatch(/Filename: pool\/[0-9a-f-]{36}\/bench-tool_1\.2\.0-1_amd64\.deb\nSize: \d+\nSHA256: [0-9a-f]{64}/);
    expect(packages).not.toContain("broken"); // a file that isn't a package is left out, not fatal

    const gz = await app.inject({ method: "GET", url: "/apt/Packages.gz" });
    expect(gunzipSync(gz.rawPayload).toString()).toBe(packages);
    const release = (await app.inject({ method: "GET", url: "/apt/Release" })).body;
    const sum = (b: Buffer | string) => createHash("sha256").update(b).digest("hex");
    expect(release).toContain(` ${sum(packages)} ${Buffer.byteLength(packages)} Packages\n`);
    expect(release).toContain(` ${sum(gz.rawPayload)} ${gz.rawPayload.length} Packages.gz\n`);
    expect(release).toMatch(/^Origin: .+\nLabel: .+\nSuite: stable\nArchitectures: amd64\nDate: .+ UTC\nSHA256:/);

    const filename = /Filename: (\S+)/.exec(packages)![1]!;
    const file = await app.inject({ method: "GET", url: `/apt/${filename}` });
    expect(file.statusCode).toBe(200);
    expect(sum(file.rawPayload)).toBe(/SHA256: (\S+)/.exec(packages)![1]);
  });

  it("serves an RPM repository whose index points at a checksummed primary file", async () => {
    const { app } = await withPackages();
    const repomd = (await app.inject({ method: "GET", url: "/rpm/repodata/repomd.xml" })).body;
    const href = /<location href="(repodata\/[^"]+)"/.exec(repomd)![1]!;
    const gzSum = /<checksum type="sha256">([0-9a-f]{64})/.exec(repomd)![1]!;
    expect(href).toBe(`repodata/${gzSum}-primary.xml.gz`);

    const primaryGz = await app.inject({ method: "GET", url: `/rpm/${href}` });
    expect(primaryGz.statusCode).toBe(200);
    expect(createHash("sha256").update(primaryGz.rawPayload).digest("hex")).toBe(gzSum);
    const xml = gunzipSync(primaryGz.rawPayload).toString();
    expect(createHash("sha256").update(xml).digest("hex")).toBe(/<open-checksum type="sha256">([0-9a-f]{64})/.exec(repomd)![1]);
    expect(xml).toContain('packages="1"');
    expect(xml).toContain('<name>bench-tool</name><arch>x86_64</arch><version epoch="0" ver="1.2.0" rel="1"/>');
    expect(xml).toContain('<rpm:entry name="bench-lib" flags="GE" epoch="0" ver="1.0" rel="1"/>');
    expect(xml).not.toContain("rpmlib(");
    expect(xml).toMatch(/<rpm:header-range start="\d+" end="\d+"\/>/);

    const rpm = await app.inject({ method: "GET", url: `/rpm/${/<location href="(pool\/[^"]+)"/.exec(xml)![1]}` });
    expect(rpm.statusCode).toBe(200);
    expect((await app.inject({ method: "GET", url: `/rpm/repodata/${"0".repeat(64)}-primary.xml.gz` })).statusCode).toBe(404);
    expect((await app.inject({ method: "GET", url: "/rpm/repodata/evil.xml" })).statusCode).toBe(404);
  });

  it("applies the store's access rules, asks for a token, and counts installs per person", async () => {
    const { app, admin, pub, member } = await withPackages();
    const team = (await admin.post("/api/v1/teams", { name: "Hardware" })).json();
    await admin.post(`/api/v1/teams/${team.id}/members`, { email: "pub@example.com" });
    await pub.patch("/api/v1/apps/bench-tool", { visibility: "request", teamIds: [team.id] });
    for (const url of ["/apt/Packages", "/rpm/repodata/repomd.xml"]) {
      // Locked for people outside the team, open for people inside.
      const token = (await member.post("/api/v1/tokens", { name: "apt" })).json().token as string;
      const seen = await app.inject({ method: "GET", url, headers: { authorization: basic(token) } });
      expect(seen.statusCode).toBe(200);
    }
    const memberToken = (await member.post("/api/v1/tokens", { name: "apt2" })).json().token as string;
    expect((await app.inject({ method: "GET", url: "/apt/Packages", headers: { authorization: basic(memberToken) } })).body).toBe("");
    const pubToken = (await pub.post("/api/v1/tokens", { name: "apt" })).json().token as string;
    const listed = (await app.inject({ method: "GET", url: "/apt/Packages", headers: { authorization: basic(pubToken) } })).body;
    expect(listed).toContain("Package: bench-tool");
    const filename = /Filename: (\S+)/.exec(listed)![1]!;
    expect((await app.inject({ method: "GET", url: `/apt/${filename}`, headers: { authorization: basic(memberToken) } })).statusCode).toBe(404);
    expect((await app.inject({ method: "GET", url: `/apt/${filename}`, headers: { authorization: basic(pubToken) } })).statusCode).toBe(200);
    expect(((await admin.get("/api/v1/apps/bench-tool")).json().downloads.total)).toBeGreaterThanOrEqual(1);
  });

  it("asks for a token when sign-in is required", async () => {
    const { app } = await setup(true);
    for (const url of ["/apt/Release", "/apt/Packages.gz", "/rpm/repodata/repomd.xml"]) {
      const r = await app.inject({ method: "GET", url });
      expect(r.statusCode, url).toBe(401);
      expect(r.headers["www-authenticate"]).toContain("Basic");
    }
  });

  it("reads each package once and remembers the answer", async () => {
    const { app } = await withPackages();
    await app.inject({ method: "GET", url: "/apt/Packages" });
    const stored = await db.query<{ file_name: string; info: Record<string, unknown> | null; error: string | null }>(
      "SELECT f.file_name, m.info, m.error FROM package_meta m JOIN artifacts f ON f.id = m.artifact_id WHERE m.kind = 'deb' ORDER BY f.file_name");
    expect(stored.find((r) => r.file_name.startsWith("bench"))!.info).toMatchObject({ name: "bench-tool", version: "1.2.0-1" });
    expect(stored.find((r) => r.file_name.startsWith("broken"))!.error).toMatch(/Not a .deb/);
  });
});
