import { describe, expect, it } from "vitest";
import { mailIdle } from "../src/mail.js";
import { freshApp, setupStore, userAgent } from "./helpers.js";
import { secret } from "./secrets.js";

interface Sent { from: string; to: string; subject: string; text: string; html?: string }
function inbox() {
  const sent: Sent[] = [];
  const seen: Array<{ host: string; password?: string }> = [];
  const mailTransport = (smtp: { host: string }, password?: string) => {
    seen.push({ host: smtp.host, password });
    return { sendMail: async (m: Sent) => { if (m.to.startsWith("bounce")) throw new Error("550 no such user"); sent.push(m); } };
  };
  return { sent, seen, mailTransport };
}
/** A full application with the standard questions, `reason` being the long answer. */
const ans = (reason: string) => ({ answers: { appName: "Flash Tool", reason, team: "Firmware", platforms: ["Windows"], sourceUrl: "https://git.example.com/fw/tool" } });
const SMTP = { host: "smtp.example.com", port: 587, security: "starttls", user: "mailer", password: secret("smtp"), from: "Acme Apps <apps@example.com>" };

describe("developer access", () => {
  it("starts everyone as a member who can't publish, then promotes on approval", async () => {
    const { app } = await freshApp();
    const admin = await setupStore(app);
    const dev = await userAgent(app, admin, "dev@example.com", "member");

    expect((await dev.post("/api/v1/apps", { slug: "tool", name: "Tool", type: "windows", summary: "x" })).statusCode).toBe(403);
    expect((await dev.get("/api/v1/developer-requests/mine")).json()).toMatchObject({ role: "member", canApply: true, request: null });

    expect((await dev.post("/api/v1/developer-requests", ans("short"))).statusCode).toBe(422);
    expect((await dev.post("/api/v1/developer-requests", ans("I maintain our internal flashing tool"))).statusCode).toBe(201);
    expect((await dev.post("/api/v1/developer-requests", ans("I maintain our internal flashing tool"))).statusCode).toBe(409);
    expect((await dev.get("/api/v1/developer-requests/mine")).json()).toMatchObject({ canApply: false, request: { status: "pending" } });
    expect((await dev.get("/api/v1/developer-requests")).statusCode).toBe(403);

    const list = (await admin.get("/api/v1/developer-requests")).json();
    expect(list.pending).toBe(1);
    expect(list.items[0]).toMatchObject({ reason: "I maintain our internal flashing tool", user: { email: "dev@example.com", role: "member" } });

    expect((await admin.post(`/api/v1/developer-requests/${list.items[0].id}/approve`, {})).statusCode).toBe(200);
    expect((await dev.get("/api/v1/me")).json().user.role).toBe("publisher");
    expect((await dev.post("/api/v1/apps", { slug: "tool", name: "Tool", type: "windows", summary: "x" })).statusCode).toBe(201);
    expect((await dev.post("/api/v1/developer-requests", ans("I already can publish things"))).statusCode).toBe(409);
    expect((await admin.get("/api/v1/developer-requests")).json().pending).toBe(0);
    expect((await admin.post(`/api/v1/developer-requests/${list.items[0].id}/approve`, {})).statusCode).toBe(404); // already decided
  });

  it("sends back with a note, lets the person withdraw or apply again", async () => {
    const { app } = await freshApp();
    const admin = await setupStore(app);
    const a = await userAgent(app, admin, "a@example.com", "member");
    const b = await userAgent(app, admin, "b@example.com", "member");

    await a.post("/api/v1/developer-requests", ans("I want to publish my hobby project"));
    const id = (await admin.get("/api/v1/developer-requests")).json().items[0].id;
    expect((await admin.post(`/api/v1/developer-requests/${id}/reject`, {})).statusCode).toBe(422); // a reason is required
    expect((await admin.post(`/api/v1/developer-requests/${id}/reject`, { note: "Please use your work account" })).statusCode).toBe(200);
    const mine = (await a.get("/api/v1/developer-requests/mine")).json();
    expect(mine).toMatchObject({ role: "member", canApply: true, request: { status: "rejected", decisionNote: "Please use your work account" } });
    expect((await a.post("/api/v1/developer-requests", ans("Applying again from my work account"))).statusCode).toBe(201);

    expect((await b.del("/api/v1/developer-requests/mine")).statusCode).toBe(404);
    await b.post("/api/v1/developer-requests", ans("Changed my mind about this one"));
    expect((await b.del("/api/v1/developer-requests/mine")).statusCode).toBe(200);
    expect((await admin.get("/api/v1/developer-requests")).json().items).toHaveLength(1); // only a's second application
    expect((await admin.get("/api/v1/developer-requests?status=all")).json().items).toHaveLength(2); // plus a's rejected one
  });
});

