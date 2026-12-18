import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

/**
 * Encrypts small secrets (such as the AI API key) before they are stored in the database.
 * The key comes from KOFRA_SECRET, or a random key kept in <data dir>/secret.key.
 */
export class Secrets {
  private readonly key: Buffer;

  constructor(opts: { secret?: string; keyFile?: string }) {
    if (opts.secret) {
      this.key = createHash("sha256").update(opts.secret).digest();
    } else if (opts.keyFile) {
      mkdirSync(dirname(opts.keyFile), { recursive: true });
      // "wx" creates the file only if it isn't there yet, in one step, so two starts can't both write a key.
      try {
        writeFileSync(opts.keyFile, randomBytes(32).toString("base64"), { mode: 0o600, flag: "wx" });
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
      }
      this.key = Buffer.from(readFileSync(opts.keyFile, "utf8").trim(), "base64");
    } else {
      this.key = randomBytes(32);
    }
  }

  encrypt(plain: string): string {
    const iv = randomBytes(12);
    const c = createCipheriv("aes-256-gcm", this.key, iv);
    const data = Buffer.concat([c.update(plain, "utf8"), c.final()]);
    return ["v1", iv.toString("base64url"), c.getAuthTag().toString("base64url"), data.toString("base64url")].join(".");
  }

  decrypt(sealed: string): string | undefined {
    try {
      const [v, iv, tag, data] = sealed.split(".");
      if (v !== "v1" || !iv || !tag || !data) return undefined;
      const d = createDecipheriv("aes-256-gcm", this.key, Buffer.from(iv, "base64url"));
      d.setAuthTag(Buffer.from(tag, "base64url"));
      return Buffer.concat([d.update(Buffer.from(data, "base64url")), d.final()]).toString("utf8");
    } catch {
      return undefined;
    }
  }
}
