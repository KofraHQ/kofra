import { describe, expect, it } from "vitest";
import { Agent, freshApp, SETUP, setupStore } from "./helpers.js";
import { secret } from "./secrets.js";

const bearer = (t: string) => ({ authorization: `Bearer ${t}` });
const gallery = { filters: [{ criteria: [], pageNumber: 1, pageSize: 10 }], flags: 914 };

describe("app sign-in with a username and password", () => {
  it("gives a read-only token that works on the gallery, can't write, and appears under API tokens", async () => {
    const { app } = await freshApp();
    const admin = await setupStore(app, { requireSignIn: true });
    const res = await new Agent(app).post("/api/v1/auth/token", { username: SETUP.admin.email, password: SETUP.admin.password, client: "VS Code on laptop" });
    expect(res.statusCode).toBe(201);
    const body = res.json();
    expect(body.token).toMatch(/^kfr_/);
    expect(body.user.email).toBe(SETUP.admin.email);
    expect(new Date(body.expiresAt).getTime()).toBeGreaterThan(Date.now() + 100 * 86_400_000);
    // No session cookie: this is not a browser sign-in.
    expect(res.headers["set-cookie"]).toBeUndefined();

    const app2 = new Agent(app);
    expect((await app2.req("POST", "/vscode/gallery/extensionquery", gallery, bearer(body.token))).statusCode).toBe(200);
    expect((await app2.get("/api/v1/me", bearer(body.token))).json().user.email).toBe(SETUP.admin.email);
    // Even an admin's token from here only reads.
    expect((await app2.req("PATCH", "/api/v1/store", { name: "x" }, bearer(body.token))).statusCode).toBe(403);
    expect((await app2.req("POST", "/api/v1/tokens", { name: "more" }, bearer(body.token))).statusCode).toBe(403);

    const list = (await admin.get("/api/v1/tokens")).json().items;
    expect(list.map((t: { name: string; scopes: string[] }) => [t.name, t.scopes])).toEqual([["VS Code on laptop", ["read"]]]);
  });

  it("refuses wrong details and counts them toward the lockout", async () => {
    const { app } = await freshApp();
    await setupStore(app);
    const a = new Agent(app);
    // A name of its own, because the lockout is kept per address and name for the whole process.
    for (let i = 0; i < 10; i++) expect((await a.post("/api/v1/auth/token", { username: "guesser@example.com", password: secret("wrong") })).statusCode).toBe(401);
    expect((await a.post("/api/v1/auth/token", { username: "guesser@example.com", password: secret("guess") })).statusCode).toBe(429);
  });

  it("signing out deletes the token that made the request, and only that one", async () => {
    const { app } = await freshApp();
    await setupStore(app);
    const a = new Agent(app);
    const one = (await a.post("/api/v1/auth/token", { username: SETUP.admin.email, password: SETUP.admin.password })).json().token;
    const two = (await a.post("/api/v1/auth/token", { username: SETUP.admin.email, password: SETUP.admin.password })).json().token;
    expect((await a.req("DELETE", "/api/v1/tokens/current", undefined, bearer(one))).statusCode).toBe(200);
    expect((await a.get("/api/v1/me", bearer(one))).statusCode).toBe(401);
    expect((await a.get("/api/v1/me", bearer(two))).statusCode).toBe(200);
  });

  it("rejects an app name that could break a page", async () => {
    const { app } = await freshApp();
    await setupStore(app);
    const res = await new Agent(app).post("/api/v1/auth/token", { username: SETUP.admin.email, password: SETUP.admin.password, client: "x\nInjected" });
    expect(res.statusCode).toBe(422);
  });
});