describe("email", () => {
  it("keeps the password encrypted, never returns it, and sends a test to the admin", async () => {
    const mail = inbox();
    const { app, db } = await freshApp({}, { mailTransport: mail.mailTransport });
    const admin = await setupStore(app);
    const member = await userAgent(app, admin, "m@example.com", "member");
    expect((await member.get("/api/v1/admin/smtp")).statusCode).toBe(403);
    expect((await admin.get("/api/v1/admin/smtp")).json()).toBeNull();
    expect((await admin.put("/api/v1/admin/smtp", { ...SMTP, host: "https://smtp.example.com" })).statusCode).toBe(422);

    expect((await admin.put("/api/v1/admin/smtp", SMTP)).statusCode).toBe(200);
    const saved = (await admin.get("/api/v1/admin/smtp")).json();
    expect(saved).toMatchObject({ host: "smtp.example.com", port: 587, security: "starttls", user: "mailer", hasPassword: true });
    expect(JSON.stringify(saved)).not.toContain("s3cret");
    const stored = JSON.stringify((await db.one("SELECT settings FROM stores"))!);
    expect(stored).not.toContain(secret("smtp"));

    const test = (await admin.post("/api/v1/admin/smtp/test", {})).json();
    expect(test).toMatchObject({ ok: true, to: "admin@example.com" });
    expect(mail.sent.at(-1)).toMatchObject({ to: "admin@example.com", from: SMTP.from });
    expect(mail.seen.at(-1)!.password).toBe(secret("smtp")); // decrypted only to talk to the server

    // Saving again without a password keeps it.
    await admin.put("/api/v1/admin/smtp", { ...SMTP, password: undefined, port: 465, security: "tls" });
    await admin.post("/api/v1/admin/smtp/test", {});
    expect(mail.seen.at(-1)!.password).toBe(secret("smtp"));

    expect((await admin.del("/api/v1/admin/smtp")).statusCode).toBe(200);
    expect((await admin.post("/api/v1/admin/smtp/test", {})).statusCode).toBe(422);
  });

  it("reports a mail server that refuses the test", async () => {
    const { app } = await freshApp({}, { mailTransport: () => ({ sendMail: async () => { throw new Error("535 authentication failed"); } }) });
    const admin = await setupStore(app);
    const r = await admin.post("/api/v1/admin/smtp/test", SMTP);
    expect(r.statusCode).toBe(502);
    expect(r.json().title).toContain("authentication failed");
  });

  it("emails an announcement once, to the right people, who haven't opted out", async () => {
    const mail = inbox();
    const { app } = await freshApp({ publicUrl: "https://apps.example.com" }, { mailTransport: mail.mailTransport });
    const admin = await setupStore(app);
    const member = await userAgent(app, admin, "member@example.com", "member");
    const quiet = await userAgent(app, admin, "quiet@example.com", "member");
    await userAgent(app, admin, "pub@example.com", "publisher");
    await quiet.put("/api/v1/me/email", { updates: false });

    // No mail server yet.
    expect((await admin.post("/api/v1/announcements", { title: "Hello", email: true })).statusCode).toBe(409);
    await admin.put("/api/v1/admin/smtp", SMTP);

    const created = await admin.post("/api/v1/announcements", { title: "Fleet Flasher 4.2 is out", kind: "update", body: "Faster flashing.\n\nSee the release notes.", ctaLabel: "Open", ctaUrl: "/apps/fleet", email: true });
    expect(created.statusCode).toBe(201);
    expect(created.json().emailed).toBe(2); // member and publisher; not the author, not the opted-out member
    await mailIdle();
    expect(mail.sent.map((m) => m.to).sort()).toEqual(["member@example.com", "pub@example.com"]);
    expect(mail.sent[0]).toMatchObject({ subject: "Update: Fleet Flasher 4.2 is out" });
    expect(mail.sent[0]!.text).toContain("https://apps.example.com/apps/fleet");
    expect(mail.sent[0]!.html).toContain("Faster flashing.");

    const id = created.json().id;
    expect((await admin.post(`/api/v1/announcements/${id}/email`)).statusCode).toBe(409); // once only
    const row = (await admin.get("/api/v1/announcements")).json().items.find((n: { id: string }) => n.id === id);
    expect(row).toMatchObject({ emailRecipients: 2 });
    expect(row.emailedAt).toBeTruthy();
    expect((await member.get("/api/v1/me/email")).json()).toMatchObject({ updates: true, available: true });

    // Audience and timing are respected.
    const adminsOnly = (await admin.post("/api/v1/announcements", { title: "Admins only", audience: "admins" })).json().id;
    expect((await admin.post(`/api/v1/announcements/${adminsOnly}/email`)).json().recipients).toBe(0);
    expect((await admin.post("/api/v1/announcements", { title: "Later", email: true, startsAt: new Date(Date.now() + 86_400_000).toISOString() })).statusCode).toBe(422);
  });

  it("emails admins about applications and the applicant about the decision", async () => {
    const mail = inbox();
    const { app } = await freshApp({}, { mailTransport: mail.mailTransport });
    const admin = await setupStore(app);
    await admin.put("/api/v1/admin/smtp", SMTP);
    const dev = await userAgent(app, admin, "dev@example.com", "member");
    await dev.post("/api/v1/developer-requests", ans("We build the lab firmware tools"));
    await mailIdle();
    expect(mail.sent).toHaveLength(1);
    expect(mail.sent[0]).toMatchObject({ to: "admin@example.com" });
    expect(mail.sent[0]!.text).toContain("We build the lab firmware tools");

    const id = (await admin.get("/api/v1/developer-requests")).json().items[0].id;
    await admin.post(`/api/v1/developer-requests/${id}/approve`, { note: "Welcome" });
    await mailIdle();
    expect(mail.sent.at(-1)).toMatchObject({ to: "dev@example.com", subject: "Your developer access is approved" });
  });

  it("works without a mail server: applications still go through", async () => {
    const { app } = await freshApp();
    const admin = await setupStore(app);
    const dev = await userAgent(app, admin, "dev@example.com", "member");
    expect((await dev.post("/api/v1/developer-requests", ans("No mail server is set up here"))).statusCode).toBe(201);
    expect((await dev.get("/api/v1/me/email")).json().available).toBe(false);
  });
});
