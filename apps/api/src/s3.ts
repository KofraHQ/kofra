import { createHash, createHmac, randomUUID } from "node:crypto";
import { createWriteStream } from "node:fs";
import { mkdir, open, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { FileTooLargeError, type StoredFile, type Storage } from "./storage.js";

/*
 * File storage on any S3-compatible service: Amazon S3, MinIO, Cloudflare R2, Backblaze B2,
 * Wasabi, Ceph. Requests are signed with AWS Signature Version 4 using Node's own crypto and fetch,
 * so there is nothing extra to install. Files keep the same content-addressed names as local storage
 * (the SHA-256 of their bytes), so an identical upload is stored once.
 */

export interface S3Config {
  bucket: string;
  region: string;
  accessKey: string;
  secretKey: string;
  /** Leave empty for Amazon S3. Set for MinIO, R2 and others, e.g. https://minio.internal:9000 */
  endpoint?: string;
  /** Folder inside the bucket. */
  prefix: string;
  /** Put the bucket in the path (https://host/bucket/key) rather than the host name. On by default with a custom endpoint. */
  pathStyle: boolean;
}

const sha256hex = (d: string | Buffer) => createHash("sha256").update(d).digest("hex");
const hmac = (key: string | Buffer, d: string) => createHmac("sha256", key).update(d).digest();
const rfc3986 = (s: string) => encodeURIComponent(s).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
const PART = 16 * 1024 * 1024;

/** Signs a request with AWS Signature Version 4. Exported so it can be checked against Amazon's published examples. */
export function signV4(o: {
  method: string; host: string; path: string; query?: Record<string, string>; headers?: Record<string, string>;
  payloadHash: string; region: string; accessKey: string; secretKey: string; now?: Date; service?: string;
}): { headers: Record<string, string>; authorization: string; canonicalRequest: string } {
  const service = o.service ?? "s3";
  const amzDate = (o.now ?? new Date()).toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
  const day = amzDate.slice(0, 8);
  const headers: Record<string, string> = { ...Object.fromEntries(Object.entries(o.headers ?? {}).map(([k, v]) => [k.toLowerCase(), v.trim()])), host: o.host, "x-amz-content-sha256": o.payloadHash, "x-amz-date": amzDate };
  const names = Object.keys(headers).sort();
  const canonicalQuery = Object.entries(o.query ?? {}).map(([k, v]) => [rfc3986(k), rfc3986(v)] as const).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([k, v]) => `${k}=${v}`).join("&");
  const canonicalRequest = [o.method, o.path, canonicalQuery, ...names.map((n) => `${n}:${headers[n]}`), "", names.join(";"), o.payloadHash].join("\n");
  const scope = `${day}/${o.region}/${service}/aws4_request`;
  const toSign = ["AWS4-HMAC-SHA256", amzDate, scope, sha256hex(canonicalRequest)].join("\n");
  const key = hmac(hmac(hmac(hmac(`AWS4${o.secretKey}`, day), o.region), service), "aws4_request");
  const signature = createHmac("sha256", key).update(toSign).digest("hex");
  const authorization = `AWS4-HMAC-SHA256 Credential=${o.accessKey}/${scope}, SignedHeaders=${names.join(";")}, Signature=${signature}`;
  return { headers, authorization, canonicalRequest };
}

export class S3Storage implements Storage {
  private readonly base: URL;
  constructor(private readonly cfg: S3Config, private readonly opts: { tmpDir: string; fetch?: typeof fetch; fallback?: Storage }) {
    const endpoint = cfg.endpoint ? new URL(cfg.endpoint) : new URL(`https://s3.${cfg.region}.amazonaws.com`);
    this.base = cfg.pathStyle || cfg.endpoint ? endpoint : new URL(`${endpoint.protocol}//${cfg.bucket}.${endpoint.host}`);
  }

  private get pathStyle() { return this.cfg.pathStyle || !!this.cfg.endpoint; }
  private objectPath(key: string) {
    const k = [this.cfg.prefix.replace(/^\/+|\/+$/g, ""), key.slice(0, 2), key].filter(Boolean).join("/");
    return `${this.pathStyle ? `/${this.cfg.bucket}` : ""}/${k.split("/").map(rfc3986).join("/")}`;
  }
  private bucketPath() { return this.pathStyle ? `/${this.cfg.bucket}` : "/"; }

  private async call(method: string, path: string, o: { query?: Record<string, string>; body?: Buffer; payloadHash?: string; headers?: Record<string, string> } = {}) {
    const payloadHash = o.payloadHash ?? sha256hex(o.body ?? "");
    const signed = signV4({ method, host: this.base.host, path, query: o.query, headers: o.headers, payloadHash, region: this.cfg.region, accessKey: this.cfg.accessKey, secretKey: this.cfg.secretKey });
    const qs = Object.entries(o.query ?? {}).map(([k, v]) => `${rfc3986(k)}=${rfc3986(v)}`).sort().join("&");
    const url = `${this.base.protocol}//${this.base.host}${path}${qs ? `?${qs}` : ""}`;
    const { host: _h, ...sendable } = signed.headers;
    return (this.opts.fetch ?? fetch)(url, { method, headers: { ...sendable, authorization: signed.authorization }, body: o.body ? new Uint8Array(o.body) : undefined });
  }

