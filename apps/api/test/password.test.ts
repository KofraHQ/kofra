import { describe, expect, it } from "vitest";
import { mailIdle } from "../src/mail.js";
import { Agent, freshApp, setupStore, userAgent } from "./helpers.js";

interface Sent { to: string; subject: string; text: string }
function inbox() {
  const sent: Sent[] = [];
  return { sent, mailTransport: () => ({ sendMail: async (m: Sent) => { sent.push(m); } }) };
}
const SMTP = { host: "smtp.example.com", port: 587, security: "starttls", user: "mailer", password: "s3cret-pass", from: "Acme <apps@example.com>" };
const tokenIn = (m: Sent) => /#([\w-]{20,})/.exec(m.text)![1]!;

async function setup(withMail = true) {
  const mail = inbox();
  const { app } = await freshApp({ publicUrl: "https://apps.example.com" }, { mailTransport: mail.mailTransport as never });
  const admin = await setupStore(app);
  if (withMail) await admin.put("/api/v1/admin/smtp", SMTP);
  await userAgent(app, admin, "sam@example.com", "member");
  return { app, admin, mail };
}

describe("password reset by email", () => {
  it("emails a one-time link, sets the new password and signs out other sessions", async () => {
    const { app, mail } = await setup();
    const other = new Agent(app);
    await other.post("/api/v1/auth/login", { username: "sam@example.com", password: "a long enough password" });
    expect((await other.get("/api/v1/me")).statusCode).toBe(200);

    expect((await app.inject({ method: "GET", url: "/api/v1/auth/methods" })).json().passwordReset).toBe(true);
    const r = await new Agent(app).post("/api/v1/auth/forgot", { email: "Sam@Example.com" });
    expect(r.statusCode).toBe(200);
    await mailIdle();
    expect(mail.sent).toHaveLength(1);
    expect(mail.sent[0]!.to).toBe("sam@example.com");
    expect(mail.sent[0]!.text).toContain("https://apps.example.com/reset-password#");
    const token = tokenIn(mail.sent[0]!);

    const anon = new Agent(app);
    expect((await anon.post("/api/v1/auth/reset", { token, password: "short" })).statusCode).toBe(422);
    expect((await anon.post("/api/v1/auth/reset", { token, password: "a brand new password" })).statusCode).toBe(200);
    await mailIdle();
    expect(mail.sent.at(-1)!.subject).toMatch(/changed/);

    expect((await other.get("/api/v1/me")).statusCode).toBe(401);
    expect((await anon.post("/api/v1/auth/login", { username: "sam@example.com", password: "a long enough password" })).statusCode).toBe(401);
    expect((await anon.post("/api/v1/auth/login", { username: "sam@example.com", password: "a brand new password" })).statusCode).toBe(200);
    // Single use.
    expect((await new Agent(app).post("/api/v1/auth/reset", { token, password: "yet another password" })).statusCode).toBe(400);
  });

  it("gives the same answer for unknown addresses and sends nothing", async () => {
    const { app, mail } = await setup();
    const known = await new Agent(app).post("/api/v1/auth/forgot", { email: "sam@example.com" });
    const unknown = await new Agent(app).post("/api/v1/auth/forgot", { email: "nobody@example.com" });
    expect(unknown.json()).toEqual(known.json());
    await mailIdle();
    expect(mail.sent).toHaveLength(1);
  });

  it("is off without email, and bad tokens are refused", async () => {
    const { app, mail } = await setup(false);
    expect((await app.inject({ method: "GET", url: "/api/v1/auth/methods" })).json().passwordReset).toBe(false);
    expect((await new Agent(app).post("/api/v1/auth/forgot", { email: "sam@example.com" })).statusCode).toBe(200);
    await mailIdle();
    expect(mail.sent).toHaveLength(0);
    expect((await new Agent(app).post("/api/v1/auth/reset", { token: "x".repeat(40), password: "a brand new password" })).statusCode).toBe(400);
  });
});

describe("changing your own password", () => {
  it("needs the current password, keeps this session and ends the others", async () => {
    const { app, admin } = await setup(false);
    const a = await userAgent(app, admin, "kim@example.com", "member");
    const b = new Agent(app);
    await b.post("/api/v1/auth/login", { username: "kim@example.com", password: "a long enough password" });

    expect((await a.post("/api/v1/me/password", { current: "wrong password here", next: "a brand new password" })).statusCode).toBe(422);
    expect((await a.post("/api/v1/me/password", { current: "a long enough password", next: "short" })).statusCode).toBe(422);
    expect((await a.post("/api/v1/me/password", { current: "a long enough password", next: "a brand new password" })).statusCode).toBe(200);
    expect((await a.get("/api/v1/me")).statusCode).toBe(200);
    expect((await b.get("/api/v1/me")).statusCode).toBe(401);
    expect((await new Agent(app).post("/api/v1/auth/login", { username: "kim@example.com", password: "a brand new password" })).statusCode).toBe(200);
  });
});
