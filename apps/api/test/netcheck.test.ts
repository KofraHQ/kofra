import { Readable } from "node:stream";
import { deflateRawSync } from "node:zlib";
import { StorePolicy, DEFAULT_POLICY } from "@kofra/schema";
import { describe, expect, it } from "vitest";
import { mailIdle } from "../src/mail.js";
import { analyseFile, hostAllowed, usualReason } from "../src/netcheck.js";
import { Agent, freshApp, setupStore, userAgent } from "./helpers.js";

const open = (buf: Buffer) => async () => ({ stream: Readable.from([buf]), size: buf.length });
const utf16 = (s: string) => Buffer.from(s, "utf16le");
const hostsOf = (a: { hosts: Array<{ host: string }> }) => a.hosts.map((h) => h.host);

/** A zip with the given entries, deflated, for tests. */
function zip(entries: Record<string, Buffer>): Buffer {
  const locals: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const [name, data] of Object.entries(entries)) {
    const packed = deflateRawSync(data);
    const n = Buffer.from(name);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(8, 8);
    local.writeUInt32LE(packed.length, 18); local.writeUInt32LE(data.length, 22); local.writeUInt16LE(n.length, 26);
    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0); cd.writeUInt16LE(20, 4); cd.writeUInt16LE(20, 6); cd.writeUInt16LE(8, 10);
    cd.writeUInt32LE(packed.length, 20); cd.writeUInt32LE(data.length, 24); cd.writeUInt16LE(n.length, 28); cd.writeUInt32LE(offset, 42);
    locals.push(local, n, packed);
    central.push(cd, n);
    offset += 30 + n.length + packed.length;
  }
  const cdBuf = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(Object.keys(entries).length, 8); end.writeUInt16LE(Object.keys(entries).length, 10);
  end.writeUInt32LE(cdBuf.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cdBuf, end]);
}

describe("reading addresses out of a file", () => {
  it("finds URLs, host names, address:port pairs and SDKs, in ASCII and UTF-16", async () => {
    const file = Buffer.concat([
      Buffer.from("\x00\x01MZ junk\x00https://api.vendor-cloud.com:8443/v2/upload?x=1\x00"),
      utf16("\x00Connecting to updates.vendor.io for news\x00"),
      Buffer.from("\x00\x00server=203.0.113.9:4444\x00\x00Sentry.Protocol.Envelope\x00"),
      // Noise that must not count: .NET namespaces, file names, Java packages, versions, email addresses.
      Buffer.from("\x00System.IO.File\x00libcrypto.so.3\x00com.google.android.gms.ads\x00version 4.0.0.0 here\x00mail support@helpdesk.com now\x00README.md\x00"),
    ]);
    const a = await analyseFile(open(file), "app.exe");
    expect(hostsOf(a)).toEqual(["203.0.113.9", "api.vendor-cloud.com", "updates.vendor.io"]);
    expect(a.hosts.find((h) => h.host === "api.vendor-cloud.com")).toMatchObject({ ports: [8443], examples: ["https://api.vendor-cloud.com:8443/v2/upload?x=1"] });
    expect(a.hosts.find((h) => h.host === "203.0.113.9")!.ports).toEqual([4444]);
    expect(a.sdks).toEqual(["Sentry"]);
    expect(a.coverage).toBe("full");
  });

  it("finds UTF-16 text that follows an ASCII string with no gap", async () => {
    const file = Buffer.concat([Buffer.from("MZ\x00https://login.mycompany.com/token\x00"), utf16("https://telemetry.badcorp.io/v1/collect"), Buffer.from("\x00\x00")]);
    expect(hostsOf(await analyseFile(open(file), "app.exe"))).toEqual(["login.mycompany.com", "telemetry.badcorp.io"]);
  });

  it("names the SDK an address belongs to", async () => {
    const a = await analyseFile(open(Buffer.from("\x00https://o123.ingest.sentry.io/api/1/envelope/\x00")), "x.bin");
    expect(a.hosts[0]).toMatchObject({ host: "o123.ingest.sentry.io", sdk: "Sentry" });
    expect(a.sdks).toEqual(["Sentry"]);
  });

  it("opens zip packages, nested ones too, and says where each address was found", async () => {
    const inner = zip({ "classes.dex": Buffer.from("\x00https://track.adnet.com/e\x00") });
    const apk = zip({
      "AndroidManifest.xml": Buffer.from("\x00http://schemas.android.com/apk/res/android\x00"),
      "lib/arm64-v8a/libnet.so": Buffer.from("\x00wss://push.example-chat.net/socket\x00"),
      "assets/plugin.jar": inner,
    });
    const a = await analyseFile(open(apk), "app.apk");
    expect(hostsOf(a)).toEqual(["push.example-chat.net", "schemas.android.com", "track.adnet.com"]);
    expect(a.hosts.find((h) => h.host === "push.example-chat.net")!.where).toEqual(["lib/arm64-v8a/libnet.so"]);
    expect(a.hosts.find((h) => h.host === "track.adnet.com")!.where).toEqual(["assets/plugin.jar!/classes.dex"]);
    expect(a.coverage).toBe("full");
  });

  it("says when part of a file couldn't be opened", async () => {
    const msi = Buffer.concat([Buffer.from([0xd0, 0xcf, 0x11, 0xe0]), Buffer.from("\x00MSCF\x00\x00\x00\x00compressed…\x00")]);
    const a = await analyseFile(open(msi), "setup.msi");
    expect(a.coverage).toBe("partial");
    expect(a.notes).toMatch(/cabinet/);
    const deb = await analyseFile(open(Buffer.from("!<arch>\ndebian-binary   ")), "tool.deb");
    expect(deb.coverage).toBe("partial");
  });

  it("reads large files as a stream, across window boundaries", async () => {
    const pad = Buffer.alloc(8 * 1024 ** 2 - 10, 0);
    const big = Buffer.concat([pad, Buffer.from("https://edge.bigvendor.com/x\x00"), Buffer.alloc(260 * 1024 ** 2, 0)]);
    const a = await analyseFile(async () => ({ stream: Readable.from((function* () { for (let i = 0; i < big.length; i += 1024 ** 2) yield big.subarray(i, i + 1024 ** 2); })()), size: big.length }), "big.bin");
    expect(hostsOf(a)).toEqual(["edge.bigvendor.com"]);
  }, 60_000);
});

