import { describe, expect, it } from "vitest";
import { cycloneDx, parseSbom, scanZip } from "../src/sbom.js";
import { writeZip } from "../src/zip.js";
import { freshApp, setupStore, userAgent } from "./helpers.js";

const zip = (files: Record<string, string>) => writeZip(Object.entries(files).map(([name, text]) => ({ name, data: Buffer.from(text) })));

const CDX = {
  bomFormat: "CycloneDX",
  specVersion: "1.5",
  components: [
    { type: "library", name: "lodash", version: "4.17.21", purl: "pkg:npm/lodash@4.17.21", licenses: [{ license: { id: "MIT" } }] },
    { type: "library", group: "org.apache", name: "commons-io", version: "2.15.0", licenses: [{ expression: "Apache-2.0 OR MIT" }],
      components: [{ type: "library", name: "nested-lib", version: "1.0.0" }] },
  ],
};

const SPDX = {
  spdxVersion: "SPDX-2.3",
  documentDescribes: ["SPDXRef-root"],
  packages: [
    { SPDXID: "SPDXRef-root", name: "tool", versionInfo: "1.0.0" },
    { SPDXID: "SPDXRef-1", name: "openssl", versionInfo: "3.0.13", licenseConcluded: "Apache-2.0",
      externalRefs: [{ referenceCategory: "PACKAGE-MANAGER", referenceType: "purl", referenceLocator: "pkg:deb/debian/openssl@3.0.13" }] },
    { SPDXID: "SPDXRef-2", name: "zlib", versionInfo: "1.3", licenseConcluded: "NOASSERTION" },
  ],
};

const LOCK = JSON.stringify({
  lockfileVersion: 3,
  packages: {
    "": { name: "tool", version: "1.0.0" },
    "node_modules/express": { version: "4.19.2", license: "MIT" },
    "node_modules/@scope/util": { version: "2.0.0", license: "ISC" },
    "node_modules/vitest": { version: "1.0.0", dev: true },
  },
});

function release(version: string, opts: { sbom?: unknown; source?: Record<string, string>; file?: [string, Uint8Array | string] } = {}) {
  const fd = new FormData();
  fd.append("version", version);
  const [name, body] = opts.file ?? ["tool-setup.msi", "installer bytes"];
  fd.append("files", new Blob([typeof body === "string" ? body : new Uint8Array(body)]), name);
  if (opts.source) fd.append("sourceArchive", new Blob([new Uint8Array(zip(opts.source))]), "tool-src.zip");
  if (opts.sbom !== undefined) fd.append("sbom", new Blob([typeof opts.sbom === "string" ? opts.sbom : JSON.stringify(opts.sbom)]), "bom.json");
  return fd;
}

async function store() {
  const t = await freshApp();
  const admin = await setupStore(t.app, { reviewMode: "auto" });
  const dev = await userAgent(t.app, admin, "dev@example.com", "publisher");
  const member = await userAgent(t.app, admin, "member@example.com", "member");
  expect((await dev.post("/api/v1/apps", { slug: "tool", name: "Flash Tool", type: "windows", summary: "Flashes boards" })).statusCode).toBe(201);
  return { ...t, admin, dev, member };
}

