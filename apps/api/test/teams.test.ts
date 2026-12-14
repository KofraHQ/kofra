import { describe, expect, it } from "vitest";
import { freshApp, PNG, releaseForm, setupStore, userAgent } from "./helpers.js";

async function setup() {
  const { app } = await freshApp();
  const admin = await setupStore(app, { reviewMode: "auto", requireSignIn: false });
  const pub = await userAgent(app, admin, "pub@example.com", "publisher");
  const inTeam = await userAgent(app, admin, "ana@example.com", "member");
  const outside = await userAgent(app, admin, "bob@example.com", "member");
  const team = (await admin.post("/api/v1/teams", { name: "Hardware" })).json();
  for (const email of ["pub@example.com", "ana@example.com"]) expect((await admin.post(`/api/v1/teams/${team.id}/members`, { email })).statusCode).toBe(201);
  await pub.post("/api/v1/apps", { slug: "rig-tool", name: "Rig Tool", type: "windows", summary: "Bench rig control", description: "x" });
  const rel = await pub.post("/api/v1/apps/rig-tool/releases", releaseForm("1.0.0", { "rig-1.0.0-x64.msi": "bytes" }));
  expect(rel.statusCode).toBe(201);
  const detail = (await pub.get("/api/v1/apps/rig-tool")).json();
  const fileId = detail.latest.files[0].id as string;
  await pub.post("/api/v1/apps/rig-tool/screenshots", (() => { const fd = new FormData(); fd.append("file", new Blob([new Uint8Array(PNG)], { type: "image/png" }), "s.png"); return fd; })());
  const shot = (await pub.get("/api/v1/apps/rig-tool")).json().screenshots[0]?.url as string | undefined;
  return { app, admin, pub, inTeam, outside, team, fileId, shot };
}

