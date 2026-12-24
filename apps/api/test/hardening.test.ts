import { Readable } from "node:stream";
import { describe, expect, it } from "vitest";
import { askNewPassword } from "../src/prompt.js";
import { looksLikeEmail, trimChar, trimEndChar } from "../src/text.js";
import { Agent, freshApp, setupStore } from "./helpers.js";
import { secret } from "./secrets.js";

describe("linear-time string helpers", () => {
  it("trims a character from the ends", () => {
    expect(trimChar("//a/b//", "/")).toBe("a/b");
    expect(trimChar("---", "-")).toBe("");
    expect(trimEndChar("https://x.example.com///", "/")).toBe("https://x.example.com");
    expect(trimEndChar("", "/")).toBe("");
  });

  it("stays fast on long runs of the trimmed character", () => {
    const long = `${"/".repeat(200_000)}x${"/".repeat(200_000)}`;
    const t = performance.now();
    expect(trimChar(long, "/")).toBe("x");
    expect(looksLikeEmail(`a@${"b".repeat(200_000)}`)).toBe(false);
    expect(performance.now() - t).toBeLessThan(500);
  });

  it("recognises an email the way the LDAP sign-in always has", () => {
    for (const ok of ["ana@example.com", "a.b@x.co", "first.last@sub.example.org"]) expect(looksLikeEmail(ok)).toBe(true);
    for (const no of [undefined, "", "ana", "ana@", "@example.com", "ana@example", "ana@.com", "ana@com.", "a b@example.com", "a@b@example.com", "CN=Ana,OU=x@example.com", "a=b@example.com"]) expect(looksLikeEmail(no)).toBe(false);
  });
});

describe("kofra reset-password input", () => {
  it("reads the first line of piped input", async () => {
    expect(await askNewPassword(Readable.from(["correct horse battery\nignored\n"]))).toBe("correct horse battery");
  });

  it("refuses a short password", async () => {
    await expect(askNewPassword(Readable.from(["short\n"]))).rejects.toThrow(/at least 12/);
  });
});

describe("request limits", () => {
  it("stops a flood of sign-in attempts from one address", async () => {
    const { app } = await freshApp();
    await setupStore(app);
    const a = new Agent(app);
    const codes: number[] = [];
    for (let i = 0; i < 31; i++) codes.push((await a.post("/api/v1/auth/login", { username: `nobody${i}@example.com`, password: secret("wrong") })).statusCode);
    expect(codes.slice(0, 30).every((c) => c !== 429)).toBe(true);
    const last = await a.post("/api/v1/auth/login", { username: "admin@example.com", password: secret("wrong") });
    expect(last.statusCode).toBe(429);
    expect(JSON.stringify(last.json())).toMatch(/Too many/);
  });

  it("serves only files inside the web folder", async () => {
    const { app } = await freshApp();
    for (const url of ["/assets/..%2fpackage.json", "/assets/pages/..%2f..%2fapp.js", "/assets/%2e%2e%2fkofra.css"]) {
      expect((await app.inject({ method: "GET", url })).statusCode).toBe(404);
    }
    expect((await app.inject({ method: "GET", url: "/assets/kofra.css" })).statusCode).toBe(200);
  });
});
