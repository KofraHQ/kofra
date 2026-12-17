import { describe, expect, it } from "vitest";
import { Agent, PNG, freshApp, setupStore, userAgent } from "./helpers.js";

const APPLY = { appName: "Board Doctor", reason: "Checks lab boards over USB before they reach the line", team: "Firmware", platforms: ["Windows", "Linux"], sourceUrl: "https://git.example.com/fw/board-doctor" };

describe("profile", () => {
  it("sets the username from the account, fixed, and asks once for name and team", async () => {
    const { app } = await freshApp();
    const admin = await setupStore(app);
    const a = await userAgent(app, admin, "Priya.Raman@example.com", "member");
    const b = await userAgent(app, admin, "priya.raman@another.example", "member");

    expect((await a.get("/api/v1/auth/session")).json().user).toMatchObject({ profileComplete: false, username: "priya.raman", team: null });
    // Same name before the @ elsewhere: a number is added.
    expect((await b.get("/api/v1/me/profile")).json()).toMatchObject({ username: "priya.raman2", email: "priya.raman@another.example", completed: false, authSource: "local" });

    expect((await a.put("/api/v1/me/profile", { name: "Priya", team: "" })).statusCode).toBe(422); // team is required
    expect((await a.put("/api/v1/me/profile", { name: "", team: "Firmware" })).statusCode).toBe(422); // and the name
    const saved = await a.put("/api/v1/me/profile", { name: "Priya Raman", team: "Firmware Tools", username: "boss", email: "boss@example.com" });
    expect(saved.json()).toMatchObject({ name: "Priya Raman", username: "priya.raman", team: "Firmware Tools" });
    expect((await a.get("/api/v1/auth/session")).json().user).toMatchObject({ profileComplete: true, username: "priya.raman", team: "Firmware Tools", name: "Priya Raman", email: "priya.raman@example.com" });

    // Teams people type become suggestions for everyone else, and admins see the details on People.
    expect((await b.get("/api/v1/me/profile")).json().teams).toContain("Firmware Tools");
    const people = (await admin.get("/api/v1/users")).json();
    const list = people.items ?? people.users ?? people;
    expect(list.find((x: { email: string }) => x.email === "priya.raman@example.com")).toMatchObject({ username: "priya.raman", team: "Firmware Tools" });
  });
});

describe("publisher application form", () => {
  it("asks the standard questions and stores the answers", async () => {
    const { app } = await freshApp();
    const admin = await setupStore(app);
    const dev = await userAgent(app, admin, "dev@example.com", "member");

    const mine = (await dev.get("/api/v1/developer-requests/mine")).json();
    expect(mine.form.map((f: { id: string }) => f.id)).toEqual(["appName", "reason", "team", "platforms", "sourceUrl", "contact"]);

    const missing = await dev.post("/api/v1/developer-requests", { answers: { ...APPLY, sourceUrl: "" } });
    expect(missing.statusCode).toBe(422);
    expect((await dev.post("/api/v1/developer-requests", { answers: { ...APPLY, sourceUrl: "ftp://x" } })).statusCode).toBe(422);
    expect((await dev.post("/api/v1/developer-requests", { answers: { ...APPLY, platforms: ["Mainframe"] } })).statusCode).toBe(422);
    expect((await dev.post("/api/v1/developer-requests", { answers: { ...APPLY, contact: "not an email" } })).statusCode).toBe(422);
    expect((await dev.post("/api/v1/developer-requests", { answers: APPLY })).statusCode).toBe(201);

    const item = (await admin.get("/api/v1/developer-requests")).json().items[0];
    expect(item.reason).toBe(APPLY.reason);
    const byId = Object.fromEntries(item.answers.map((x: { id: string; value: unknown }) => [x.id, x.value]));
    expect(byId).toMatchObject({ appName: "Board Doctor", platforms: ["Windows", "Linux"], sourceUrl: APPLY.sourceUrl });
  });

  it("lets admins change the questions, but keeps the reason question", async () => {
    const { app } = await freshApp();
    const admin = await setupStore(app);
    const dev = await userAgent(app, admin, "dev@example.com", "member");
    expect((await dev.get("/api/v1/developer-requests/form")).statusCode).toBe(403);

    const { fields } = (await admin.get("/api/v1/developer-requests/form")).json();
    const noReason = fields.filter((f: { id: string }) => f.id !== "reason");
    expect((await admin.put("/api/v1/developer-requests/form", { fields: noReason })).statusCode).toBe(422);
    expect((await admin.put("/api/v1/developer-requests/form", { fields: [...fields, { ...fields[0] }] })).statusCode).toBe(422); // duplicate id
    const badSelect = { id: "size", label: "Size", type: "select", required: true, enabled: true, options: ["Only one"] };
    expect((await admin.put("/api/v1/developer-requests/form", { fields: [...fields, badSelect] })).statusCode).toBe(422);

    // Turn the repository link off, ask for the source as a file instead, and add a choice.
    const next = fields.map((f: { id: string }) =>
      f.id === "sourceUrl" ? { ...f, enabled: false } : f.id === "sourceArchive" ? { ...f, enabled: true, required: true } : f);
    next.push({ id: "users", label: "How many people use it?", type: "select", required: true, enabled: true, options: ["Under 10", "10 to 100", "Over 100"] });
    expect((await admin.put("/api/v1/developer-requests/form", { fields: next })).statusCode).toBe(200);

    const asked = (await dev.get("/api/v1/developer-requests/mine")).json().form.map((f: { id: string }) => f.id);
    expect(asked).toContain("sourceArchive");
    expect(asked).not.toContain("sourceUrl");

    const answers = { ...APPLY, users: "10 to 100" };
    // The file is required now.
    expect((await dev.post("/api/v1/developer-requests", { answers })).statusCode).toBe(422);

    const wrong = new FormData();
    wrong.append("answers", JSON.stringify(answers));
    wrong.append("sourceArchive", new Blob(["#!/bin/sh"]), "install.sh");
    expect((await dev.post("/api/v1/developer-requests", wrong)).statusCode).toBe(415);

    const fd = new FormData();
    fd.append("answers", JSON.stringify(answers));
    fd.append("sourceArchive", new Blob(["PK\u0003\u0004 pretend zip"]), "board-doctor.zip");
    const res = await dev.post("/api/v1/developer-requests", fd);
    expect(res.statusCode).toBe(201);

    const item = (await admin.get("/api/v1/developer-requests")).json().items[0];
    const file = item.answers.find((x: { id: string }) => x.id === "sourceArchive").value;
    expect(file).toMatchObject({ name: "board-doctor.zip", url: `/api/v1/developer-requests/${item.id}/files/sourceArchive` });
    expect(file.key).toBeUndefined(); // storage keys stay on the server

    const got = await admin.get(file.url);
    expect(got.statusCode).toBe(200);
    expect(got.body).toBe("PK\u0003\u0004 pretend zip");
    expect(got.headers["content-disposition"]).toContain("attachment");
    expect((await dev.get(file.url)).statusCode).toBe(200); // the applicant can download their own
    const other = await userAgent(app, admin, "other@example.com", "member");
    expect((await other.get(file.url)).statusCode).toBe(404);
  });
});

