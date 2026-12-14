import { createHash, randomUUID } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdir, rename, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { Transform, type Readable } from "node:stream";
import { pipeline } from "node:stream/promises";

export interface StoredFile {
  key: string;
  size: number;
  sha256: string;
}

export class FileTooLargeError extends Error {
  constructor(public readonly limit: number) {
    super(`file is larger than ${limit} bytes`);
  }
}

/**
 * Content-addressed local storage. Files are written to a temporary name, hashed while they
 * stream in, then moved to `<sha256[0..2]>/<sha256>` so identical uploads share one file.
 */
export class LocalStorage {
  constructor(private readonly root: string) {}

  private pathFor(key: string): string {
    if (!/^[a-f0-9]{64}$/.test(key)) throw new Error("bad storage key");
    return join(this.root, key.slice(0, 2), key);
  }

  async put(stream: Readable, maxBytes: number): Promise<StoredFile> {
    await mkdir(join(this.root, "tmp"), { recursive: true });
    const tmp = join(this.root, "tmp", randomUUID());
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
      await mkdir(join(this.root, key.slice(0, 2)), { recursive: true });
      await rename(tmp, this.pathFor(key));
      return { key, size, sha256: key };
    } catch (err) {
      await rm(tmp, { force: true });
      throw err;
    }
  }

  async open(key: string): Promise<{ stream: Readable; size: number }> {
    const path = this.pathFor(key);
    const { size } = await stat(path);
    return { stream: createReadStream(path), size };
  }
}
