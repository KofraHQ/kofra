import { describe, expect, it } from "vitest";
import { Agent, freshApp, PNG, releaseForm, setupStore, userAgent } from "./helpers.js";

const APP = { slug: "fleet-flasher", name: "Fleet Flasher", type: "windows", summary: "Flash many boards at once", description: "Long text" };
const WIN = { "user-agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64)" };
const LINUX = { "user-agent": "Mozilla/5.0 (X11; Linux x86_64)" };

async function storeWithPublisher(policy?: Record<string, unknown>) {
  const { app, db } = await freshApp();
  const admin = await setupStore(app, policy);
  const pub = await userAgent(app, admin, "pub@example.com", "publisher");
  const member = await userAgent(app, admin, "member@example.com", "member");
  expect((await pub.post("/api/v1/apps", APP)).statusCode).toBe(201);
  return { app, db, admin, pub, member };
}

describe("publishing and review", () => {
  it("holds a new app's first release for review, then publishes later ones directly", async () => {
    const { admin, pub, member } = await storeWithPublisher();
    const r1 = await pub.post("/api/v1/apps/fleet-flasher/releases", releaseForm("1.0.0", { "ff-1.0.0-x64.msi": "win", "ff_1.0.0_amd64.deb": "deb" }, { notes: "First" }));
    expect(r1.statusCode).toBe(201);
    expect(r1.json().state).toBe("in_review");

    // Members don't see unreviewed apps; the publisher does under "mine".
    expect((await member.get("/api/v1/apps")).json().total).toBe(0);
    expect((await pub.get("/api/v1/apps?mine=1")).json().items[0].pendingReleases).toBe(1);

    const queue = (await admin.get("/api/v1/releases")).json().items;
    expect(queue).toHaveLength(1);
    expect(queue[0].firstRelease).toBe(true);
    expect(queue[0].files.map((f: { os: string }) => f.os).sort()).toEqual(["linux", "windows"]);
    expect((await admin.post(`/api/v1/releases/${queue[0].id}/approve`)).statusCode).toBe(200);

    const r2 = await pub.post("/api/v1/apps/fleet-flasher/releases", releaseForm("1.1.0", { "ff-1.1.0-x64.msi": "win2" }));
    expect(r2.json().state).toBe("published");
    expect((await pub.post("/api/v1/apps/fleet-flasher/releases", releaseForm("1.1.0", { "ff.msi": "again" }))).statusCode).toBe(409);
  });

  it("lets admins reject with a note", async () => {
    const { admin, pub } = await storeWithPublisher();
    const r = (await pub.post("/api/v1/apps/fleet-flasher/releases", releaseForm("1.0.0", { "a.msi": "x" }))).json();
    expect((await admin.post(`/api/v1/releases/${r.id}/reject`, {})).statusCode).toBe(422);
    expect((await admin.post(`/api/v1/releases/${r.id}/reject`, { note: "Unsigned installer" })).statusCode).toBe(200);
    const detail = (await pub.get("/api/v1/apps/fleet-flasher")).json();
    expect(detail.releases[0]).toMatchObject({ state: "rejected", reviewNote: "Unsigned installer" });
  });

  it("publishes from CI with an API token and records the source", async () => {
    const { app, pub } = await storeWithPublisher({ reviewMode: "auto" });
    const { token } = (await pub.post("/api/v1/tokens", { name: "GitHub" })).json();
    const ci = new Agent(app);
    const res = await ci.req("POST", "/api/v1/apps/fleet-flasher/releases", releaseForm("2.0.0", { "ff-2.0.0-arm64.msi": "arm" }), { authorization: `Bearer ${token}`, origin: "" });
    expect(res.statusCode).toBe(201);
    expect(res.json().state).toBe("published");
    const d = (await pub.get("/api/v1/apps/fleet-flasher")).json();
    expect(d.latest).toMatchObject({ version: "2.0.0", source: "ci" });
    expect(d.latest.files[0]).toMatchObject({ os: "windows", arch: "arm64" });
  });

  it("stops other publishers changing an app they don't own", async () => {
    const { app, admin } = await storeWithPublisher();
    const other = await userAgent(app, admin, "other@example.com", "publisher");
    expect((await other.patch("/api/v1/apps/fleet-flasher", { name: "Hijacked" })).statusCode).toBe(403);
    expect((await other.post("/api/v1/apps/fleet-flasher/releases", releaseForm("9.9.9", { "x.msi": "x" }))).statusCode).toBe(403);
  });
});