  private async expect(res: Response, what: string, ok: number[] = [200]) {
    if (ok.includes(res.status)) return res;
    const text = await res.text().catch(() => "");
    const code = /<Code>([^<]+)<\/Code>/.exec(text)?.[1];
    throw new Error(`file storage: ${what} failed (${res.status}${code ? ` ${code}` : ""})`);
  }

  async exists(key: string): Promise<boolean> {
    const res = await this.call("HEAD", this.objectPath(key));
    if (res.status === 404) return false;
    await this.expect(res, "checking a file");
    return true;
  }

  /** Streams to a temporary file while hashing (the name is the hash), then uploads it. */
  async put(stream: Readable, maxBytes: number): Promise<StoredFile> {
    await mkdir(this.opts.tmpDir, { recursive: true });
    const tmp = join(this.opts.tmpDir, randomUUID());
    const hash = createHash("sha256");
    let size = 0;
    const meter = new Transform({
      transform(chunk: Buffer, _enc, cb) {
        size += chunk.length;
        if (size > maxBytes) return cb(new FileTooLargeError(maxBytes));
        hash.update(chunk);
        cb(null, chunk);
      },
    });
    try {
      await pipeline(stream, meter, createWriteStream(tmp));
      const key = hash.digest("hex");
      if (!(await this.exists(key))) await this.upload(key, tmp, size);
      return { key, size, sha256: key };
    } finally {
      await rm(tmp, { force: true });
    }
  }

  /** Puts a file already on disk (used when copying local files over). */
  async uploadFile(key: string, path: string): Promise<void> {
    if (await this.exists(key)) return;
    await this.upload(key, path, (await stat(path)).size);
  }

  private async upload(key: string, path: string, size: number) {
    const objectPath = this.objectPath(key);
    if (size <= PART) {
      const body = await readRange(path, 0, size);
      await this.expect(await this.call("PUT", objectPath, { body, headers: { "content-type": "application/octet-stream" } }), "uploading a file");
      return;
    }
    const started = await this.expect(await this.call("POST", objectPath, { query: { uploads: "" } }), "starting an upload");
    const uploadId = /<UploadId>([^<]+)<\/UploadId>/.exec(await started.text())?.[1];
    if (!uploadId) throw new Error("file storage: the service gave no upload id");
    try {
      const etags: string[] = [];
      for (let offset = 0, n = 1; offset < size; offset += PART, n++) {
        const body = await readRange(path, offset, Math.min(PART, size - offset));
        const res = await this.expect(await this.call("PUT", objectPath, { query: { partNumber: String(n), uploadId }, body }), `uploading part ${n}`);
        const etag = res.headers.get("etag");
        // A part tag goes back to the service inside XML, so only accept the plain form S3 uses ("hex", sometimes with a suffix).
        if (!etag || !ETAG.test(etag)) throw new Error("file storage: the service returned no usable part tag");
        etags.push(etag);
      }
      const xml = `<CompleteMultipartUpload>${etags.map((e, i) => `<Part><PartNumber>${i + 1}</PartNumber><ETag>${xmlText(e)}</ETag></Part>`).join("")}</CompleteMultipartUpload>`;
      const done = await this.expect(await this.call("POST", objectPath, { query: { uploadId }, body: Buffer.from(xml), headers: { "content-type": "application/xml" } }), "finishing an upload");
      // S3 can answer 200 with an error in the body.
      if (/<Error>/.test(await done.text())) throw new Error("file storage: finishing an upload failed");
    } catch (err) {
      await this.call("DELETE", objectPath, { query: { uploadId } }).catch(() => {});
      throw err;
    }
  }

  async open(key: string): Promise<{ stream: Readable; size: number }> {
    if (!/^[a-f0-9]{64}$/.test(key)) throw new Error("bad storage key");
    const res = await this.call("GET", this.objectPath(key));
    if (res.status === 404 && this.opts.fallback) return this.opts.fallback.open(key);
    await this.expect(res, "downloading a file");
    const size = Number(res.headers.get("content-length"));
    return { stream: Readable.fromWeb(res.body as never), size };
  }

  /** Checks the settings work: lists nothing, but proves the bucket, keys and region are right. */
  async check(): Promise<void> {
    await this.expect(await this.call("GET", this.bucketPath(), { query: { "list-type": "2", "max-keys": "1" } }), "reaching the bucket");
  }
}

const ETAG = /^"?[A-Za-z0-9._-]{1,128}"?$/;

/** Escapes text for an XML element, so a value can never close the element or start a new one. */
export function xmlText(v: string): string {
  return v.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;" })[c]!);
}

async function readRange(path: string, start: number, length: number): Promise<Buffer> {
  const fh = await open(path, "r");
  try {
    const buf = Buffer.alloc(length);
    let got = 0;
    while (got < length) {
      const { bytesRead } = await fh.read(buf, got, length - got, start + got);
      if (!bytesRead) break;
      got += bytesRead;
    }
    return buf.subarray(0, got);
  } finally {
    await fh.close();
  }
}
