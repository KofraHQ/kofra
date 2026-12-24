import { createHash, randomBytes } from "node:crypto";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { describe, expect, it } from "vitest";
import { signV4, S3Storage, xmlText } from "../src/s3.js";
import { LocalStorage } from "../src/storage.js";
import { freshApp, releaseForm, setupStore, userAgent } from "./helpers.js";

const sha256hex = (b: Buffer | string) => createHash("sha256").update(b).digest("hex");
const drain = async (s: Readable) => { const c: Buffer[] = []; for await (const x of s) c.push(x as Buffer); return Buffer.concat(c); };

/** An in-memory stand-in for an S3 service. It refuses requests that aren't signed or whose body doesn't match the hash they declare. */
function fakeS3(bucket = "files") {
  const objects = new Map<string, Buffer>();
  const uploads = new Map<string, Map<number, Buffer>>();
  const log: string[] = [];
  const fetcher = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    const method = init?.method ?? "GET";
    const h = new Headers(init?.headers);
    const body = init?.body ? Buffer.from(init.body as Uint8Array) : Buffer.alloc(0);
    if (!/^AWS4-HMAC-SHA256 Credential=AK\/\d{8}\/us-east-1\/s3\/aws4_request, SignedHeaders=[a-z0-9;-]+, Signature=[0-9a-f]{64}$/.test(h.get("authorization") ?? "")) return new Response("<Error><Code>AccessDenied</Code></Error>", { status: 403 });
    if (h.get("x-amz-content-sha256") !== sha256hex(body)) return new Response("<Error><Code>XAmzContentSHA256Mismatch</Code></Error>", { status: 400 });
    const key = decodeURIComponent(url.pathname).replace(new RegExp(`^/${bucket}/?`), "");
    log.push(`${method} ${key}${url.search}`);
    if (!key) return new Response("<ListBucketResult/>", { status: 200 });
    const uploadId = url.searchParams.get("uploadId");
    if (method === "POST" && url.searchParams.has("uploads")) { uploads.set("u1", new Map()); return new Response("<InitiateMultipartUploadResult><UploadId>u1</UploadId></InitiateMultipartUploadResult>"); }
    if (method === "PUT" && uploadId) { uploads.get(uploadId)!.set(Number(url.searchParams.get("partNumber")), body); return new Response("", { status: 200, headers: { etag: `"p${url.searchParams.get("partNumber")}"` } }); }
    if (method === "POST" && uploadId) {
      const parts = uploads.get(uploadId)!;
      objects.set(key, Buffer.concat([...parts.keys()].sort((a, b) => a - b).map((n) => parts.get(n)!)));
      return new Response("<CompleteMultipartUploadResult/>");
    }
    if (method === "DELETE" && uploadId) { uploads.delete(uploadId); return new Response("", { status: 204 }); }
    if (method === "PUT") { objects.set(key, body); return new Response("", { status: 200 }); }
    const o = objects.get(key);
    if (!o) return new Response("<Error><Code>NoSuchKey</Code></Error>", { status: 404 });
    return new Response(method === "HEAD" ? null : new Uint8Array(o), { status: 200, headers: { "content-length": String(o.length) } });
  }) as typeof fetch;
  return { fetcher, objects, log };
}

const CFG = { bucket: "files", region: "us-east-1", accessKey: "AK", secretKey: "SK", endpoint: "https://s3.example.com", prefix: "kofra", pathStyle: true };