describe("teams and private apps", () => {
  it("shows an app to everyone until it is limited to teams", async () => {
    const { outside } = await setup();
    expect((await outside.get("/api/v1/apps")).json().total).toBe(1);
  });

  it("hides a team-only app everywhere from people outside its teams", async () => {
    const { app, admin, pub, inTeam, outside, team, fileId, shot } = await setup();
    expect((await pub.patch("/api/v1/apps/rig-tool", { visibility: "teams", teamIds: [team.id] })).statusCode).toBe(200);

    // Inside: owner, admin and team member see it and can download.
    for (const who of [pub, admin, inTeam]) {
      expect((await who.get("/api/v1/apps")).json().total).toBe(1);
      expect((await who.get("/api/v1/apps/rig-tool")).statusCode).toBe(200);
      expect((await who.get(`/download/${fileId}`)).statusCode).toBe(200);
    }
    expect((await inTeam.get("/api/v1/apps/rig-tool")).json()).toMatchObject({ visibility: "teams", teams: [] });
    expect((await pub.get("/api/v1/apps/rig-tool")).json().teams).toEqual([{ id: team.id, name: "Hardware" }]);

    // Outside: gone from lists and search, and every route says not found.
    expect((await outside.get("/api/v1/apps")).json().total).toBe(0);
    expect((await outside.get("/api/v1/apps?q=rig")).json().total).toBe(0);
    for (const url of ["/api/v1/apps/rig-tool", "/api/v1/apps/rig-tool/reviews", `/download/${fileId}`, "/media/icon/rig-tool", ...(shot ? [shot] : [])]) {
      expect((await outside.get(url)).statusCode, url).toBe(404);
    }
    expect((await outside.put("/api/v1/apps/rig-tool/like")).statusCode).toBe(404);
    expect((await outside.put("/api/v1/apps/rig-tool/review", { rating: 5 })).statusCode).toBe(404);
    // And anonymous visitors, when the store allows browsing without signing in.
    expect((await app.inject({ method: "GET", url: "/api/v1/apps" })).json().total).toBe(0);
    expect((await app.inject({ method: "GET", url: `/download/${fileId}` })).statusCode).toBe(404);

    // Back to everyone.
    expect((await pub.patch("/api/v1/apps/rig-tool", { visibility: "everyone" })).statusCode).toBe(200);
    expect((await outside.get("/api/v1/apps")).json().total).toBe(1);
  });

  it("does not announce a private app to people who can't see it", async () => {
    const { admin, pub, inTeam, outside, team } = await setup();
    await pub.patch("/api/v1/apps/rig-tool", { visibility: "teams", teamIds: [team.id] });
    expect((await admin.post("/api/v1/announcements", { kind: "update", title: "Rig Tool 1.0", body: "New", audience: "everyone", app: "rig-tool" })).statusCode).toBe(201);
    expect((await inTeam.get("/api/v1/announcements/current")).json().items).toHaveLength(1);
    expect((await outside.get("/api/v1/announcements/current")).json().items).toHaveLength(0);
  });

  it("only lets publishers pick teams they belong to, and needs at least one team", async () => {
    const { admin, pub, team } = await setup();
    const other = (await admin.post("/api/v1/teams", { name: "Finance" })).json();
    expect((await pub.patch("/api/v1/apps/rig-tool", { visibility: "teams", teamIds: [other.id] })).statusCode).toBe(422);
    expect((await pub.patch("/api/v1/apps/rig-tool", { visibility: "teams", teamIds: [] })).statusCode).toBe(422);
    expect((await pub.patch("/api/v1/apps/rig-tool", { visibility: "teams", teamIds: [team.id] })).statusCode).toBe(200);
    expect((await pub.get("/api/v1/teams")).json().items.map((t: { name: string }) => t.name)).toEqual(["Hardware"]);
    expect((await admin.get("/api/v1/teams")).json().items).toHaveLength(2);
  });

  it("lets admins manage teams and members, and refuses everyone else", async () => {
    const { admin, pub, inTeam, team } = await setup();
    expect((await admin.post("/api/v1/teams", { name: "hardware" })).statusCode).toBe(409);
    expect((await admin.post("/api/v1/teams", { name: " " })).statusCode).toBe(422);
    expect((await admin.post(`/api/v1/teams/${team.id}/members`, { email: "nobody@example.com" })).statusCode).toBe(422);
    expect((await pub.post("/api/v1/teams", { name: "Mine" })).statusCode).toBe(403);
    expect((await inTeam.get("/api/v1/teams")).statusCode).toBe(403);
    const detail = (await admin.get(`/api/v1/teams/${team.id}`)).json();
    expect(detail.members.map((m: { email: string }) => m.email).sort()).toEqual(["ana@example.com", "pub@example.com"]);
    const ana = detail.members.find((m: { email: string }) => m.email === "ana@example.com");
    expect((await admin.del(`/api/v1/teams/${team.id}/members/${ana.id}`)).statusCode).toBe(200);
    expect((await admin.get(`/api/v1/teams/${team.id}`)).json().members).toHaveLength(1);
    expect((await admin.patch(`/api/v1/teams/${team.id}`, { name: "Lab hardware" })).statusCode).toBe(200);
    expect((await admin.del(`/api/v1/teams/${team.id}`)).statusCode).toBe(200);
    expect((await admin.get(`/api/v1/teams/${team.id}`)).statusCode).toBe(404);
  });
});

