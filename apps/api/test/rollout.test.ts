import { describe, expect, it } from "vitest";
import { type Agent, freshApp, releaseForm, setupStore, userAgent } from "./helpers.js";

/** The same bucket the server works out: who is in a percentage rollout. Postgres hashes, the test does the rest. */
const bucket = async (db: { one: <T>(sql: string, p: unknown[]) => Promise<T | undefined> }, userId: string, releaseId: string) =>
  parseInt((await db.one<{ h: string }>("SELECT md5($1) AS h", [`${userId}:${releaseId}`]))!.h.slice(0, 8), 16) % 100;

async function setup() {
  const t = await freshApp();
  const admin = await setupStore(t.app, { reviewMode: "auto", requireSignIn: false });
  const pub = await userAgent(t.app, admin, "pub@example.com", "publisher");
  const qa = await userAgent(t.app, admin, "qa@example.com", "member");
  const member = await userAgent(t.app, admin, "member@example.com", "member");
  const team = (await admin.post("/api/v1/teams", { name: "QA" })).json();
  expect((await admin.post(`/api/v1/teams/${team.id}/members`, { email: "qa@example.com" })).statusCode).toBe(201);
  await pub.post("/api/v1/apps", { slug: "rig-tool", name: "Rig Tool", type: "windows", summary: "Bench rig control", description: "x" });
  const release = async (version: string, extra: Record<string, string> = {}) => {
    const r = await pub.post("/api/v1/apps/rig-tool/releases", releaseForm(version, { [`rig-${version}-x64.msi`]: `bytes ${version}` }, extra));
    expect(r.statusCode, r.body).toBe(201);
    return r.json() as { id: string; rollout: { percent: number; teams: string[] } };
  };
  await release("1.0.0");
  return { ...t, admin, pub, qa, member, team, release };
}

const latestOf = async (who: Agent) => (await who.get("/api/v1/apps/rig-tool")).json().latest?.version;
const listedOf = async (who: Agent) => (await who.get("/api/v1/apps")).json().items.find((a: { slug: string }) => a.slug === "rig-tool")?.version;
const versionsOf = async (who: Agent) => (await who.get("/api/v1/apps/rig-tool")).json().releases.map((r: { version: string }) => r.version);

describe("staged rollouts", () => {
  it("offers a team-first release to that team and the owner, and the previous version to everyone else", async () => {
    const { app, pub, qa, member, team, release } = await setup();
    const r = await release("1.1.0", { rolloutPercent: "0", rolloutTeams: "qa" });
    expect(r.rollout).toEqual({ percent: 0, teams: [team.id] });

    for (const who of [pub, qa]) {
      expect(await latestOf(who)).toBe("1.1.0");
      expect(await listedOf(who)).toBe("1.1.0");
    }
    expect(await latestOf(member)).toBe("1.0.0");
    expect(await listedOf(member)).toBe("1.0.0");
    expect(await versionsOf(member)).toEqual(["1.0.0"]);
    const anon = await app.inject({ method: "GET", url: "/api/v1/apps/rig-tool" });
    expect(anon.json().latest?.version, anon.body.slice(0, 300)).toBe("1.0.0");

    // The owner's view shows the rollout.
    const mine = (await pub.get("/api/v1/apps/rig-tool")).json().releases.find((x: { version: string }) => x.version === "1.1.0");
    expect(mine.rollout).toEqual({ percent: 0, teams: [{ id: team.id, name: "QA" }] });
    // Nobody else sees rollout details.
    expect((await qa.get("/api/v1/apps/rig-tool")).json().releases[0].rollout).toBeUndefined();

    // Widening to everyone.
    expect((await pub.put(`/api/v1/releases/${r.id}/rollout`, { percent: 100 })).statusCode).toBe(200);
    expect(await latestOf(member)).toBe("1.1.0");
    expect((await app.inject({ method: "GET", url: "/api/v1/apps/rig-tool" })).json().latest.version).toBe("1.1.0");
  });

  it("ties a review to the version the reviewer was offered", async () => {
    const { qa, member, release } = await setup();
    await release("1.1.0", { rolloutPercent: "0", rolloutTeams: "QA" });
    expect((await member.put("/api/v1/apps/rig-tool/review", { rating: 4, body: "Works" })).statusCode).toBeLessThan(300);
    expect((await qa.put("/api/v1/apps/rig-tool/review", { rating: 5, body: "New one works" })).statusCode).toBeLessThan(300);
    const reviews = (await member.get("/api/v1/apps/rig-tool/reviews")).json().items as Array<{ body: string; version: string }>;
    expect(reviews.find((r) => r.body === "Works")?.version).toBe("1.0.0");
    expect(reviews.find((r) => r.body === "New one works")?.version).toBe("1.1.0");
  });

  it("puts a stable share of people in a percentage rollout, and keeps them in as it widens", async () => {
    const { app, db, admin, pub, release } = await setup();
    const people: Array<{ id: string; agent: Agent }> = [];
    for (let i = 0; i < 16; i++) people.push({ id: "", agent: await userAgent(app, admin, `p${i}@example.com`, "member") });
    const ids = await db.query<{ id: string; email: string }>("SELECT id, email FROM users WHERE email LIKE 'p%@example.com'");
    people.forEach((p, i) => { p.id = ids.find((u) => u.email === `p${i}@example.com`)!.id; });

    const r = await release("2.0.0", { rolloutPercent: "40%" });
    const seen = async () => Promise.all(people.map(async (p) => (await latestOf(p.agent)) === "2.0.0"));
    const buckets = await Promise.all(people.map((p) => bucket(db, p.id, r.id)));
    const at40 = await seen();
    expect(at40).toEqual(buckets.map((b) => b < 40));

    expect((await pub.put(`/api/v1/releases/${r.id}/rollout`, { percent: 70 })).statusCode).toBe(200);
    const at70 = await seen();
    expect(at70).toEqual(buckets.map((b) => b < 70));
    // Nobody who had it loses it.
    at40.forEach((had, i) => { if (had) expect(at70[i]).toBe(true); });
  });

  it("checks rollout input and who may change it", async () => {
    const { pub, member, release } = await setup();
    const fd = releaseForm("1.1.0", { "rig-1.1.0-x64.msi": "b" }, { rolloutPercent: "0" });
    expect((await pub.post("/api/v1/apps/rig-tool/releases", fd)).body).toContain("needs at least one team");
    const bad = releaseForm("1.1.0", { "rig-1.1.0-x64.msi": "b" }, { rolloutTeams: "Nope" });
    expect((await pub.post("/api/v1/apps/rig-tool/releases", bad)).body).toContain("No team is called Nope");
    const r = await release("1.1.0", { rolloutPercent: "10" });
    expect((await member.put(`/api/v1/releases/${r.id}/rollout`, { percent: 100 })).statusCode).toBe(403);
    expect((await pub.put(`/api/v1/releases/${r.id}/rollout`, { percent: 101 })).statusCode).toBe(422);
    expect((await pub.get("/api/v1/apps/rig-tool/rollout-teams")).json().items.map((t: { name: string }) => t.name)).toEqual(["QA"]);
    expect((await member.get("/api/v1/apps/rig-tool/rollout-teams")).statusCode).toBe(403);
  });

  it("keeps staged versions out of the package feeds for people outside the rollout", async () => {
    const { app, pub } = await setup();
    await pub.post("/api/v1/apps", { slug: "bench-lib", name: "Bench Lib", type: "python", summary: "lib", description: "x" });
    expect((await pub.post("/api/v1/apps/bench-lib/releases", releaseForm("1.0.0", { "bench_lib-1.0.0-py3-none-any.whl": "w1" }))).statusCode).toBe(201);
    expect((await pub.post("/api/v1/apps/bench-lib/releases", releaseForm("1.1.0", { "bench_lib-1.1.0-py3-none-any.whl": "w2" }, { rolloutTeams: "QA" }))).statusCode).toBe(201);
    const anon = await app.inject({ method: "GET", url: "/pypi/simple/bench-lib/" });
    expect(anon.body).toContain("bench_lib-1.0.0");
    expect(anon.body).not.toContain("bench_lib-1.1.0");
    expect((await pub.get("/pypi/simple/bench-lib/")).body).toContain("bench_lib-1.1.0");
  });
});