describe("device-aware catalogue and downloads", () => {
  it("offers the right build for the visitor, sorts matching apps first and counts downloads", async () => {
    const { admin, pub, member } = await storeWithPublisher({ reviewMode: "auto" });
    await pub.post("/api/v1/apps", { ...APP, slug: "mac-only", name: "Mac Only", type: "macos" });
    await pub.post("/api/v1/apps/mac-only/releases", releaseForm("1.0.0", { "m-1.0.0-universal.dmg": "mac" }));
    await pub.post("/api/v1/apps/fleet-flasher/releases", releaseForm("1.0.0", { "ff-1.0.0-x64.msi": "win", "ff_1.0.0_amd64.deb": "deb" }));

    const onWindows = (await member.get("/api/v1/apps", WIN)).json();
    expect(onWindows.client).toEqual({ os: "windows", arch: "x64" });
    expect(onWindows.items[0].slug).toBe("fleet-flasher");
    expect(onWindows.items[0].match.fileName).toBe("ff-1.0.0-x64.msi");
    expect(onWindows.items.find((i: { slug: string }) => i.slug === "mac-only").match).toBeNull();

    const linuxDetail = (await member.get("/api/v1/apps/fleet-flasher", LINUX)).json();
    expect(linuxDetail.match.fileName).toBe("ff_1.0.0_amd64.deb");

    const dl = await member.get(linuxDetail.match.url, LINUX);
    expect(dl.statusCode).toBe(200);
    expect(dl.body).toBe("deb");
    expect(dl.headers["content-disposition"]).toContain('filename="ff_1.0.0_amd64.deb"');
    await member.get(linuxDetail.match.url, LINUX);

    const after = (await member.get("/api/v1/apps/fleet-flasher")).json();
    expect(after.downloads.total).toBe(2);
    expect(after.downloads.daily.at(-1).n).toBe(2);
    const stats = (await admin.get("/api/v1/stats")).json();
    expect(stats.totals.downloads).toBe(2);
    expect(stats.byOs[0]).toEqual({ os: "linux", downloads: 2 });
  });

  it("requires sign-in to browse by default and can open the store to anyone", async () => {
    const { app, admin } = await storeWithPublisher();
    const anon = new Agent(app);
    expect((await anon.get("/api/v1/apps")).statusCode).toBe(401);
    await admin.patch("/api/v1/store", { policy: { requireSignIn: false } });
    expect((await anon.get("/api/v1/apps")).statusCode).toBe(200);
  });
});

describe("screenshots, ratings, reviews and likes", () => {
  it("handles the storefront social features", async () => {
    const { app, pub, member, admin } = await storeWithPublisher({ reviewMode: "auto" });
    await pub.post("/api/v1/apps/fleet-flasher/releases", releaseForm("1.0.0", { "ff-x64.msi": "x" }));

    const fd = new FormData();
    fd.append("files", new Blob([PNG], { type: "image/png" }), "one.png");
    fd.append("files", new Blob([PNG], { type: "image/png" }), "two.png");
    const shots = await pub.post("/api/v1/apps/fleet-flasher/screenshots", fd);
    expect(shots.statusCode).toBe(201);
    const bad = new FormData();
    bad.append("files", new Blob(["<svg/>"], { type: "image/svg+xml" }), "x.svg");
    expect((await pub.post("/api/v1/apps/fleet-flasher/screenshots", bad)).statusCode).toBe(415);
    const img = await member.get(shots.json().items[0].url);
    expect(img.headers["content-type"]).toBe("image/png");

    expect((await pub.put("/api/v1/apps/fleet-flasher/review", { rating: 5 })).statusCode).toBe(403);
    expect((await member.put("/api/v1/apps/fleet-flasher/review", { rating: 4, body: "Good" })).statusCode).toBe(200);
    expect((await member.put("/api/v1/apps/fleet-flasher/review", { rating: 5, body: "Great now" })).statusCode).toBe(200);
    const other = await userAgent(app, admin, "o@example.com", "member");
    await other.put("/api/v1/apps/fleet-flasher/review", { rating: 2 });
    await member.put("/api/v1/apps/fleet-flasher/like");
    await member.put("/api/v1/apps/fleet-flasher/like");

    const d = (await member.get("/api/v1/apps/fleet-flasher")).json();
    expect(d.screenshots).toHaveLength(2);
    expect(d.rating).toMatchObject({ average: 3.5, count: 2 });
    expect(d.rating.histogram[0]).toEqual({ star: 5, count: 1 });
    expect(d.likes).toEqual({ count: 1, likedByMe: true });
    expect(d.myReview).toMatchObject({ rating: 5, body: "Great now" });

    const reviews = (await member.get("/api/v1/apps/fleet-flasher/reviews")).json().items;
    expect(reviews[0]).toMatchObject({ body: "Great now", mine: true, version: "1.0.0" });
    expect((await admin.del(`/api/v1/reviews/${reviews[0].id}`)).statusCode).toBe(200);
    expect((await member.get("/api/v1/apps/fleet-flasher")).json().rating.count).toBe(1);
  });
});

describe("web pages", () => {
  it("serves the shell, login and setup pages and assets", async () => {
    const { app } = await freshApp();
    const a = new Agent(app);
    for (const url of ["/", "/browse", "/top", "/new", "/updates", "/category/windows", "/apps/anything", "/publish", "/login", "/setup"]) {
      const r = await a.get(url);
      expect(r.statusCode, url).toBe(200);
      expect(r.headers["content-type"]).toContain("text/html");
    }
    expect((await a.get("/assets/fonts/Geist-Variable.woff2")).headers["cache-control"]).toContain("immutable");
    expect((await a.get("/assets/..%2Fpackage.json")).statusCode).toBe(404);
  });
});