describe("allowed and usual addresses", () => {
  it("matches domains with their subdomains, addresses and ranges", () => {
    const allowed = ["mycompany.com", "10.0.0.0/8", "203.0.113.9"];
    expect(hostAllowed("api.mycompany.com", allowed)).toBe(true);
    expect(hostAllowed("mycompany.com", allowed)).toBe(true);
    expect(hostAllowed("notmycompany.com", allowed)).toBe(false);
    expect(hostAllowed("10.20.30.40", allowed)).toBe(true);
    expect(hostAllowed("11.0.0.1", allowed)).toBe(false);
    expect(hostAllowed("203.0.113.9", allowed)).toBe(true);
  });

  it("changes only the policy fields an admin sends", async () => {
    const { app } = await freshApp();
    const admin = await setupStore(app, { reviewMode: "every-release" });
    expect((await admin.patch("/api/v1/store", { policy: { requireSignIn: false, telemetryRetentionDays: 30, allowedEmailDomains: ["corp.example"] } })).statusCode).toBe(200);
    expect((await admin.patch("/api/v1/store", { policy: { allowedHosts: ["mycompany.com"] } })).statusCode).toBe(200);
    const p = (await admin.get("/api/v1/store/settings")).json().policy;
    expect(p).toMatchObject({ reviewMode: "every-release", requireSignIn: false, telemetryRetentionDays: 30, allowedEmailDomains: ["corp.example"], allowedHosts: ["mycompany.com"] });
  });

  it("tidies what admins type into the allowed list", () => {
    const p = StorePolicy.parse({ ...DEFAULT_POLICY, allowedHosts: ["https://API.MyCompany.com/path", "*.corp.example", "10.0.0.0/8", "mycompany.com:443", "api.mycompany.com"] });
    expect(p.allowedHosts).toEqual(["10.0.0.0/8", "api.mycompany.com", "corp.example", "mycompany.com"]);
    expect(StorePolicy.safeParse({ ...DEFAULT_POLICY, allowedHosts: ["not a host!"] }).success).toBe(false);
  });

  it("explains schema, licence, certificate and local addresses in static reports, never in sandbox ones", () => {
    expect(usualReason({ host: "www.w3.org", examples: [] }, "static")).toMatch(/schema/);
    expect(usualReason({ host: "crl3.digicert.com", examples: [] }, "static")).toMatch(/Certificate/);
    expect(usualReason({ host: "www.apple.com", examples: ["http://www.apple.com/DTDs/PropertyList-1.0.dtd"] }, "static")).toBeTruthy();
    expect(usualReason({ host: "www.apple.com", examples: ["https://www.apple.com/upload"] }, "static")).toBeUndefined();
    expect(usualReason({ host: "192.168.1.10", examples: [] }, "sandbox")).toMatch(/network/);
    expect(usualReason({ host: "www.w3.org", examples: [] }, "sandbox")).toBeUndefined();
    expect(usualReason({ host: "evil.com", examples: [] }, "static")).toBeUndefined();
  });
});