describe("Discover banners", () => {
  it("shows Kofra's banners by default and the admin's own on top when added", async () => {
    const { app } = await freshApp();
    const admin = await setupStore(app);
    const member = await userAgent(app, admin, "m@example.com", "member");

    expect((await member.get("/api/v1/home")).json()).toEqual({ featured: true, newApps: true, banners: [] });
    expect((await member.put("/api/v1/store/home", { banners: [] })).statusCode).toBe(403);

    const bad = await admin.put("/api/v1/store/home", { banners: [{ title: "x", link: "javascript:alert(1)" }] });
    expect(bad.statusCode).toBe(422);
    expect((await admin.put("/api/v1/store/home", { banners: [{ title: "x", imageUrl: "http://plain.example.com/a.png" }] })).statusCode).toBe(422);

    const up = new FormData();
    up.append("file", new Blob([PNG], { type: "image/png" }), "hack.png");
    const { imageUrl } = (await admin.post("/api/v1/store/banner-image", up)).json();
    expect(imageUrl).toMatch(/^\/media\/banner\/[a-f0-9]{64}\.png$/);
    // Before it's saved on a banner, only admins can see the picture.
    expect((await member.get(imageUrl)).statusCode).toBe(404);
    expect((await admin.get(imageUrl)).statusCode).toBe(200);

    const saved = await admin.put("/api/v1/store/home", {
      featured: false, newApps: true,
      banners: [
        { title: "Hack week", subtitle: "Ship a tool by Friday", link: "/apps", imageUrl, tone: 3 },
        { title: "Hidden", enabled: false },
      ],
    });
    expect(saved.statusCode).toBe(200);
    expect(saved.json().banners[0].id).toMatch(/^[a-f0-9]{8}$/);

    const home = (await member.get("/api/v1/home")).json();
    expect(home).toMatchObject({ featured: false, newApps: true });
    expect(home.banners.map((b: { title: string }) => b.title)).toEqual(["Hack week"]);
    const img = await member.get(imageUrl);
    expect(img.statusCode).toBe(200);
    expect(img.headers["content-type"]).toBe("image/png");
    expect((await admin.get("/api/v1/store/settings")).json().home.banners).toHaveLength(2);
  });

  it("needs sign-in to see banners when the store needs sign-in to browse", async () => {
    const { app } = await freshApp();
    const admin = await setupStore(app);
    const anon = new Agent(app);
    expect((await anon.get("/api/v1/home")).statusCode).toBe(401);
    await admin.patch("/api/v1/store", { policy: { requireSignIn: false } });
    expect((await anon.get("/api/v1/home")).statusCode).toBe(200);
  });
});