describe("asking for access to a private app", () => {
  async function requestable() {
    const s = await setup();
    expect((await s.pub.patch("/api/v1/apps/rig-tool", { visibility: "request", teamIds: [s.team.id] })).statusCode).toBe(200);
    return s;
  }

  it("shows outsiders a locked listing with nothing they could use", async () => {
    const { outside, inTeam, fileId, shot } = await requestable();
    const row = (await outside.get("/api/v1/apps")).json().items[0];
    expect(row).toMatchObject({ slug: "rig-tool", locked: true, files: [], match: null, version: null, downloads: 0 });
    expect((await inTeam.get("/api/v1/apps")).json().items[0].locked).toBe(false);

    const page = (await outside.get("/api/v1/apps/rig-tool")).json();
    expect(page).toMatchObject({ locked: true, name: "Rig Tool", visibility: "request", accessRequest: null, releases: [], latest: null, match: null });
    expect(page.files).toBeUndefined();
    expect((await outside.get("/media/icon/rig-tool")).statusCode).not.toBe(500);
    for (const url of [`/download/${fileId}`, "/api/v1/apps/rig-tool/reviews", ...(shot ? [shot] : [])]) expect((await outside.get(url)).statusCode, url).toBe(404);
    expect((await outside.put("/api/v1/apps/rig-tool/like")).statusCode).toBe(404);
  });

  it("lets someone ask, the owner approve, and then they can install", async () => {
    const { pub, outside, fileId } = await requestable();
    expect((await outside.post("/api/v1/apps/rig-tool/access-requests", { note: "I run the bench rig on Fridays" })).statusCode).toBe(201);
    expect((await outside.post("/api/v1/apps/rig-tool/access-requests", {})).statusCode).toBe(409);
    expect((await outside.get("/api/v1/apps/rig-tool")).json().accessRequest).toMatchObject({ status: "pending", note: "I run the bench rig on Fridays" });
    expect((await outside.get(`/download/${fileId}`)).statusCode).toBe(404);

    const waiting = (await pub.get("/api/v1/access-requests")).json();
    expect(waiting.pending).toBe(1);
    expect(waiting.items[0]).toMatchObject({ note: "I run the bench rig on Fridays", user: { email: "bob@example.com" }, app: { slug: "rig-tool" } });
    expect((await pub.post(`/api/v1/access-requests/${waiting.items[0].id}/approve`, { note: "Welcome" })).statusCode).toBe(200);
    expect((await pub.post(`/api/v1/access-requests/${waiting.items[0].id}/approve`, {})).statusCode).toBe(409);

    expect((await outside.get(`/download/${fileId}`)).statusCode).toBe(200);
    expect((await outside.get("/api/v1/apps/rig-tool")).json()).toMatchObject({ name: "Rig Tool" });
    expect((await outside.get("/api/v1/apps")).json().items[0].locked).toBe(false);
    expect((await pub.get("/api/v1/access-requests")).json().pending).toBe(0);

    // The owner can see who was let in, and take it back.
    const people = (await pub.get("/api/v1/apps/rig-tool/access")).json().items;
    expect(people.map((p: { email: string }) => p.email)).toEqual(["bob@example.com"]);
    expect((await pub.del(`/api/v1/apps/rig-tool/access/${people[0].id}`)).statusCode).toBe(200);
    expect((await outside.get(`/download/${fileId}`)).statusCode).toBe(404);
  });

  it("needs a reason to send a request back, lets people ask again, and lets them withdraw", async () => {
    const { admin, outside, fileId } = await requestable();
    await outside.post("/api/v1/apps/rig-tool/access-requests", { note: "please" });
    const id = (await admin.get("/api/v1/access-requests")).json().items[0].id;
    expect((await admin.post(`/api/v1/access-requests/${id}/reject`, {})).statusCode).toBe(422);
    expect((await admin.post(`/api/v1/access-requests/${id}/reject`, { note: "Hardware team only" })).statusCode).toBe(200);
    expect((await outside.get("/api/v1/apps/rig-tool")).json().accessRequest).toMatchObject({ status: "rejected", decisionNote: "Hardware team only" });
    expect((await outside.get(`/download/${fileId}`)).statusCode).toBe(404);

    expect((await outside.post("/api/v1/apps/rig-tool/access-requests", { note: "second try" })).statusCode).toBe(201);
    expect((await outside.del("/api/v1/apps/rig-tool/access-requests/mine")).statusCode).toBe(200);
    expect((await outside.del("/api/v1/apps/rig-tool/access-requests/mine")).statusCode).toBe(404);
  });

  it("only lets owners and admins decide, and only for apps that take requests", async () => {
    const { app, admin, pub, outside, team } = await requestable();
    const otherPub = await userAgent(app, admin, "other@example.com", "publisher");
    await outside.post("/api/v1/apps/rig-tool/access-requests", {});
    const id = (await admin.get("/api/v1/access-requests")).json().items[0].id;
    expect((await otherPub.post(`/api/v1/access-requests/${id}/approve`, {})).statusCode).toBe(404);
    expect((await otherPub.get("/api/v1/access-requests")).json().pending).toBe(0);
    expect((await outside.get("/api/v1/access-requests")).statusCode).toBe(403);

    // A fully hidden app takes no requests, and an open one doesn't need them.
    await pub.patch("/api/v1/apps/rig-tool", { visibility: "teams", teamIds: [team.id] });
    expect((await outside.post("/api/v1/apps/rig-tool/access-requests", {})).statusCode).toBe(404);
    await pub.patch("/api/v1/apps/rig-tool", { visibility: "everyone" });
    expect((await outside.post("/api/v1/apps/rig-tool/access-requests", {})).statusCode).toBe(404);
  });
});
