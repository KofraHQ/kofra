import { describe, expect, it } from "vitest";
import { freshApp, releaseForm, setupStore, userAgent } from "./helpers.js";

const APP = { slug: "fleet-flasher", name: "=Fleet Flasher", type: "windows", summary: "Flash many boards at once", description: "Long text" };
const WIN = { "user-agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64)" };
const LINUX = { "user-agent": "Mozilla/5.0 (X11; Linux x86_64)" };

async function storeWithInstalls() {
  const { app, db } = await freshApp();
  const admin = await setupStore(app, { reviewMode: "auto" });
  const pub = await userAgent(app, admin, "pub@example.com", "publisher");
  const member = await userAgent(app, admin, "member@example.com", "member");
  const other = await userAgent(app, admin, "other@example.com", "publisher");
  expect((await pub.post("/api/v1/apps", APP)).statusCode).toBe(201);
  await pub.post("/api/v1/apps/fleet-flasher/releases", releaseForm("1.0.0", { "ff-1.0.0-x64.msi": "win", "ff_1.0.0_amd64.deb": "deb" }));
  const v1 = (await member.get("/api/v1/apps/fleet-flasher", WIN)).json().match.url;
  const v1linux = (await member.get("/api/v1/apps/fleet-flasher", LINUX)).json().match.url;
  await member.get(v1, WIN);
  await member.get(v1linux, LINUX);
  await pub.get(v1, WIN);
  await pub.post("/api/v1/apps/fleet-flasher/releases", releaseForm("1.1.0", { "ff-1.1.0-x64.msi": "win2" }));
  const v2 = (await member.get("/api/v1/apps/fleet-flasher", WIN)).json().match.url;
  await member.get(v2, WIN);
  // Installs from 60 and 200 days ago, to fall inside the longer ranges only.
  await db.query("UPDATE downloads SET at = now() - interval '60 days' WHERE id = (SELECT min(id) FROM downloads)");
  await db.query("UPDATE downloads SET at = now() - interval '200 days' WHERE id = (SELECT min(id) + 1 FROM downloads)");
  return { app, db, admin, pub, member, other };
}

