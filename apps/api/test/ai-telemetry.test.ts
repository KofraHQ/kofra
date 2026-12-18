import { createServer, type Server } from "node:http";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fingerprint } from "../src/telemetry.js";
import { Agent, freshApp, PNG, releaseForm, setupStore, userAgent } from "./helpers.js";

/* A small OpenAI-compatible server that records requests and answers by prompt. */
let llm: Server;
let llmUrl = "";
const seen: Array<{ auth?: string; body: { model: string; messages: Array<{ content: unknown }> } }> = [];
beforeAll(async () => {
  llm = createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      const body = JSON.parse(raw);
      seen.push({ auth: req.headers.authorization, body });
      const prompt = JSON.stringify(body.messages);
      let content = "ready";
      if (prompt.includes("store listing")) content = 'Sure! {"summary":"Flashes firmware to many boards at once.","description":"Para one.\\n\\nPara two.","category":"Production"}';
      if (prompt.includes("release notes")) content = '<think>hmm</think>{"notes":"- Faster verify"}';
      if (prompt.includes("alt text")) content = '{"alt":"A table of USB ports with progress bars and pass or fail results."}';
      if (prompt.includes("insights")) content = '{"headline":"Installs are growing.","insights":[{"title":"Fleet Flasher leads","detail":"Most installs.","kind":"opportunity","action":"Promote it"}]}';
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ choices: [{ message: { role: "assistant", content } }] }));
    });
  });
  await new Promise<void>((r) => llm.listen(0, "127.0.0.1", () => r()));
  llmUrl = `http://127.0.0.1:${(llm.address() as { port: number }).port}/v1`;
});
afterAll(() => llm.close());

describe("AI assistant", () => {
  it("is configured by admins, keeps the key secret and drafts content", async () => {
    const { app } = await freshApp();
    const admin = await setupStore(app, { reviewMode: "auto" });
    const pub = await userAgent(app, admin, "pub@example.com", "publisher");
    expect((await pub.post("/api/v1/ai/listing", { name: "X", type: "windows" })).statusCode).toBe(409);
    expect((await pub.req("PUT", "/api/v1/ai/settings", { baseUrl: llmUrl, model: "m" })).statusCode).toBe(403);

    expect((await admin.post("/api/v1/ai/test")).statusCode).toBe(409); // nothing saved yet
    const metadata = await admin.req("PUT", "/api/v1/ai/settings", { baseUrl: "http://169.254.169.254/latest", model: "m" });
    expect(metadata.statusCode).toBe(422);
    await admin.req("PUT", "/api/v1/ai/settings", { baseUrl: llmUrl, model: "small-model", visionModel: "vision-model", apiKey: "sk-secret" });
    const test = await admin.post("/api/v1/ai/test");
    expect(test.json()).toMatchObject({ ok: true, reply: "ready" });
    const settings = (await admin.get("/api/v1/ai/settings")).json();
    expect(settings).toEqual({ baseUrl: llmUrl, model: "small-model", visionModel: "vision-model", hasApiKey: true });
    expect(JSON.stringify((await admin.get("/api/v1/store/settings")).json())).not.toContain("sk-secret");
    expect((await pub.get("/api/v1/store")).json().aiEnabled).toBe(true);

    const listing = (await pub.post("/api/v1/ai/listing", { name: "Fleet Flasher", type: "windows", summary: "flash boards" })).json();
    expect(listing).toEqual({ summary: "Flashes firmware to many boards at once.", description: "Para one.\n\nPara two.", category: "Production" });
    expect(seen.at(-1)!.auth).toBe("Bearer sk-secret");
    expect(seen.at(-1)!.body.model).toBe("small-model");

    expect((await pub.post("/api/v1/ai/release-notes", { name: "FF", version: "1.1", changes: "fix verify" })).json()).toEqual({ notes: "- Faster verify" });

    await pub.post("/api/v1/apps", { slug: "ff", name: "FF", type: "windows", summary: "s" });
    const fd = new FormData();
    fd.append("files", new Blob([PNG], { type: "image/png" }), "a.png");
    const shot = (await pub.post("/api/v1/apps/ff/screenshots", fd)).json().items[0];
    const alt = await pub.post(`/api/v1/apps/ff/screenshots/${shot.id}/describe`);
    expect(alt.json().caption).toMatch(/USB ports/);
    expect(seen.at(-1)!.body.model).toBe("vision-model");
    expect(JSON.stringify(seen.at(-1)!.body.messages)).toContain("data:image/png;base64,");
    expect((await pub.get("/api/v1/apps/ff")).json().screenshots[0].caption).toMatch(/USB ports/);

    const insights = (await admin.get("/api/v1/ai/insights")).json();
    expect(insights.insights[0]).toMatchObject({ title: "Fleet Flasher leads", kind: "opportunity" });
    expect((await pub.get("/api/v1/ai/insights")).statusCode).toBe(403);

    // Saving without a key keeps the stored one; deleting turns AI off.
    await admin.req("PUT", "/api/v1/ai/settings", { baseUrl: llmUrl, model: "other" });
    expect((await admin.get("/api/v1/ai/settings")).json().hasApiKey).toBe(true);
    await admin.del("/api/v1/ai/settings");
    expect((await pub.get("/api/v1/store")).json().aiEnabled).toBe(false);
  });
});

