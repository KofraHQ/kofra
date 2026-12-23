import { describe, expect, it } from "vitest";
import { Agent, freshApp, SETUP, setupStore, TOKEN, userAgent } from "./helpers.js";
import { secret, tooShort } from "./secrets.js";

describe("setup", () => {
  it("creates the store and signs the admin in", async () => {
    const { app } = await freshApp();
    const a = new Agent(app);
    expect((await a.get("/api/v1/setup/status")).json()).toEqual({ setupRequired: true });
    expect((await a.post("/api/v1/setup", SETUP)).statusCode).toBe(401);
    const res = await a.post("/api/v1/setup", { ...SETUP, theme: { colors: { primary: "#1D4ED8" } } }, { "x-setup-token": TOKEN });
    expect(res.statusCode).toBe(201);
    expect(res.json().store.slug).toBe("acme-tools");
    expect(res.json().store.theme.colors.primary).toBe("#1D4ED8");
    const me = (await a.get("/api/v1/me")).json();
    expect(me.user).toMatchObject({ email: "admin@example.com", role: "admin" });
    expect((await a.post("/api/v1/setup", SETUP, { "x-setup-token": TOKEN })).statusCode).toBe(409);
    expect((await a.get("/theme.css")).body).toContain("--kofra-color-primary: #1D4ED8;");
  });

  it("rejects a weak admin password", async () => {
    const { app } = await freshApp();
    const res = await new Agent(app).post("/api/v1/setup", { ...SETUP, admin: { email: "a@b.co", password: tooShort() } }, { "x-setup-token": TOKEN });
    expect(res.statusCode).toBe(422);
  });
});

describe("sign-in and sessions", () => {
  it("logs in, rejects wrong passwords and logs out", async () => {
    const { app } = await freshApp();
    await setupStore(app);
    const a = new Agent(app);
    expect((await a.get("/api/v1/me")).statusCode).toBe(401);
    expect((await a.post("/api/v1/auth/login", { username: "admin@example.com", password: secret("wrong") })).statusCode).toBe(401);
    const ok = await a.post("/api/v1/auth/login", { username: "ADMIN@example.com", password: SETUP.admin.password });
    expect(ok.statusCode).toBe(200);
    expect(ok.headers["set-cookie"]).toMatch(/HttpOnly/);
    expect((await a.get("/api/v1/me")).statusCode).toBe(200);
    await a.post("/api/v1/auth/logout");
    expect((await a.get("/api/v1/me")).statusCode).toBe(401);
  });

  it("blocks cross-site writes made with the session cookie", async () => {
    const { app } = await freshApp();
    const admin = await setupStore(app);
    const res = await admin.req("POST", "/api/v1/users", { email: "x@y.co", password: secret("user") }, { origin: "https://evil.example" });
    expect(res.statusCode).toBe(403);
  });

  it("throttles repeated failures", async () => {
    const { app } = await freshApp();
    await setupStore(app);
    const a = new Agent(app);
    for (let i = 0; i < 10; i++) await a.post("/api/v1/auth/login", { username: "nobody@example.com", password: secret("guess") });
    expect((await a.post("/api/v1/auth/login", { username: "nobody@example.com", password: secret("guess") })).statusCode).toBe(429);
  });
});

describe("roles and users", () => {
  it("lets admins manage people and stops members doing admin work", async () => {
    const { app } = await freshApp();
    const admin = await setupStore(app);
    const member = await userAgent(app, admin, "m@example.com", "member");
    expect((await member.get("/api/v1/users")).statusCode).toBe(403);
    expect((await member.post("/api/v1/apps", {})).statusCode).toBe(403);
    const users = (await admin.get("/api/v1/users")).json().items;
    expect(users).toHaveLength(2);
    const id = users.find((u: { email: string }) => u.email === "m@example.com").id;
    expect((await admin.patch(`/api/v1/users/${id}`, { status: "disabled" })).statusCode).toBe(200);
    expect((await member.get("/api/v1/me")).statusCode).toBe(401);
    const adminId = users.find((u: { role: string }) => u.role === "admin").id;
    expect((await admin.patch(`/api/v1/users/${adminId}`, { role: "member" })).statusCode).toBe(409);
  });
});

describe("API tokens", () => {
  it("creates a token that authenticates once and can be revoked", async () => {
    const { app } = await freshApp();
    const admin = await setupStore(app);
    const pub = await userAgent(app, admin, "p@example.com", "publisher");
    const created = (await pub.post("/api/v1/tokens", { name: "CI" })).json();
    expect(created.token).toMatch(/^kfr_/);
    const anon = new Agent(app);
    const me = await anon.get("/api/v1/me", { authorization: `Bearer ${created.token}` });
    expect(me.json().user.email).toBe("p@example.com");
    expect((await pub.get("/api/v1/tokens")).json().items[0]).not.toHaveProperty("token");
    await pub.del(`/api/v1/tokens/${created.id}`);
    expect((await anon.get("/api/v1/me", { authorization: `Bearer ${created.token}` })).statusCode).toBe(401);
  });

  it("never lets a token act as an admin, even an admin's token", async () => {
    const { app } = await freshApp();
    const admin = await setupStore(app);
    const { token } = (await admin.post("/api/v1/tokens", { name: "CI" })).json();
    const ci = new Agent(app);
    const auth = { authorization: `Bearer ${token}`, origin: "" };
    expect((await ci.req("PATCH", "/api/v1/store", { name: "Hijacked" }, auth)).statusCode).toBe(403);
    expect((await ci.req("GET", "/api/v1/users", undefined, auth)).statusCode).toBe(403);
    expect((await ci.req("POST", "/api/v1/tokens", { name: "more" }, auth)).statusCode).toBe(403);
    // Publishing still works.
    expect((await ci.req("POST", "/api/v1/apps", { slug: "ci-tool", name: "CI Tool", type: "windows", summary: "Built in CI" }, auth)).statusCode).toBe(201);
  });
});
