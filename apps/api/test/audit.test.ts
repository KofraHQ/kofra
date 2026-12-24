import { describe, expect, it } from "vitest";
import { AUDITED, NOT_AUDITED_HERE, REGISTERED, isMutating } from "../src/audit.js";
import { Agent, freshApp, setupStore, userAgent } from "./helpers.js";
import { secret } from "./secrets.js";

type Item = { id: number; action: string; target: string | null; source: string; details: Record<string, unknown>; actor: { email: string } | null };
const log = async (admin: Agent, q = "") => (await admin.get(`/api/v1/audit${q}`)).json() as { items: Item[]; next: number | null };

describe("audit log", () => {
  it("covers every route that changes something", async () => {
    // Every feature is switched on, so every route is registered.
    const { app } = await freshApp({
      publicUrl: "https://apps.example.com",
      oidc: { issuer: "https://idp.example.com", clientId: "c", clientSecret: secret("oidc"), label: "SSO", scopes: "openid", groupsClaim: "groups", allowedDomains: [] },
      saml: { entryPoint: "https://idp.example.com/sso", idpCerts: ["x"], label: "SAML", groupsAttribute: "groups", allowedDomains: [] },
    });
    const routes = [...new Set(REGISTERED.get(app) ?? [])].filter((r) => { const [m, u] = r.split(" "); return isMutating(m!, u!); });
    expect(routes.length).toBeGreaterThan(60);
    const missing = routes.filter((r) => !AUDITED[r] && !NOT_AUDITED_HERE[r]);
    expect(missing, "add these to AUDITED, or to NOT_AUDITED_HERE with a reason").toEqual([]);
    // And nothing listed is a route that no longer exists (other features' routes are listed ahead of time).
    const ahead = ["PUT /api/v1/releases/:id/rollout", "POST /api/v1/apps/:slug/rollback", "POST /api/v1/releases/:id/restore", "POST /api/v1/apps/:slug/releases/:version/sbom"];
    const stale = [...Object.keys(AUDITED), ...Object.keys(NOT_AUDITED_HERE)].filter((r) => !routes.includes(r) && !ahead.includes(r));
    expect(stale).toEqual([]);
  });

  it("records sign-ins and failures without passwords, and changes with what they changed", async () => {
    const { app } = await freshApp();
    const admin = await setupStore(app);
    const anon = new Agent(app);
    expect((await anon.post("/api/v1/auth/login", { username: "admin@example.com", password: secret("wrong") })).statusCode).toBe(401);
    expect((await anon.post("/api/v1/auth/login", { username: "nobody@example.com", password: secret("guess") })).statusCode).toBe(401);
    const team = (await admin.post("/api/v1/teams", { name: "Firmware" })).json();
    await admin.patch(`/api/v1/teams/${team.team?.id ?? team.id}`, { name: "Firmware & IoT" });
    await admin.del(`/api/v1/teams/${team.team?.id ?? team.id}`);
    await admin.patch("/api/v1/store", { name: "Acme Apps" });

    const { items } = await log(admin);
    const by = (a: string) => items.filter((i) => i.action === a);
    expect(by("auth.sign_in")[0]).toMatchObject({ target: "admin@example.com", details: { method: "setup" } });
    const failed = by("auth.sign_in_failed");
    expect(failed.map((f) => [f.target, f.details.reason])).toEqual([["nobody@example.com", "unknown-name"], ["admin@example.com", "wrong-password"]]);
    expect(JSON.stringify(items)).not.toContain(secret("wrong"));
    expect(by("team.create")[0]?.target).toBe("Firmware");
    expect(by("team.update")[0]).toMatchObject({ target: "Firmware", details: { name: "Firmware & IoT" } });
    // A deleted team is still named: the name is read before it goes.
    expect(by("team.delete")[0]?.target).toBe("Firmware & IoT");
    expect(by("store.settings")[0]).toMatchObject({ details: { changed: ["name"] }, actor: { email: "admin@example.com" }, source: "web" });
    // Newest first.
    expect(items[0]!.action).toBe("store.settings");
  });

  it("doesn't record requests that failed", async () => {
    const { app } = await freshApp();
    const admin = await setupStore(app);
    const member = await userAgent(app, admin, "m@example.com", "member");
    expect((await member.post("/api/v1/teams", { name: "Nope" })).statusCode).toBe(403);
    expect((await log(admin, "?action=team.create")).items).toEqual([]);
  });

  it("is read by admins and people whose role lets them, filtered and a page at a time", async () => {
    const { app } = await freshApp();
    const admin = await setupStore(app);
    const member = await userAgent(app, admin, "auditor@example.com", "member");
    expect((await member.get("/api/v1/audit")).statusCode).toBe(403);
    const role = (await admin.post("/api/v1/roles", { name: "Auditors", permissions: ["audit.view"] })).json();
    const roleId = role.role?.id ?? role.id;
    const who = (await admin.get("/api/v1/users")).json().items.find((u: { email: string }) => u.email === "auditor@example.com");
    expect((await admin.put(`/api/v1/roles/${roleId}/members`, { ids: [who.id] })).statusCode).toBeLessThan(300);
    expect((await member.get("/api/v1/audit")).statusCode).toBe(200);

    for (const name of ["A", "B", "C", "D", "E"]) await admin.post("/api/v1/teams", { name });
    const page1 = await log(member, "?action=team.create&limit=2");
    expect(page1.items.map((i) => i.target)).toEqual(["E", "D"]);
    const page2 = await log(member, `?action=team.create&limit=2&before=${page1.next}`);
    expect(page2.items.map((i) => i.target)).toEqual(["C", "B"]);
    expect((await log(member, "?action=team.&q=d")).items.map((i) => i.target)).toEqual(["D"]);
    expect((await log(member, "?actor=auditor")).items.every((i) => i.actor?.email === "auditor@example.com")).toBe(true);
    const actions = (await member.get("/api/v1/audit/actions")).json().items;
    expect(actions).toContainEqual({ action: "team.create", count: 5 });
  });

  it("exports to CSV safely, and records the export", async () => {
    const { app } = await freshApp();
    const admin = await setupStore(app);
    await admin.post("/api/v1/teams", { name: "=HYPERLINK(\"http://x\")" });
    const res = await admin.get("/api/v1/audit.csv?action=team.create");
    expect(res.statusCode).toBe(200);
    expect(res.headers["content-type"]).toMatch(/text\/csv/);
    expect(res.headers["content-disposition"]).toMatch(/attachment; filename="kofra-audit-\d{4}-\d{2}-\d{2}\.csv"/);
    const lines = res.body.trim().split("\r\n");
    expect(lines[0]).toBe("time,person,email,source,action,target,details");
    // A formula would run when the file is opened in a spreadsheet, so it's kept as text.
    expect(lines[1]).toContain(`"'=HYPERLINK(""http://x"")"`);
    expect((await log(admin, "?action=audit.export")).items[0]).toMatchObject({ details: { rows: 1, action: "team.create" } });
  });

  it("is a page in the console", async () => {
    const { app } = await freshApp();
    const admin = await setupStore(app);
    expect((await admin.get("/console/audit")).statusCode).toBe(200);
    const member = await userAgent(app, admin, "m@example.com", "member");
    expect((await member.get("/console/audit")).statusCode).toBe(302);
  });
});