describe("telemetry", () => {
  it("groups errors by fingerprint, ignoring numbers and line positions", () => {
    const a = fingerprint({ type: "error", name: "TypeError", message: "Cannot read 'x' of undefined at row 12", stack: "TypeError: …\n    at parse (app.js:10:5)\n    at main (app.js:2:1)" });
    const b = fingerprint({ type: "error", name: "TypeError", message: "Cannot read 'x' of undefined at row 98", stack: "TypeError: …\n    at parse (app.js:44:9)" });
    const c = fingerprint({ type: "error", name: "RangeError", message: "Cannot read 'x' of undefined at row 12" });
    expect(a.fp).toBe(b.fp);
    expect(a.fp).not.toBe(c.fp);
    expect(a.culprit).toBe("at parse (app.js");
  });

  it("ingests events with an app key and shows them to the owner", async () => {
    const { app, db } = await freshApp();
    const admin = await setupStore(app, { reviewMode: "auto" });
    const pub = await userAgent(app, admin, "pub@example.com", "publisher");
    const member = await userAgent(app, admin, "m@example.com", "member");
    await pub.post("/api/v1/apps", { slug: "ff", name: "FF", type: "windows", summary: "s" });
    await pub.post("/api/v1/apps/ff/releases", releaseForm("1.0.0", { "ff-x64.msi": "x" }));
    expect((await member.get("/api/v1/apps/ff/telemetry/summary")).statusCode).toBe(403);
    const { key } = (await pub.post("/api/v1/apps/ff/telemetry/key")).json();
    expect(key).toMatch(/^kti_/);

    const anon = new Agent(app);
    const send = (events: unknown[], k = key) => anon.req("POST", "/ingest/v1/events", { events }, { "x-kofra-key": k, origin: "https://anything.example" });
    expect((await send([{ type: "session" }], "kti_wrongwrongwrongwrongwrong")).statusCode).toBe(401);
    const ok = await send([
      { type: "session", deviceId: "d1", sessionId: "s1", version: "1.0.0", os: "windows" },
      { type: "session", deviceId: "d2", sessionId: "s2", version: "1.0.0", os: "linux" },
      { type: "event", name: "flash.completed", deviceId: "d1", sessionId: "s1", props: { boards: 8 } },
      { type: "crash", name: "Error", message: "Port 7 not responding", stack: "Error: Port 7\n    at flash (flasher.js:20:3)", deviceId: "d2", sessionId: "s2", version: "1.0.0" },
      { type: "crash", name: "Error", message: "Port 3 not responding", stack: "Error: Port 3\n    at flash (flasher.js:20:3)", deviceId: "d1", sessionId: "s1", version: "1.0.1" },
    ]);
    expect(ok.statusCode).toBe(202);
    expect(ok.headers["access-control-allow-origin"]).toBe("*");
    expect((await anon.req("OPTIONS", "/ingest/v1/events")).statusCode).toBe(204);

    const sum = (await pub.get("/api/v1/apps/ff/telemetry/summary?range=24h")).json();
    expect(sum.totals).toMatchObject({ sessions: 2, events: 1, crashes: 2, users: 2, activeNow: 2 });
    expect(sum.crashFreeSessions).toBe(0);
    expect(sum.topEvents[0]).toEqual({ name: "flash.completed", count: 1, users: 1 });
    expect(sum.series).toHaveLength(24);

    const issues = (await pub.get("/api/v1/apps/ff/issues")).json().items;
    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatchObject({ kind: "crash", count: 2, users: 2, firstVersion: "1.0.0", lastVersion: "1.0.1" });
    const detail = (await pub.get(`/api/v1/apps/ff/issues/${issues[0].id}`)).json();
    expect(detail.recent).toHaveLength(2);
    expect(detail.stack).toContain("flasher.js");

    await pub.patch(`/api/v1/apps/ff/issues/${issues[0].id}`, { status: "resolved" });
    expect((await pub.get("/api/v1/apps/ff/issues")).json().items).toHaveLength(0);
    await send([{ type: "crash", name: "Error", message: "Port 9 not responding", stack: "Error\n    at flash (flasher.js:20:3)", version: "1.0.2" }]);
    expect((await pub.get("/api/v1/apps/ff/issues")).json().items[0]).toMatchObject({ status: "open", count: 3 });

    // Rotating the key stops the old one.
    const { key: key2 } = (await pub.post("/api/v1/apps/ff/telemetry/key")).json();
    expect((await send([{ type: "session" }])).statusCode).toBe(401);
    expect((await send([{ type: "session" }], key2)).statusCode).toBe(202);
    void db;
  });
});

describe("promotion and discovery signals", () => {
  it("lets admins promote apps and reports new and popular signals", async () => {
    const { app } = await freshApp();
    const admin = await setupStore(app, { reviewMode: "auto" });
    const pub = await userAgent(app, admin, "pub@example.com", "publisher");
    await pub.post("/api/v1/apps", { slug: "ff", name: "FF", type: "windows", summary: "s" });
    await pub.post("/api/v1/apps/ff/releases", releaseForm("1.0.0", { "ff-x64.msi": "x" }));
    expect((await pub.req("PUT", "/api/v1/apps/ff/promote", {})).statusCode).toBe(403);
    expect((await admin.req("PUT", "/api/v1/apps/ff/promote", { headline: "Flash 32 boards at once", tone: 3 })).statusCode).toBe(200);
    const item = (await pub.get("/api/v1/apps")).json().items[0];
    expect(item).toMatchObject({ promoHeadline: "Flash 32 boards at once", promoTone: 3, downloads30d: 0 });
    expect(item.promotedAt).toBeTruthy();
    expect(item.firstPublishedAt).toBeTruthy();
    await admin.del("/api/v1/apps/ff/promote");
    expect((await pub.get("/api/v1/apps")).json().items[0].promotedAt).toBeNull();
  });
});