describe("request signing", () => {
  // Amazon's published examples for Signature Version 4 (docs: "Authenticating Requests: Using the Authorization Header").
  const creds = { region: "us-east-1", accessKey: "AKIAIOSFODNN7EXAMPLE", secretKey: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY", now: new Date("2013-05-24T00:00:00Z") };
  it("matches Amazon's GET Object example", () => {
    const r = signV4({ ...creds, method: "GET", host: "examplebucket.s3.amazonaws.com", path: "/test.txt", headers: { Range: "bytes=0-9" }, payloadHash: sha256hex("") });
    expect(r.authorization).toContain("Signature=f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41");
  });
  it("matches Amazon's PUT Object example", () => {
    const body = "Welcome to Amazon S3.";
    const r = signV4({ ...creds, method: "PUT", host: "examplebucket.s3.amazonaws.com", path: "/test%24file.text", headers: { Date: "Fri, 24 May 2013 00:00:00 GMT", "x-amz-storage-class": "REDUCED_REDUNDANCY" }, payloadHash: sha256hex(body) });
    expect(r.authorization).toContain("Signature=98ad721746da40c64f1a55b78f14c238d841ea1380cd77a1b5971af0ece108bd");
  });
});

describe("XML text", () => {
  it("escapes the characters that could end an element or start a new one", () => {
    expect(xmlText('"p1"</ETag><Part>&')).toBe("&quot;p1&quot;&lt;/ETag&gt;&lt;Part&gt;&amp;");
    expect(xmlText("abc123")).toBe("abc123");
  });
});

describe("S3-compatible storage", () => {
  const tmpDir = () => mkdtempSync(join(tmpdir(), "kofra-s3-"));

  it("stores a file under its hash, reads it back, and doesn't upload the same file twice", async () => {
    const s3 = fakeS3();
    const store = new S3Storage(CFG, { tmpDir: tmpDir(), fetch: s3.fetcher });
    await store.check();
    const data = randomBytes(5000);
    const stored = await store.put(Readable.from([data]), 1_000_000);
    expect(stored).toEqual({ key: sha256hex(data), size: 5000, sha256: sha256hex(data) });
    expect([...s3.objects.keys()]).toEqual([`kofra/${sha256hex(data).slice(0, 2)}/${sha256hex(data)}`]);
    const again = await store.put(Readable.from([data]), 1_000_000);
    expect(again.key).toBe(stored.key);
    expect(s3.log.filter((l) => l.startsWith("PUT")).length).toBe(1);
    const { stream, size } = await store.open(stored.key);
    expect(size).toBe(5000);
    expect((await drain(stream)).equals(data)).toBe(true);
  });

  it("uploads large files in parts, and refuses files over the limit", async () => {
    const s3 = fakeS3();
    const store = new S3Storage(CFG, { tmpDir: tmpDir(), fetch: s3.fetcher });
    const big = randomBytes(17 * 1024 * 1024);
    const stored = await store.put(Readable.from([big]), 100 * 1024 * 1024);
    expect(s3.log.some((l) => l.includes("uploads"))).toBe(true);
    expect(s3.log.filter((l) => l.includes("partNumber")).length).toBe(2);
    expect((await drain((await store.open(stored.key)).stream)).equals(big)).toBe(true);
    await expect(store.put(Readable.from([big]), 1000)).rejects.toThrow(/larger than/);
  });

  it("refuses a part tag that isn't the plain form, and cancels the upload", async () => {
    const s3 = fakeS3();
    const odd = (async (input: string | URL | Request, init?: RequestInit) => {
      const res = await s3.fetcher(input, init);
      if (!res.headers.get("etag")) return res;
      return new Response("", { status: 200, headers: { etag: '"p1"</ETag><Part>' } });
    }) as typeof fetch;
    const store = new S3Storage(CFG, { tmpDir: tmpDir(), fetch: odd });
    await expect(store.put(Readable.from([randomBytes(17 * 1024 * 1024)]), 100 * 1024 * 1024)).rejects.toThrow(/no usable part tag/);
    expect(s3.log.some((l) => l.startsWith("DELETE") && l.includes("uploadId"))).toBe(true);
  });

  it("falls back to files still on the server's disk", async () => {
    const dir = tmpDir();
    const local = new LocalStorage(dir);
    const kept = await local.put(Readable.from([Buffer.from("old file")]), 1000);
    const store = new S3Storage(CFG, { tmpDir: tmpDir(), fetch: fakeS3().fetcher, fallback: local });
    expect((await drain((await store.open(kept.key)).stream)).toString()).toBe("old file");
    await expect(new S3Storage(CFG, { tmpDir: tmpDir(), fetch: fakeS3().fetcher }).open(kept.key)).rejects.toThrow(/downloading a file failed \(404 NoSuchKey\)/);
  });

  it("copies files from local storage and reports bad settings clearly", async () => {
    const dir = tmpDir();
    const local = new LocalStorage(dir);
    const a = await local.put(Readable.from([Buffer.from("one")]), 1000);
    const b = await local.put(Readable.from([Buffer.from("two")]), 1000);
    writeFileSync(join(dir, "not-a-file.txt"), "x");
    const s3 = fakeS3();
    const store = new S3Storage(CFG, { tmpDir: tmpDir(), fetch: s3.fetcher });
    const keys: string[] = [];
    for await (const { key, path } of local.keys()) { await store.uploadFile(key, path); keys.push(key); }
    expect(keys.sort()).toEqual([a.key, b.key].sort());
    expect(s3.objects.size).toBe(2);
    const denied = new S3Storage(CFG, { tmpDir: tmpDir(), fetch: (async () => new Response("<Error><Code>InvalidAccessKeyId</Code></Error>", { status: 403 })) as typeof fetch });
    await expect(denied.check()).rejects.toThrow(/reaching the bucket failed \(403 InvalidAccessKeyId\)/);
  });
});

describe("the store on S3", () => {
  it("publishes and downloads a release through the bucket", async () => {
    const s3 = fakeS3();
    const { app } = await freshApp({ s3: CFG }, { s3Fetch: s3.fetcher });
    const admin = await setupStore(app, { reviewMode: "auto" });
    const pub = await userAgent(app, admin, "pub@example.com", "publisher");
    await pub.post("/api/v1/apps", { slug: "tool", name: "Tool", type: "windows", summary: "A tool", description: "x" });
    expect((await pub.post("/api/v1/apps/tool/releases", releaseForm("1.0.0", { "tool-1.0.0-x64.msi": "installer bytes" }))).statusCode).toBe(201);
    expect(s3.objects.size).toBe(1);
    const file = (await pub.get("/api/v1/apps/tool")).json().latest.files[0];
    const dl = await pub.get(`/download/${file.id}`);
    expect(dl.statusCode).toBe(200);
    expect(dl.body).toBe("installer bytes");
    expect(file.sha256).toBe(sha256hex("installer bytes"));
    expect((await admin.get("/api/v1/store/settings")).json().storage).toEqual({ kind: "s3", bucket: "files", endpoint: "https://s3.example.com" });
  });
});