describe("app sign-in approved in the browser (for single sign-on)", () => {
  it("pending until approved, then hands out a read-only token exactly once", async () => {
    const { app } = await freshApp();
    const admin = await setupStore(app);
    const device = new Agent(app);
    const start = await device.post("/api/v1/auth/device", { client: "VS Code" });
    expect(start.statusCode).toBe(201);
    const { deviceCode, userCode, verificationPath, interval } = start.json();
    expect(userCode).toMatch(/^[B-Z]{4}-[B-Z]{4}$/);
    expect(verificationPath).toBe("/connect");
    expect(interval).toBeGreaterThan(0);

    expect((await device.post("/api/v1/auth/device/token", { deviceCode })).json().status).toBe("pending");

    // The browser shows which app asks, accepting the code in any case and without the dash.
    const info = await admin.get(`/api/v1/auth/device/${userCode.replace("-", "").toLowerCase()}`);
    expect(info.json()).toMatchObject({ client: "VS Code", userCode });
    expect((await admin.post("/api/v1/auth/device/approve", { userCode, approve: true })).statusCode).toBe(200);

    const done = (await device.post("/api/v1/auth/device/token", { deviceCode })).json();
    expect(done.status).toBe("approved");
    expect(done.user.email).toBe(SETUP.admin.email);
    expect((await device.get("/api/v1/me", bearer(done.token))).statusCode).toBe(200);
    expect((await device.req("PATCH", "/api/v1/store", { name: "x" }, bearer(done.token))).statusCode).toBe(403);

    // Used up: no second token, and the code can't be approved again.
    expect((await device.post("/api/v1/auth/device/token", { deviceCode })).json().status).toBe("expired");
    expect((await admin.post("/api/v1/auth/device/approve", { userCode, approve: true })).statusCode).toBe(404);
  });

  it("a denied code gives nothing", async () => {
    const { app } = await freshApp();
    const admin = await setupStore(app);
    const device = new Agent(app);
    const { deviceCode, userCode } = (await device.post("/api/v1/auth/device", { client: "VS Code" })).json();
    await admin.post("/api/v1/auth/device/approve", { userCode, approve: false });
    const r = (await device.post("/api/v1/auth/device/token", { deviceCode })).json();
    expect(r).toEqual({ status: "denied" });
  });

  it("approving needs a signed-in browser, not an API token or nobody", async () => {
    const { app } = await freshApp();
    await setupStore(app);
    const device = new Agent(app);
    const { userCode } = (await device.post("/api/v1/auth/device", { client: "VS Code" })).json();
    expect((await new Agent(app).post("/api/v1/auth/device/approve", { userCode, approve: true })).statusCode).toBe(401);
    const tok = (await device.post("/api/v1/auth/token", { username: SETUP.admin.email, password: SETUP.admin.password })).json().token;
    expect((await device.req("POST", "/api/v1/auth/device/approve", { userCode, approve: true }, bearer(tok))).statusCode).toBe(403);
    expect((await device.req("GET", `/api/v1/auth/device/${userCode}`, undefined, bearer(tok))).statusCode).toBe(403);
  });

  it("an expired code can't be approved or collected", async () => {
    const { app, db } = await freshApp();
    const admin = await setupStore(app);
    const device = new Agent(app);
    const { deviceCode, userCode } = (await device.post("/api/v1/auth/device", { client: "VS Code" })).json();
    await db.query("UPDATE device_codes SET expires_at = now() - interval '1 minute'");
    expect((await admin.get(`/api/v1/auth/device/${userCode}`)).statusCode).toBe(404);
    expect((await admin.post("/api/v1/auth/device/approve", { userCode, approve: true })).statusCode).toBe(404);
    expect((await device.post("/api/v1/auth/device/token", { deviceCode })).json().status).toBe("expired");
  });

  it("an unknown device code reads as expired", async () => {
    const { app } = await freshApp();
    await setupStore(app);
    const r = await new Agent(app).post("/api/v1/auth/device/token", { deviceCode: "x".repeat(43) });
    expect(r.json()).toEqual({ status: "expired" });
  });

  it("the approval page is served", async () => {
    const { app } = await freshApp();
    await setupStore(app);
    const r = await new Agent(app).get("/connect?code=ABCD-EFGH");
    expect(r.statusCode).toBe(200);
    expect(r.headers["content-type"]).toContain("text/html");
  });
});
