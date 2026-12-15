import { describe, expect, it } from "vitest";
import { listZip, readZipEntry } from "../src/zip.js";
import { freshApp, setupStore, userAgent } from "./helpers.js";
import { buildVsix, buildZip } from "./zip-fixture.js";

const TYPES = { vsix: "Microsoft.VisualStudio.Services.VSIXPackage", manifest: "Microsoft.VisualStudio.Code.Manifest", icon: "Microsoft.VisualStudio.Services.Icons.Default", details: "Microsoft.VisualStudio.Services.Content.Details" };
const query = (criteria: Array<{ filterType: number; value?: string }>, extra: object = {}) => ({ filters: [{ criteria, pageNumber: 1, pageSize: 50, ...extra }], assetTypes: [], flags: 914 });

async function setup(requireSignIn = false) {
  const { app } = await freshApp({ publicUrl: "https://apps.example.com" });
  const admin = await setupStore(app, { reviewMode: "auto", requireSignIn });
  const pub = await userAgent(app, admin, "pub@example.com", "publisher");
  const member = await userAgent(app, admin, "ana@example.com", "member");
  await pub.post("/api/v1/apps", { slug: "modbus-lens", name: "Modbus Lens", type: "vscode-extension", summary: "s", description: "d" });
  for (const [v, icon] of [["0.9.0", false], ["1.0.0", true]] as const) {
    const fd = new FormData();
    fd.append("version", v);
    fd.append("files", new Blob([new Uint8Array(buildVsix({ publisher: "Acme", name: "modbus-lens", version: v, displayName: "Modbus Lens", description: "Read registers", keywords: ["modbus", "plc"], withIcon: icon }))]), `modbus-lens-${v}.vsix`);
    expect((await pub.post("/api/v1/apps/modbus-lens/releases", fd)).statusCode).toBe(201);
  }
  const bad = new FormData();
  bad.append("version", "1.0.0");
  bad.append("files", new Blob(["not a zip at all"]), "junk.vsix");
  await pub.post("/api/v1/apps", { slug: "junk", name: "Junk", type: "vscode-extension", summary: "s", description: "d" });
  await pub.post("/api/v1/apps/junk/releases", bad);
  return { app, admin, pub, member };
}

describe("zip reader", () => {
  it("lists and extracts deflated entries", () => {
    const zip = buildZip({ "a/b.txt": "hello ".repeat(100), "c.txt": "x" });
    const entries = listZip(zip);
    expect([...entries.keys()]).toEqual(["a/b.txt", "c.txt"]);
    expect(readZipEntry(zip, entries.get("a/b.txt")!).toString()).toBe("hello ".repeat(100));
    expect(() => listZip(Buffer.from("nope"))).toThrow(/Not a zip/);
  });
});