describe("the console", () => {
  it("opens only for admins and reviewers, and the server enforces it", async () => {
    const { app, admin, pub, member } = await storeWithPublisher();
    const reviewer = await userAgent(app, admin, "rev@example.com", "member");
    const role = (await admin.post("/api/v1/roles", { name: "Release reviewer", permissions: ["releases.review"] })).json();
    const revId = (await admin.get("/api/v1/users")).json().items.find((u: { email: string }) => u.email === "rev@example.com").id;
    expect((await admin.put(`/api/v1/users/${revId}/roles`, { ids: [role.id] })).statusCode).toBe(200);

    // Signed out: off to sign in, and back here afterwards.
    const out = await new Agent(app).get("/console/settings");
    expect(out.statusCode).toBe(302);
    expect(out.headers.location).toBe("/login?next=%2Fconsole%2Fsettings");

    // Members and publishers without a review role are sent back to the store.
    for (const a of [member, pub]) {
      const r = await a.get("/console/review");
      expect(r.statusCode).toBe(302);
      expect(r.headers.location).toBe("/");
    }

    for (const a of [admin, reviewer]) {
      const r = await a.get("/console/review");
      expect(r.statusCode).toBe(200);
      expect(r.headers["content-type"]).toContain("text/html");
      expect(r.headers["cache-control"]).toContain("no-cache");
    }

    expect((await member.get("/api/v1/auth/session")).json().user.console).toBe(false);
    expect((await reviewer.get("/api/v1/auth/session")).json().user.console).toBe(true);
    expect((await admin.get("/api/v1/auth/session")).json().user.console).toBe(true);
  });

  it("moves old admin links to the console", async () => {
    const { app } = await freshApp();
    const a = new Agent(app);
    const people = await a.get("/admin/users?q=ana");
    expect(people.statusCode).toBe(301);
    expect(people.headers.location).toBe("/console/people?q=ana");
    const review = await a.get("/admin/review");
    expect(review.statusCode).toBe(301);
    expect(review.headers.location).toBe("/console/review");
  });

  it("lists every app, unreleased ones too, for admins and reviewers only", async () => {
    const { app, admin, member } = await storeWithPublisher();
    // The app has no approved release yet, so the store hides it.
    expect((await member.get("/api/v1/apps")).json().total).toBe(0);
    expect((await member.get("/api/v1/apps?all=1")).statusCode).toBe(403);
    expect([401, 403]).toContain((await new Agent(app).get("/api/v1/apps?all=1")).statusCode);
    const all = (await admin.get("/api/v1/apps?all=1")).json();
    expect(all.items.map((a: { slug: string }) => a.slug)).toEqual(["fleet-flasher"]);
  });
});

describe("my downloads", () => {
  it("lists the apps someone downloaded, newest first, and needs a sign-in", async () => {
    const { app, admin, pub, member } = await storeWithPublisher();
    await pub.post("/api/v1/apps/fleet-flasher/releases", releaseForm("1.0.0", { "ff-1.0.0-x64.msi": "win" }));
    const queue = (await admin.get("/api/v1/releases")).json().items;
    await admin.post(`/api/v1/releases/${queue[0].id}/approve`);

    expect((await member.get("/api/v1/apps?downloaded=1")).json().items).toEqual([]);
    const d = (await member.get("/api/v1/apps/fleet-flasher")).json();
    const file = d.releases[0].files[0];
    expect((await member.get(`/download/${file.id}`)).statusCode).toBe(200);

    const mine = (await member.get("/api/v1/apps?downloaded=1")).json().items;
    expect(mine.map((a: { slug: string }) => a.slug)).toEqual(["fleet-flasher"]);
    expect(mine[0].downloadedAt).toBeTruthy();
    expect((await new Agent(app).get("/api/v1/apps?downloaded=1")).statusCode).toBe(401);
  });
});

describe("ordering", () => {
  it("lists the most recently updated matching app first", async () => {
    const { pub, member, db } = await storeWithPublisher({ reviewMode: "auto" });
    await pub.post("/api/v1/apps", { ...APP, slug: "older", name: "Older" });
    await pub.post("/api/v1/apps/older/releases", releaseForm("1.0.0", { "o-x64.msi": "o" }));
    await pub.post("/api/v1/apps/fleet-flasher/releases", releaseForm("1.0.0", { "f-x64.msi": "f" }));
    // Make "older" a Monday release and the other a Sunday one a day later, so text sorting would get it wrong.
    await db.query("UPDATE releases SET published_at = '2026-12-07T10:00:00Z' WHERE version = '1.0.0' AND app_id = (SELECT id FROM apps WHERE slug = 'older')");
    await db.query("UPDATE releases SET published_at = '2026-12-13T10:00:00Z' WHERE version = '1.0.0' AND app_id = (SELECT id FROM apps WHERE slug = 'fleet-flasher')");
    const items = (await member.get("/api/v1/apps", WIN)).json().items;
    expect(items.map((i: { slug: string }) => i.slug)).toEqual(["fleet-flasher", "older"]);
  });
});
