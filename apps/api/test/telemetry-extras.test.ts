import { describe, expect, it } from "vitest";
import { purgeTelemetry } from "../src/telemetry.js";
import { Agent, freshApp, releaseForm, setupStore, userAgent } from "./helpers.js";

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