describe("VS Code extension gallery", () => {
  it("answers lookups and searches in the format editors use", async () => {
    const { app } = await setup();
    const ask = async (body: object, url = "/vscode/gallery/extensionquery") => (await app.inject({ method: "POST", url, payload: body })).json().results[0];

    const byName = await ask(query([{ filterType: 7, value: "acme.Modbus-Lens" }]));
    expect(byName.resultMetadata[0].metadataItems[0]).toEqual({ name: "TotalCount", count: 1 });
    const ext = byName.extensions[0];
    expect(ext).toMatchObject({ extensionName: "modbus-lens", displayName: "Modbus Lens", shortDescription: "Read registers", publisher: { publisherName: "Acme" }, categories: ["Other"], tags: ["modbus", "plc"] });
    expect(ext.versions.map((v: { version: string }) => v.version)).toEqual(["1.0.0", "0.9.0"]);
    const latest = ext.versions[0];
    expect(latest.assetUri).toBe("https://apps.example.com/vscode/asset/Acme/modbus-lens/1.0.0");
    expect(latest.files.map((f: { assetType: string }) => f.assetType)).toEqual([TYPES.vsix, TYPES.manifest, TYPES.icon, TYPES.details]);
    expect(latest.properties).toContainEqual({ key: "Microsoft.VisualStudio.Code.Engine", value: "^1.80.0" });
    expect(latest.properties).toContainEqual({ key: "Microsoft.VisualStudio.Code.ExtensionDependencies", value: "ms-python.python" });
    expect(ext.versions[1].files.map((f: { assetType: string }) => f.assetType)).not.toContain(TYPES.icon);
    expect(ext.statistics).toContainEqual({ statisticName: "install", value: 0 });

    // Search by text, by id, by tag; and a miss. The unreadable file never appears.
    expect((await ask(query([{ filterType: 10, value: "register" }]))).extensions).toHaveLength(1);
    expect((await ask(query([{ filterType: 10, value: "plc" }]))).extensions).toHaveLength(1);
    expect((await ask(query([{ filterType: 10, value: "nothing-like-this" }]))).extensions).toHaveLength(0);
    expect((await ask(query([{ filterType: 4, value: ext.extensionId }]))).extensions).toHaveLength(1);
    expect((await ask(query([{ filterType: 5, value: "modbus" }]))).extensions).toHaveLength(1);
    expect((await ask(query([{ filterType: 8, value: "Microsoft.VisualStudio.Code" }]))).resultMetadata[0].metadataItems[0].count).toBe(1);
    expect((await ask({})).extensions).toHaveLength(1);
  });

  it("serves the package, manifest, icon and readme, and counts the download", async () => {
    const { app, admin } = await setup();
    const at = "/vscode/asset/Acme/modbus-lens/1.0.0";
    const vsix = await app.inject({ method: "GET", url: `${at}/${TYPES.vsix}` });
    expect(vsix.statusCode).toBe(200);
    expect(listZip(vsix.rawPayload).has("extension/package.json")).toBe(true);
    const manifest = await app.inject({ method: "GET", url: `${at}/${TYPES.manifest}` });
    expect(manifest.headers["content-type"]).toContain("application/json");
    expect(manifest.json()).toMatchObject({ name: "modbus-lens", publisher: "Acme", version: "1.0.0" });
    const icon = await app.inject({ method: "GET", url: `${at}/${TYPES.icon}` });
    expect(icon.headers["content-type"]).toBe("image/png");
    expect(icon.rawPayload.subarray(1, 4).toString()).toBe("PNG");
    expect((await app.inject({ method: "GET", url: `${at}/${TYPES.details}` })).body).toContain("# Modbus Lens");
    expect((await app.inject({ method: "GET", url: `/vscode/asset/Acme/modbus-lens/0.9.0/${TYPES.icon}` })).statusCode).toBe(404);
    expect((await app.inject({ method: "GET", url: `/vscode/asset/Acme/modbus-lens/9.9.9/${TYPES.vsix}` })).statusCode).toBe(404);
    expect((await admin.get("/api/v1/apps/modbus-lens")).json().downloads.total).toBe(1);
    expect((await app.inject({ method: "GET", url: "/vscode/item?itemName=acme.modbus-lens" })).headers.location).toBe("/apps/modbus-lens");
  });

  it("works with a read-only token in the address when sign-in is required, and refuses publish tokens there", async () => {
    const { app, member, pub } = await setup(true);
    expect((await app.inject({ method: "POST", url: "/vscode/gallery/extensionquery", payload: {} })).statusCode).toBe(401);

    const token = (await member.post("/api/v1/tokens", { name: "editor" })).json().token as string;
    const found = await app.inject({ method: "POST", url: `/vscode/t/${token}/gallery/extensionquery`, payload: query([{ filterType: 7, value: "acme.modbus-lens" }]) });
    expect(found.statusCode).toBe(200);
    const uri = found.json().results[0].extensions[0].versions[0].assetUri as string;
    expect(uri).toBe(`https://apps.example.com/vscode/t/${token}/asset/Acme/modbus-lens/1.0.0`);
    const file = await app.inject({ method: "GET", url: `${uri.replace("https://apps.example.com", "")}/${TYPES.vsix}` });
    expect(file.statusCode).toBe(200);

    // A token that can publish doesn't belong in an address.
    const publishToken = (await pub.post("/api/v1/tokens", { name: "ci", scopes: ["publish"] })).json().token as string;
    expect((await app.inject({ method: "POST", url: `/vscode/t/${publishToken}/gallery/extensionquery`, payload: {} })).statusCode).toBe(401);
    // And the address form opens nothing else.
    expect((await app.inject({ method: "GET", url: `/vscode/t/${token}/../../api/v1/apps` })).statusCode).not.toBe(200);
  });

  it("hides private extensions from people who can't use them", async () => {
    const { app, admin, pub, member } = await setup();
    const team = (await admin.post("/api/v1/teams", { name: "Hardware" })).json();
    await admin.post(`/api/v1/teams/${team.id}/members`, { email: "pub@example.com" });
    await pub.patch("/api/v1/apps/modbus-lens", { visibility: "teams", teamIds: [team.id] });
    const token = (await member.post("/api/v1/tokens", { name: "editor" })).json().token as string;
    const asMember = await app.inject({ method: "POST", url: `/vscode/t/${token}/gallery/extensionquery`, payload: {} });
    expect(asMember.json().results[0].extensions).toHaveLength(0);
    expect((await app.inject({ method: "GET", url: `/vscode/t/${token}/asset/Acme/modbus-lens/1.0.0/${TYPES.vsix}` })).statusCode).toBe(404);
    expect((await app.inject({ method: "POST", url: "/vscode/gallery/extensionquery", payload: {} })).json().results[0].extensions).toHaveLength(0);
  });
});