/* ---------- through the store ---------- */

function binaryRelease(version: string, name: string, content: Buffer) {
  const fd = new FormData();
  fd.append("version", version);
  fd.append("files", new Blob([new Uint8Array(content)]), name);
  return fd;
}

async function store() {
  const { app, db } = await freshApp();
  const admin = await setupStore(app, { reviewMode: "every-release" });
  const pub = await userAgent(app, admin, "pub@example.com", "publisher");
  expect((await pub.post("/api/v1/apps", { slug: "vpn", name: "VPN", type: "windows", summary: "Connects", description: "Long text" })).statusCode).toBe(201);
  return { app, db, admin, pub };
}

async function upload(pub: Agent, version = "1.0.0") {
  const file = Buffer.concat([Buffer.from("MZ\x00https://login.mycompany.com/auth\x00"), utf16("\x00https://telemetry.badcorp.io/collect\x00"), Buffer.from("\x00http://www.w3.org/2001/XMLSchema\x00")]);
  const r = await pub.post("/api/v1/apps/vpn/releases", binaryRelease(version, "vpn.exe", file));
  expect(r.statusCode).toBe(201);
  return r.json().id as string;
}

describe("network checks in review", () => {
  it("checks each upload and shows approvers what isn't on the allowed list", async () => {
    const { admin, pub, db } = await store();
    expect((await admin.patch("/api/v1/store", { policy: { allowedHosts: ["mycompany.com"] } })).statusCode).toBe(200);
    const id = await upload(pub);
    await mailIdle();

    const queue = (await admin.get("/api/v1/approvals")).json();
    expect(queue.allowedHosts).toEqual(["mycompany.com"]);
    const net = queue.items[0].files[0].network;
    expect(net.static).toMatchObject({ status: "done", coverage: "full", unlisted: 1 });
    expect(Object.fromEntries(net.static.hosts.map((h: { host: string; status: string }) => [h.host, h.status]))).toEqual({
      "login.mycompany.com": "allowed", "telemetry.badcorp.io": "unlisted", "www.w3.org": "usual",
    });
    expect(net.unlisted).toEqual(["telemetry.badcorp.io"]);
    expect(net.sandbox).toBeNull();

    // The publisher sees the same report for their release; other members don't.
    expect((await pub.get(`/api/v1/releases/${id}/network`)).json().items[0].unlisted).toEqual(["telemetry.badcorp.io"]);

    // Approving records the addresses that weren't allowed.
    expect((await admin.post(`/api/v1/releases/${id}/approve`, { comment: "Vendor says it's crash reports" })).json()).toMatchObject({ state: "published" });
    const audit = await db.one<{ details: { unlistedHosts: string[] } }>("SELECT details FROM audit_events WHERE action = 'release.approve'");
    expect(audit!.details.unlistedHosts).toEqual(["telemetry.badcorp.io"]);
  });

  it("waits for the check before anyone approves", async () => {
    const { admin, pub, db } = await store();
    const id = await upload(pub);
    await mailIdle();
    await db.query("UPDATE network_reports SET status = 'pending'");
    const r = await admin.post(`/api/v1/releases/${id}/approve`);
    expect(r.statusCode).toBe(409);
    expect(r.body).toMatch(/still checking/);
    // Sending back doesn't wait.
    expect((await admin.post(`/api/v1/releases/${id}/reject`, { note: "No" })).statusCode).toBe(200);
  });

  it("records a failed check without blocking approval", async () => {
    const { admin, pub, db } = await store();
    const id = await upload(pub);
    await mailIdle();
    await db.query("UPDATE artifacts SET storage_key = repeat('0', 64)");
    await db.query("UPDATE network_reports SET status = 'pending'");
    // Uploading another release runs the queue again, which reaches the broken file too.
    await upload(pub, "1.0.1");
    await mailIdle();
    const items = (await admin.get("/api/v1/approvals")).json().items;
    const first = items.find((i: { id: string }) => i.id === id);
    expect(first.files[0].network.static.status).toBe("failed");
    expect((await admin.post(`/api/v1/releases/${id}/approve`)).statusCode).toBe(200);
  });
});

