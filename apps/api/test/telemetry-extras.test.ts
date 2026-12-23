import { describe, expect, it } from "vitest";
import { purgeTelemetry } from "../src/telemetry.js";
import { Agent, freshApp, releaseForm, setupStore, userAgent } from "./helpers.js";
import { secret } from "./secrets.js";

async function setup() {
  const { app, ctx, db } = await freshApp();
  const admin = await setupStore(app, { reviewMode: "auto" });
  const pub = await userAgent(app, admin, "pub@example.com", "publisher");
  await pub.post("/api/v1/apps", { slug: "ff", name: "FF", type: "windows", summary: "s" });
  await pub.post("/api/v1/apps/ff/releases", releaseForm("1.0.0", { "ff-x64.msi": "x" }));
  const { key } = (await pub.post("/api/v1/apps/ff/telemetry/key")).json();
  const anon = new Agent(app);
  const send = (events: unknown[]) => anon.req("POST", "/ingest/v1/events", { events }, { "x-kofra-key": key });
  return { app, ctx, db, admin, pub, send };
}

describe("telemetry retention", () => {
  it("deletes old events but keeps issues, and 0 keeps everything", async () => {
    const { ctx, db, admin, pub, send } = await setup();
    await send([
      { type: "session", deviceId: "d1", sessionId: "s1", version: "1.0.0" },
      { type: "crash", name: "Error", message: "boom", stack: "Error\n    at f (a.js:1:1)", deviceId: "d1", sessionId: "s1", version: "1.0.0" },
    ]);
    await db.query("UPDATE telemetry_events SET at = now() - interval '100 days'");
    await send([{ type: "session", deviceId: "d2", sessionId: "s2", version: "1.0.0" }]);

    // Default is 90 days: the two old events go, today's stays.
    expect(await purgeTelemetry(ctx)).toBe(2);
    expect((await pub.get("/api/v1/apps/ff/telemetry/summary?range=30d")).json().totals.sessions).toBe(1);
    expect((await pub.get("/api/v1/apps/ff/issues")).json().items[0]).toMatchObject({ count: 1 });

    await db.query("UPDATE telemetry_events SET at = now() - interval '400 days'");
    expect((await admin.patch("/api/v1/store", { policy: { telemetryRetentionDays: 0 } })).statusCode).toBe(200);
    expect(await purgeTelemetry(ctx)).toBe(0);
    expect((await admin.patch("/api/v1/store", { policy: { telemetryRetentionDays: 30 } })).statusCode).toBe(200);
    expect((await admin.get("/api/v1/store/settings")).json().policy.telemetryRetentionDays).toBe(30);
    expect(await purgeTelemetry(ctx)).toBe(1);
    expect((await admin.patch("/api/v1/store", { policy: { telemetryRetentionDays: -1 } })).statusCode).toBe(422);
  });
});