describe("rollback", () => {
  it("makes an earlier version the newest again, keeps the newer ones for the owner, and can release them again", async () => {
    const { db, pub, member, release } = await setup();
    const v11 = await release("1.1.0");
    const v12 = await release("1.2.0");
    expect(await latestOf(member)).toBe("1.2.0");

    const r = await pub.post("/api/v1/apps/rig-tool/rollback", { version: "1.0.0", reason: "Crashes on start" });
    expect(r.statusCode, r.body).toBe(200);
    expect(r.json().rolledBack.sort()).toEqual(["1.1.0", "1.2.0"]);
    expect(await latestOf(member)).toBe("1.0.0");
    expect(await listedOf(member)).toBe("1.0.0");
    expect(await versionsOf(member)).toEqual(["1.0.0"]);

    const owner = (await pub.get("/api/v1/apps/rig-tool")).json();
    expect(owner.latest.version).toBe("1.0.0");
    const v12row = owner.releases.find((x: { version: string }) => x.version === "1.2.0");
    expect(v12row).toMatchObject({ state: "rolled_back", rollbackNote: "Crashes on start" });

    // Its files are kept for the owner, not offered to everyone else.
    const fileId = v12row.files[0].id;
    expect((await member.get(`/download/${fileId}`)).statusCode).toBe(404);
    expect((await pub.get(`/download/${fileId}`)).statusCode).toBe(200);

    expect((await pub.post("/api/v1/apps/rig-tool/rollback", { version: "1.0.0" })).statusCode).toBe(409);
    expect((await pub.post("/api/v1/apps/rig-tool/rollback", { version: "9.9.9" })).statusCode).toBe(404);
    expect((await member.post("/api/v1/apps/rig-tool/rollback", { version: "1.0.0" })).statusCode).toBe(403);

    // 1.1.0 is good after all.
    expect((await pub.post(`/api/v1/releases/${v11.id}/restore`)).statusCode).toBe(200);
    expect(await latestOf(member)).toBe("1.1.0");
    expect((await pub.post(`/api/v1/releases/${v11.id}/restore`)).statusCode).toBe(409);
    expect((await pub.post(`/api/v1/releases/${v12.id}/restore`)).statusCode).toBe(200);
    expect(await latestOf(member)).toBe("1.2.0");

    const audit = await db.query<{ action: string; target: string }>(
      "SELECT action, target FROM audit_events WHERE action IN ('release.rollback', 'release.restore') ORDER BY id");
    expect(audit).toEqual([
      { action: "release.rollback", target: "rig-tool@1.0.0" }, { action: "release.restore", target: "rig-tool@1.1.0" }, { action: "release.restore", target: "rig-tool@1.2.0" },
    ]);
  });

  it("rolls a staged rollout back to everyone's version", async () => {
    const { pub, qa, member, release } = await setup();
    await release("1.1.0", { rolloutTeams: "QA" });
    expect(await latestOf(qa)).toBe("1.1.0");
    expect((await pub.post("/api/v1/apps/rig-tool/rollback", { version: "1.0.0" })).statusCode).toBe(200);
    expect(await latestOf(qa)).toBe("1.0.0");
    expect(await latestOf(member)).toBe("1.0.0");
  });
});
