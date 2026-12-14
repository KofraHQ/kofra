import { describe, expect, it } from "vitest";
import { PNG, freshApp, setupStore, userAgent } from "./helpers.js";

function logoForm(content: Buffer | string, name: string, type: string, w = 100, h = 100) {
  const fd = new FormData();
  fd.append("width", String(w));
  fd.append("height", String(h));
  fd.append("file", new Blob([new Uint8Array(Buffer.from(content))], { type }), name);
  return fd;
}
const SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 80"><rect width="400" height="80"/></svg>';

describe("store logo", () => {
  it("accepts square and wide logos, serves them publicly, and removes them", async () => {
    const { app } = await freshApp();
    const admin = await setupStore(app);
    expect((await admin.get("/api/v1/store")).json().logo).toBeNull();

    expect((await admin.post("/api/v1/store/logo", logoForm(PNG, "l.png", "image/png", 1, 1))).statusCode).toBe(200);
    expect((await admin.get("/api/v1/store")).json().logo).toMatchObject({ width: 1, height: 1 });

    const res = await admin.post("/api/v1/store/logo", logoForm(SVG, "wide.svg", "image/svg+xml", 400, 80));
    const logo = res.json().logo;
    expect(logo).toMatchObject({ width: 400, height: 80 });

    // The sign-in page needs it without a session.
    const pub = await app.inject({ method: "GET", url: logo.url });
    expect(pub.statusCode).toBe(200);
    expect(pub.headers["content-type"]).toContain("image/svg+xml");
    expect(String(pub.headers["content-security-policy"])).toContain("sandbox");

    expect((await admin.del("/api/v1/store/logo")).statusCode).toBe(200);
    expect((await admin.get("/api/v1/store")).json().logo).toBeNull();
    expect((await app.inject({ method: "GET", url: "/brand/logo" })).statusCode).toBe(404);
  });

  it("rejects scripts, wrong types, extreme shapes and non-admins", async () => {
    const { app } = await freshApp();
    const admin = await setupStore(app);
    expect((await admin.post("/api/v1/store/logo", logoForm('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>', "x.svg", "image/svg+xml"))).statusCode).toBe(422);
    expect((await admin.post("/api/v1/store/logo", logoForm("just text", "x.png", "image/png"))).statusCode).toBe(415);
    expect((await admin.post("/api/v1/store/logo", logoForm(PNG, "x.png", "image/png", 2000, 100))).statusCode).toBe(422);
    const member = await userAgent(app, admin, "m@example.com", "member");
    expect((await member.post("/api/v1/store/logo", logoForm(PNG, "x.png", "image/png"))).statusCode).toBe(403);
    expect((await member.del("/api/v1/store/logo")).statusCode).toBe(403);
  });

  it("lets the admin turn the footer credit off", async () => {
    const { app } = await freshApp();
    const admin = await setupStore(app);
    expect((await admin.get("/api/v1/store")).json().poweredByFooter).toBe(true);
    await admin.patch("/api/v1/store", { poweredByFooter: false });
    expect((await admin.get("/api/v1/store")).json().poweredByFooter).toBe(false);
  });
});

describe("directory sign-in", () => {
  it("requires everyone to sign in so downloads are tied to a person", async () => {
    const ldap = { url: "ldap://127.0.0.1:1", label: "Active Directory", userFilter: "(uid={user})", baseDn: "dc=x", bindDn: "", bindPassword: "", groupRoles: {}, defaultRole: "member" } as never;
    const { app } = await freshApp({ ldap });
    const admin = await setupStore(app, { requireSignIn: false });
    expect((await app.inject({ method: "GET", url: "/api/v1/auth/methods" })).json().ldap).toEqual({ label: "Active Directory" });
    // The store is set to allow anonymous browsing, but a directory overrides that.
    expect((await app.inject({ method: "GET", url: "/api/v1/store" })).json().requireSignIn).toBe(true);
    expect((await app.inject({ method: "GET", url: "/api/v1/apps" })).statusCode).toBe(401);
    expect((await admin.get("/api/v1/apps")).statusCode).toBe(200);
    expect((await admin.get("/api/v1/store/settings")).json().signInForced).toBe(true);
  });
});