describe("new-issue alerts", () => {
  const SMTP = { host: "smtp.example.com", port: 587, security: "starttls", user: "mailer", password: secret("smtp"), from: "Apps <apps@example.com>" };
  async function withMail() {
    const sent: Array<{ to: string; subject: string; text: string }> = [];
    const { app, db } = await freshApp({ publicUrl: "https://apps.example.com" }, { mailTransport: () => ({ sendMail: async (m: never) => { sent.push(m); } }) });
    const admin = await setupStore(app, { reviewMode: "auto" });
    await admin.put("/api/v1/admin/smtp", SMTP);
    const pub = await userAgent(app, admin, "pub@example.com", "publisher");
    await pub.post("/api/v1/apps", { slug: "ff", name: "FF", type: "windows", summary: "s" });
    await pub.post("/api/v1/apps/ff/releases", releaseForm("1.0.0", { "ff-x64.msi": "x" }));
    const { key } = (await pub.post("/api/v1/apps/ff/telemetry/key")).json();
    const send = (events: unknown[]) => new Agent(app).req("POST", "/ingest/v1/events", { events }, { "x-kofra-key": key });
    return { sent, db, pub, send };
  }
  const crash = (msg: string, extra = {}) => ({ type: "crash", name: "Error", message: msg, stack: `Error\n    at ${msg.split(" ")[0]} (a.js:1:1)`, version: "1.0.0", ...extra });

  it("emails the owner about a new issue, a regression, and not about repeats", async () => {
    const { mailIdle } = await import("../src/mail.js");
    const { sent, db, pub, send } = await withMail();
    await send([crash("alpha broke"), crash("alpha broke")]);
    await mailIdle();
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ to: "pub@example.com", subject: "FF: New crash: Error: alpha broke (version 1.0.0)" });
    expect(sent[0]!.text).toContain("https://apps.example.com/insights/ff");

    // Known issue again, and a second new issue inside ten minutes: nothing more is sent.
    await send([crash("alpha broke"), crash("beta broke")]);
    await mailIdle();
    expect(sent).toHaveLength(1);

    // After the quiet period, a resolved issue that comes back is reported as back again.
    const { alertedReset } = await import("../src/telemetry.js");
    alertedReset();
    const id = (await pub.get("/api/v1/apps/ff/issues")).json().items.find((i: { title: string }) => i.title.includes("alpha")).id;
    await pub.patch(`/api/v1/apps/ff/issues/${id}`, { status: "resolved" });
    await send([crash("alpha broke")]);
    await mailIdle();
    expect(sent).toHaveLength(2);
    expect(sent[1]!.text).toContain("Back again: Error: alpha broke");
    void db;
  });

  it("can be turned off per app", async () => {
    const { mailIdle } = await import("../src/mail.js");
    const { alertedReset } = await import("../src/telemetry.js");
    alertedReset();
    const { sent, pub, send } = await withMail();
    expect((await pub.get("/api/v1/apps/ff/telemetry/alerts")).json()).toEqual({ email: true, mailConfigured: true });
    expect((await pub.put("/api/v1/apps/ff/telemetry/alerts", { email: false })).statusCode).toBe(200);
    await send([crash("gamma broke")]);
    await mailIdle();
    expect(sent).toHaveLength(0);
  });
});

describe("release health", () => {
  it("shows adoption, crash-free sessions and users, and new issues for each version", async () => {
    const { pub, send } = await setup();
    const sess = (d: string, s: string, v: string) => ({ type: "session", deviceId: d, sessionId: s, version: v });
    await send([
      sess("a", "s1", "1.0.0"), sess("b", "s2", "1.0.0"), sess("c", "s3", "1.0.0"), sess("d", "s4", "1.0.0"),
      sess("e", "s5", "1.1.0"), sess("f", "s6", "1.1.0"),
      { type: "crash", name: "Error", message: "boom now", stack: "Error\n    at go (a.js:1:1)", deviceId: "e", sessionId: "s5", version: "1.1.0" },
      { type: "error", name: "Error", message: "handled one", deviceId: "a", sessionId: "s1", version: "1.0.0" },
    ]);
    const r = (await pub.get("/api/v1/apps/ff/telemetry/releases?range=7d")).json();
    expect(r.range).toBe("7d");
    const by = Object.fromEntries(r.items.map((v: { version: string }) => [v.version, v]));
    expect(by["1.0.0"]).toMatchObject({ users: 4, sessions: 4, crashes: 0, errors: 1, crashFreeSessions: 1, crashFreeUsers: 1, newIssues: 1 });
    expect(by["1.0.0"].adoption).toBeCloseTo(4 / 6);
    expect(by["1.1.0"]).toMatchObject({ users: 2, sessions: 2, crashes: 1, crashFreeSessions: 0.5, crashFreeUsers: 0.5, newIssues: 1 });
    expect(r.items).toHaveLength(2); // newest first
    expect((await pub.get("/api/v1/apps/ff/telemetry/releases?range=bogus")).json().range).toBe("7d");
  });
});

describe("SDK downloads", () => {
  it("serves every SDK file and nothing else", async () => {
    const { app } = await freshApp();
    for (const f of ["kofra-telemetry.js", "kofra_telemetry.py", "kofra-telemetry.cs", "kofra_telemetry.hpp"]) {
      const r = await app.inject({ method: "GET", url: `/assets/sdk/${f}` });
      expect(r.statusCode, f).toBe(200);
      expect(r.body).toContain("Kofra telemetry SDK");
    }
    expect((await app.inject({ method: "GET", url: "/assets/sdk/secrets.env" })).statusCode).toBe(404);
  });
});