describe("reading SBOMs", () => {
  it("reads CycloneDX JSON, nested components and licence expressions included", () => {
    const b = parseSbom(Buffer.from(JSON.stringify(CDX)));
    expect(b).toMatchObject({ format: "cyclonedx", specVersion: "1.5" });
    expect(b.components).toEqual([
      { name: "lodash", version: "4.17.21", purl: "pkg:npm/lodash@4.17.21", licenses: ["MIT"] },
      { name: "org.apache/commons-io", version: "2.15.0", purl: null, licenses: ["Apache-2.0 OR MIT"] },
      { name: "nested-lib", version: "1.0.0", purl: null, licenses: [] },
    ]);
  });

  it("reads SPDX JSON and leaves out the package the document describes", () => {
    const b = parseSbom(Buffer.from(`\uFEFF${JSON.stringify(SPDX)}`));
    expect(b).toMatchObject({ format: "spdx", specVersion: "2.3" });
    expect(b.components).toEqual([
      { name: "openssl", version: "3.0.13", purl: "pkg:deb/debian/openssl@3.0.13", licenses: ["Apache-2.0"] },
      { name: "zlib", version: "1.3", purl: null, licenses: [] },
    ]);
  });

  it("says what's wrong with files it can't read", () => {
    expect(() => parseSbom(Buffer.from("<bom></bom>"))).toThrow(/XML/);
    expect(() => parseSbom(Buffer.from("SPDXVersion: SPDX-2.3"))).toThrow(/tag-value/);
    expect(() => parseSbom(Buffer.from("{nope"))).toThrow(/valid JSON/);
    expect(() => parseSbom(Buffer.from('{"name":"x"}'))).toThrow(/isn't a CycloneDX or SPDX/);
  });

  it("finds components in lock files and bundled packages, skipping dev dependencies and nested lock files", () => {
    const found = scanZip(zip({
      "tool/package-lock.json": LOCK,
      "tool/node_modules/left-pad/package-lock.json": JSON.stringify({ lockfileVersion: 3, packages: { "node_modules/ignored": { version: "1.0.0" } } }),
      "native/Cargo.lock": '[[package]]\nname = "tool-core"\nversion = "0.1.0"\n\n[[package]]\nname = "serde"\nversion = "1.0.200"\nsource = "registry+https://github.com/rust-lang/crates.io-index"\n',
      "py/requirements.txt": "# pinned\nrequests==2.31.0\nurllib3[socks]==2.2.1 ; python_version > '3.8'\n-e .\nflask>=3\n",
      "py/requirements-dev.txt": "pytest==8.0.0\n",
      "go/go.mod": "module example.com/tool\n\ngo 1.22\n\nrequire github.com/spf13/cobra v1.8.0\n\nrequire (\n\tgolang.org/x/sys v0.20.0 // indirect\n)\n",
      "ext/node_modules/@vscode/l10n/package.json": JSON.stringify({ name: "@vscode/l10n", version: "0.0.18", license: "MIT" }),
    }), "source code");
    const names = found.components.map((c) => `${c.purl}`).sort();
    expect(names).toEqual([
      "pkg:cargo/serde@1.0.200",
      "pkg:golang/github.com/spf13/cobra@v1.8.0",
      "pkg:golang/golang.org/x/sys@v0.20.0",
      "pkg:npm/%40scope/util@2.0.0",
      "pkg:npm/%40vscode/l10n@0.0.18",
      "pkg:npm/express@4.19.2",
      "pkg:pypi/requests@2.31.0",
      "pkg:pypi/urllib3@2.2.1",
    ]);
    expect(found.read).toEqual(expect.arrayContaining(["source code: tool/package-lock.json", "source code: native/Cargo.lock", "source code: bundled npm packages"]));
  });

  it("writes CycloneDX that it can read back", () => {
    const doc = cycloneDx({ slug: "tool", version: "1.0.0" }, [{ name: "express", version: "4.19.2", purl: "pkg:npm/express@4.19.2", licenses: ["MIT"] }]);
    const json = JSON.parse(doc.toString());
    expect(json).toMatchObject({ bomFormat: "CycloneDX", specVersion: "1.6", metadata: { component: { name: "tool", version: "1.0.0" }, tools: { components: [{ name: "Kofra" }] } } });
    expect(parseSbom(doc).components).toEqual([{ name: "express", version: "4.19.2", purl: "pkg:npm/express@4.19.2", licenses: ["MIT"] }]);
  });
});

describe("SBOMs on releases", () => {
  it("keeps the publisher's SBOM with the release, shows it on the app page and lets people download and search it", async () => {
    const { dev, member } = await store();
    const r = await dev.post("/api/v1/apps/tool/releases", release("1.0.0", { sbom: CDX }));
    expect(r.statusCode).toBe(201);
    expect(r.json().sbom).toEqual({ origin: "publisher", format: "cyclonedx", components: 3 });

    const page = (await member.get("/api/v1/apps/tool")).json();
    expect(page.releases[0].sbom).toMatchObject({ format: "cyclonedx", specVersion: "1.5", origin: "publisher", components: 3 });

    const file = await member.get("/api/v1/apps/tool/releases/1.0.0/sbom");
    expect(file.statusCode).toBe(200);
    expect(file.headers["content-type"]).toContain("application/vnd.cyclonedx+json");
    expect(file.headers["content-disposition"]).toBe('attachment; filename="tool-1.0.0.cdx.json"');
    expect(JSON.parse(file.body)).toEqual(CDX);

    const list = (await member.get("/api/v1/apps/tool/releases/1.0.0/sbom/components?q=apache")).json();
    expect(list).toMatchObject({ total: 1, items: [{ name: "org.apache/commons-io" }], sbom: { origin: "publisher" } });
    expect((await member.get("/api/v1/apps/tool/releases/9.9.9/sbom")).statusCode).toBe(404);
  });

  it("makes one from the source code's lock files when the publisher sends none", async () => {
    const { dev, member } = await store();
    const r = await dev.post("/api/v1/apps/tool/releases", release("1.0.0", { source: { "package-lock.json": LOCK, "src/index.js": "" } }));
    expect(r.json().sbom).toEqual({ origin: "kofra" });
    const page = (await member.get("/api/v1/apps/tool")).json();
    expect(page.releases[0].sbom).toMatchObject({ origin: "kofra", format: "cyclonedx", specVersion: "1.6", components: 2 });
    expect(page.releases[0].sbom.note).toContain("package-lock.json");
    const json = JSON.parse((await member.get("/api/v1/apps/tool/releases/1.0.0/sbom")).body);
    expect(json.metadata.component).toMatchObject({ name: "tool", version: "1.0.0" });
    expect(json.components.map((c: { purl: string }) => c.purl)).toEqual(["pkg:npm/%40scope/util@2.0.0", "pkg:npm/express@4.19.2"]);
  });

  it("lists the packages bundled in a .vsix", async () => {
    const { admin, dev } = await store();
    expect((await dev.post("/api/v1/apps", { slug: "ext", name: "Ext", type: "vscode-extension", summary: "An extension" })).statusCode).toBe(201);
    const vsix = zip({ "extension/package.json": JSON.stringify({ name: "ext", version: "1.0.0", publisher: "acme", engines: { vscode: "^1.80.0" } }),
      "extension/node_modules/semver/package.json": JSON.stringify({ name: "semver", version: "7.6.0", license: "ISC" }) });
    expect((await dev.post("/api/v1/apps/ext/releases", release("1.0.0", { file: ["ext-1.0.0.vsix", new Uint8Array(vsix)] }))).statusCode).toBe(201);
    const list = (await admin.get("/api/v1/apps/ext/releases/1.0.0/sbom/components")).json();
    expect(list.items).toEqual([{ name: "semver", version: "7.6.0", purl: "pkg:npm/semver@7.6.0", licenses: ["ISC"] }]);
    expect(list.sbom.note).toContain("ext-1.0.0.vsix: bundled npm packages");
  });

  it("says plainly when it found nothing to list", async () => {
    const { dev } = await store();
    await dev.post("/api/v1/apps/tool/releases", release("1.0.0"));
    const page = (await dev.get("/api/v1/apps/tool")).json();
    expect(page.releases[0].sbom).toMatchObject({ origin: "kofra", components: 0 });
    expect(page.releases[0].sbom.note).toContain("Send an SBOM from your build");
  });

  it("refuses a release whose SBOM can't be read, and saves nothing", async () => {
    const { dev } = await store();
    const r = await dev.post("/api/v1/apps/tool/releases", release("1.0.0", { sbom: "<bom/>" }));
    expect(r.statusCode).toBe(422);
    expect(r.body).toContain("XML");
    expect((await dev.get("/api/v1/apps/tool")).json().releases).toHaveLength(0);
  });

  it("lets the publisher send a newer SBOM later, records it, and keeps others out", async () => {
    const { dev, member, db } = await store();
    await dev.post("/api/v1/apps/tool/releases", release("1.0.0"));
    const fd = new FormData();
    fd.append("sbom", new Blob([JSON.stringify(SPDX)]), "tool.spdx.json");
    const sent = await dev.post("/api/v1/apps/tool/releases/1.0.0/sbom", fd);
    expect(sent.statusCode).toBe(201);
    expect(sent.json()).toEqual({ format: "spdx", specVersion: "2.3", components: 2 });
    const file = await member.get("/api/v1/apps/tool/releases/1.0.0/sbom");
    expect(file.headers["content-type"]).toContain("application/spdx+json");
    expect(file.headers["content-disposition"]).toContain("tool-1.0.0.spdx.json");

    const again = new FormData();
    again.append("sbom", new Blob([JSON.stringify(CDX)]), "bom.json");
    expect((await member.post("/api/v1/apps/tool/releases/1.0.0/sbom", again)).statusCode).toBe(403);

    const audit = await db.query<{ source: string; details: { origin: string; format: string } }>("SELECT source, details FROM audit_events WHERE action = 'release.sbom' ORDER BY id");
    expect(audit.map((a) => [a.source, a.details.origin, a.details.format])).toEqual([["system", "kofra", "cyclonedx"], ["web", "publisher", "spdx"]]);
  });

  it("hides SBOMs of versions people can't download yet", async () => {
    const t = await freshApp();
    const admin = await setupStore(t.app, { reviewMode: "every-release" });
    const dev = await userAgent(t.app, admin, "dev@example.com", "publisher");
    const member = await userAgent(t.app, admin, "member@example.com", "member");
    await dev.post("/api/v1/apps", { slug: "tool", name: "Flash Tool", type: "windows", summary: "Flashes boards" });
    const r = await dev.post("/api/v1/apps/tool/releases", release("1.0.0", { sbom: CDX }));
    expect(r.json().state).toBe("in_review");
    expect((await member.get("/api/v1/apps/tool/releases/1.0.0/sbom")).statusCode).toBe(404);
    expect((await dev.get("/api/v1/apps/tool/releases/1.0.0/sbom")).statusCode).toBe(200);
    expect((await admin.get("/api/v1/apps/tool/releases/1.0.0/sbom")).statusCode).toBe(200);
  });
});