describe("sandbox reports", () => {
  async function sandboxToken(admin: Agent) {
    const r = await admin.post("/api/v1/tokens", { name: "CAPE", scopes: ["sandbox", "publish"] });
    expect(r.statusCode).toBe(201);
    return { authorization: `Bearer ${r.json().token}` };
  }

  it("lets a sandbox token fetch waiting files and report what they contacted, and nothing else", async () => {
    const { app, admin, pub } = await store();
    expect((await admin.patch("/api/v1/store", { policy: { allowedHosts: ["mycompany.com"] } })).statusCode).toBe(200);
    await upload(pub);
    await mailIdle();
    const auth = await sandboxToken(admin);
    const bot = new Agent(app);

    // Only sandbox routes: no browsing, no publishing, even though an admin made it and asked for publish too.
    expect((await bot.get("/api/v1/apps", auth)).statusCode).toBe(403);
    expect((await bot.req("POST", "/api/v1/apps", { slug: "x", name: "X", type: "windows", summary: "s", description: "d" }, auth)).statusCode).toBe(403);

    const queue = (await bot.get("/api/v1/network-checks/queue", auth)).json().items;
    expect(queue).toHaveLength(1);
    expect(queue[0]).toMatchObject({ fileName: "vpn.exe", app: "vpn", version: "1.0.0" });
    expect((await bot.get(queue[0].download, auth)).statusCode).toBe(200);

    const put = await bot.req("PUT", queue[0].report, {
      tool: "CAPE 2.4",
      connections: [
        { host: "login.mycompany.com", ip: "198.51.100.7", port: 443, protocol: "tcp" },
        { host: "www.w3.org", port: 80, protocol: "tcp" },
        { ip: "45.33.32.156", port: 9999, protocol: "udp" },
        { host: "fileserver.corp", port: 445 },
      ],
    }, auth);
    expect(put.statusCode).toBe(200);
    // A host a sandbox saw contacted is never "usual", except on your own network.
    expect(Object.fromEntries(put.json().hosts.map((h: { host: string; status: string }) => [h.host, h.status]))).toEqual({
      "45.33.32.156": "unlisted", "fileserver.corp": "usual", "login.mycompany.com": "allowed", "www.w3.org": "unlisted",
    });
    expect((await bot.get("/api/v1/network-checks/queue", auth)).json().items).toHaveLength(0);

    const net = (await admin.get("/api/v1/approvals")).json().items[0].files[0].network;
    expect(net.sandbox).toMatchObject({ tool: "CAPE 2.4", status: "done" });
    expect(net.unlisted).toEqual(["45.33.32.156", "telemetry.badcorp.io", "www.w3.org"]);
  });

  it("keeps sandbox tokens and reports for admins", async () => {
    const { app, admin, pub } = await store();
    await upload(pub);
    await mailIdle();
    expect((await pub.post("/api/v1/tokens", { name: "mine", scopes: ["sandbox"] })).statusCode).toBe(403);
    const pubToken = (await pub.post("/api/v1/tokens", { name: "ci", scopes: ["publish"] })).json().token;
    const ci = new Agent(app);
    expect((await ci.get("/api/v1/network-checks/queue", { authorization: `Bearer ${pubToken}` })).statusCode).toBe(403);
    expect((await pub.get("/api/v1/network-checks/queue")).statusCode).toBe(403);
    // An admin can paste in what they saw on a test machine.
    const fileId = (await admin.get("/api/v1/network-checks/queue")).json().items[0].id;
    expect((await admin.put(`/api/v1/artifacts/${fileId}/network-report`, { tool: "Manual test VM", connections: [] })).statusCode).toBe(200);
  });
});
