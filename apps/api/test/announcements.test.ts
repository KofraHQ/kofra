import { describe, expect, it } from "vitest";
import { Agent, freshApp, setupStore, userAgent } from "./helpers.js";

const iso = (ms: number) => new Date(Date.now() + ms).toISOString();

describe("announcements", () => {
  it("shows each live announcement once to the right audience", async () => {
    const { app } = await freshApp();
    const admin = await setupStore(app);
    const member = await userAgent(app, admin, "m@example.com", "member");
    const pub = await userAgent(app, admin, "p@example.com", "publisher");

    expect((await admin.post("/api/v1/announcements", { title: "Store moves to the new server on Friday", kind: "important" })).statusCode).toBe(201);
    await admin.post("/api/v1/announcements", { title: "For publishers", audience: "publishers" });
    await admin.post("/api/v1/announcements", { title: "Next week", startsAt: iso(7 * 86_400_000) });
    await admin.post("/api/v1/announcements", { title: "Over", startsAt: iso(-2 * 86_400_000), endsAt: iso(-86_400_000) });

    const forMember = (await member.get("/api/v1/announcements/current")).json().items;
    expect(forMember.map((n: { title: string }) => n.title)).toEqual(["Store moves to the new server on Friday"]);
    const forPub = (await pub.get("/api/v1/announcements/current")).json().items.map((n: { title: string }) => n.title);
    expect(forPub).toEqual(["Store moves to the new server on Friday", "For publishers"]);

    // Closing it records a read; it doesn't come back for that person, but does for others.
    expect((await member.post(`/api/v1/announcements/${forMember[0].id}/read`)).statusCode).toBe(204);
    expect((await member.get("/api/v1/announcements/current")).json().items).toHaveLength(0);
    expect((await pub.get("/api/v1/announcements/current")).json().items).toHaveLength(2);

    const list = (await admin.get("/api/v1/announcements")).json();
    const byTitle = Object.fromEntries(list.items.map((n: { title: string }) => [n.title, n]));
    expect(byTitle["Next week"].status).toBe("scheduled");
    expect(byTitle["Over"].status).toBe("ended");
    expect(byTitle["Store moves to the new server on Friday"]).toMatchObject({ status: "live", reads: 2 }); // the author and the member
    expect((await admin.get("/api/v1/announcements/current")).json().items).toHaveLength(0); // authors don't get their own popups
    expect(list.people.everyone).toBe(3);
  });

  it("links an app, validates buttons and dates, and lets admins edit and end", async () => {
    const { app } = await freshApp();
    const admin = await setupStore(app);
    await admin.post("/api/v1/apps", { slug: "fleet-flasher", name: "Fleet Flasher", type: "windows", summary: "Flash many boards" });

    expect((await admin.post("/api/v1/announcements", { title: "x", ctaLabel: "Open" })).statusCode).toBe(422);
    expect((await admin.post("/api/v1/announcements", { title: "x", ctaLabel: "Open", ctaUrl: "javascript:alert(1)" })).statusCode).toBe(422);
    expect((await admin.post("/api/v1/announcements", { title: "x", startsAt: iso(0), endsAt: iso(-1000) })).statusCode).toBe(422);
    expect((await admin.post("/api/v1/announcements", { title: "x", app: "nope" })).statusCode).toBe(422);

    const { id } = (await admin.post("/api/v1/announcements", {
      kind: "update", title: "Fleet Flasher 4.2 is out", body: "Per-port logs.", app: "fleet-flasher", ctaLabel: "See what's new", ctaUrl: "/apps/fleet-flasher",
    })).json();
    const [n] = (await (await userAgent(app, admin, "m@example.com", "member")).get("/api/v1/announcements/current")).json().items;
    expect(n.app).toMatchObject({ slug: "fleet-flasher", name: "Fleet Flasher" });
    expect(n).toMatchObject({ kind: "update", ctaUrl: "/apps/fleet-flasher" });

    expect((await admin.patch(`/api/v1/announcements/${id}`, { endsAt: iso(-86_400_000) })).statusCode).toBe(422);
    expect((await admin.patch(`/api/v1/announcements/${id}`, { title: "Fleet Flasher 4.2 is here", endsAt: iso(1000) })).statusCode).toBe(200);
    expect((await admin.get("/api/v1/announcements")).json().items[0].title).toBe("Fleet Flasher 4.2 is here");
    await admin.del(`/api/v1/announcements/${id}`);
    expect((await admin.get("/api/v1/announcements")).json().items).toHaveLength(0);
  });

  it("is managed by admins only, and needs sign-in when the store does", async () => {
    const { app } = await freshApp();
    const admin = await setupStore(app);
    const pub = await userAgent(app, admin, "p@example.com", "publisher");
    expect((await pub.post("/api/v1/announcements", { title: "Hi" })).statusCode).toBe(403);
    expect((await pub.get("/api/v1/announcements")).statusCode).toBe(403);
    expect((await new Agent(app).get("/api/v1/announcements/current")).statusCode).toBe(401);
  });
});