describe("install statistics", () => {
  it("counts an app's installs per range, per version and per platform", async () => {
    const { pub } = await storeWithInstalls();
    const d30 = (await pub.get("/api/v1/apps/fleet-flasher/installs")).json();
    expect(d30).toMatchObject({ range: "30d", step: "day", totals: { installs: 2, people: 2, allTime: 4 } });
    expect(d30.series).toHaveLength(30);
    expect(d30.series.at(-1).n).toBe(2);
    expect(d30.versions.map((v: { version: string; installs: number }) => [v.version, v.installs])).toEqual([["1.1.0", 1], ["1.0.0", 1]]);
    expect(d30.platforms).toEqual([{ os: "windows", installs: 2 }]);

    const d90 = (await pub.get("/api/v1/apps/fleet-flasher/installs?range=90d")).json();
    expect(d90.series).toHaveLength(90);
    expect(d90.totals.installs).toBe(3);
    expect(d90.series.reduce((n: number, p: { n: number }) => n + p.n, 0)).toBe(3);

    const y = (await pub.get("/api/v1/apps/fleet-flasher/installs?range=1y")).json();
    expect(y.step).toBe("week");
    expect(y.series.length).toBeGreaterThanOrEqual(52);
    expect(y.series.length).toBeLessThanOrEqual(54);
    expect(y.totals.installs).toBe(4);
    expect(y.series.reduce((n: number, p: { n: number }) => n + p.n, 0)).toBe(4);
    expect(y.versions.find((v: { version: string }) => v.version === "1.0.0").installs).toBe(3);
    expect(y.platforms.map((p: { os: string }) => p.os).sort()).toEqual(["linux", "windows"]);

    // The shorter ranges match the telemetry switch on the same page: hourly for a day, daily for a week.
    const h = (await pub.get("/api/v1/apps/fleet-flasher/installs?range=24h")).json();
    expect(h.step).toBe("hour");
    expect(h.series).toHaveLength(24);
    expect(h.series.at(-1).day).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:00$/);
    const w = (await pub.get("/api/v1/apps/fleet-flasher/installs?range=7d")).json();
    expect(w.step).toBe("day");
    expect(w.series).toHaveLength(7);

    expect((await pub.get("/api/v1/apps/fleet-flasher/installs?range=5y")).statusCode).toBe(422);
  });

  it("shows an app's installs only to its owner and people who see every app's insights", async () => {
    const { admin, member, other } = await storeWithInstalls();
    expect((await member.get("/api/v1/apps/fleet-flasher/installs")).statusCode).toBe(403);
    expect((await other.get("/api/v1/apps/fleet-flasher/installs.csv")).statusCode).toBe(403);
    expect((await admin.get("/api/v1/apps/fleet-flasher/installs")).statusCode).toBe(200);
    expect((await admin.get("/api/v1/apps/nope/installs")).statusCode).toBe(404);
    expect((await member.get("/api/v1/stats")).statusCode).toBe(403);
    expect((await member.get("/api/v1/stats.csv")).statusCode).toBe(403);
    const { id } = (await admin.post("/api/v1/roles", { name: "Analysts", permissions: ["insights.view"] })).json();
    const me = (await member.get("/api/v1/auth/session")).json().user;
    expect((await admin.put(`/api/v1/roles/${id}/members`, { ids: [me.id] })).statusCode).toBe(200);
    expect((await member.get("/api/v1/apps/fleet-flasher/installs")).statusCode).toBe(200);
    expect((await member.get("/api/v1/stats?range=90d")).statusCode).toBe(200);
  });

  it("exports an app's installs as CSV, one row per day, version and platform", async () => {
    const { pub } = await storeWithInstalls();
    const res = await pub.get("/api/v1/apps/fleet-flasher/installs.csv?range=1y");
    expect(res.statusCode).toBe(200);
    expect(res.headers["content-type"]).toContain("text/csv");
    expect(res.headers["content-disposition"]).toContain('filename="fleet-flasher-installs-1y.csv"');
    const lines = res.body.trim().split("\r\n");
    expect(lines[0]).toBe("date,version,platform,installs,people");
    expect(lines).toHaveLength(5);
    const today = new Date().toISOString().slice(0, 10);
    expect(lines.filter((l: string) => l.endsWith("1.1.0,windows,1,1"))).toHaveLength(1);
    expect(lines.filter((l: string) => l.startsWith(today)).map((l: string) => l.slice(11))).toEqual(["1.0.0,windows,1,1", "1.1.0,windows,1,1"]);
    expect(lines.filter((l: string) => l.endsWith("1.0.0,linux,1,1"))).toHaveLength(1);
    const d30 = (await pub.get("/api/v1/apps/fleet-flasher/installs.csv")).body.trim().split("\r\n");
    expect(d30).toHaveLength(3);
  });

  it("reports store-wide installs per range and exports them", async () => {
    const { admin } = await storeWithInstalls();
    const s30 = (await admin.get("/api/v1/stats")).json();
    expect(s30).toMatchObject({ range: "30d", step: "day" });
    expect(s30.totals).toMatchObject({ downloads: 4, downloads30d: 2, downloadsInRange: 2 });
    expect(s30.daily).toHaveLength(30);
    expect(s30.topApps[0]).toMatchObject({ slug: "fleet-flasher", downloads: 2 });

    const y = (await admin.get("/api/v1/stats?range=1y")).json();
    expect(y.step).toBe("week");
    expect(y.totals.downloadsInRange).toBe(4);
    expect(y.topApps[0].downloads).toBe(4);
    expect(y.byOs.reduce((n: number, o: { downloads: number }) => n + o.downloads, 0)).toBe(4);

    const csv = await admin.get("/api/v1/stats.csv?range=1y");
    expect(csv.statusCode).toBe(200);
    const lines = csv.body.trim().split("\r\n");
    expect(lines[0]).toBe("date,app,name,version,platform,installs,people");
    // The app's name starts with "=", so a spreadsheet must not read it as a formula.
    expect(lines[1]).toContain(",fleet-flasher,'=Fleet Flasher,");
  });
});
