import { describe, expect, it } from "vitest";
import { buildApp } from "../src/app.js";
import { hashPassword, verifyPassword } from "../src/passwords.js";
import { MemoryRepository } from "../src/repository.js";

const TOKEN = "test-setup-token";
const body = {
  admin: { email: "admin@example.com", password: "correct horse battery" },
  store: { name: "Acme Tools" },
  theme: { colors: { accent: "#C2410C" } },
};

function fresh() {
  const repo = new MemoryRepository();
  return { repo, ...buildApp({ repo, setupToken: TOKEN }) };
}

describe("setup", () => {
  it("reports setup required, then completes once", async () => {
    const { app, repo } = fresh();
    expect((await app.inject({ url: "/api/v1/setup/status" })).json()).toEqual({ setupRequired: true });

    const res = await app.inject({ method: "POST", url: "/api/v1/setup", headers: { "x-setup-token": TOKEN }, payload: body });
    expect(res.statusCode).toBe(201);
    const { store } = res.json();
    expect(store.slug).toBe("acme-tools");
    expect(store.theme.colors.accent).toBe("#C2410C");
    expect(store.theme.colors.primary).toBe("#B45309");

    const admin = await repo.findUserByEmail("ADMIN@example.com");
    expect(admin?.isAdmin).toBe(true);
    expect(await verifyPassword("correct horse battery", admin!.passwordHash)).toBe(true);

    expect((await app.inject({ url: "/api/v1/setup/status" })).json()).toEqual({ setupRequired: false });
    const again = await app.inject({ method: "POST", url: "/api/v1/setup", headers: { "x-setup-token": TOKEN }, payload: body });
    expect(again.statusCode).toBe(409);
  });

  it("rejects a missing or wrong token", async () => {
    const { app } = fresh();
    expect((await app.inject({ method: "POST", url: "/api/v1/setup", payload: body })).statusCode).toBe(401);
    const wrong = await app.inject({ method: "POST", url: "/api/v1/setup", headers: { "x-setup-token": "nope" }, payload: body });
    expect(wrong.statusCode).toBe(401);
    expect(wrong.headers["content-type"]).toContain("application/problem+json");
  });

  it("rejects a weak password", async () => {
    const { app } = fresh();
    const res = await app.inject({
      method: "POST", url: "/api/v1/setup", headers: { "x-setup-token": TOKEN },
      payload: { ...body, admin: { email: "a@b.co", password: "short" } },
    });
    expect(res.statusCode).toBe(422);
  });
});

describe("store and theme", () => {
  it("serves default theme before setup and the store's theme after", async () => {
    const { app } = fresh();
    const before = await app.inject({ url: "/theme.css" });
    expect(before.headers["content-type"]).toContain("text/css");
    expect(before.body).toContain("--kofra-color-primary: #B45309;");
    expect((await app.inject({ url: "/api/v1/store" })).statusCode).toBe(503);

    await app.inject({ method: "POST", url: "/api/v1/setup", headers: { "x-setup-token": TOKEN }, payload: body });
    expect((await app.inject({ url: "/theme.css" })).body).toContain("--kofra-color-accent: #C2410C;");

    const store = (await app.inject({ url: "/api/v1/store" })).json();
    expect(store.name).toBe("Acme Tools");
    expect(store.policy).toBeUndefined();
  });

  it("answers health checks", async () => {
    const { app } = fresh();
    expect((await app.inject({ url: "/healthz" })).json()).toEqual({ ok: true });
  });
});

describe("passwords", () => {
  it("does not verify a different password", async () => {
    const h = await hashPassword("a long enough password");
    expect(await verifyPassword("another long password", h)).toBe(false);
  });
});

describe("web ui", () => {
  it("serves the setup page, storefront and assets", async () => {
    const { app } = fresh();
    const setup = await app.inject({ url: "/setup" });
    expect(setup.statusCode).toBe(200);
    expect(setup.headers["content-type"]).toContain("text/html");
    expect((await app.inject({ url: "/" })).body).toContain("/assets/store.js");
    expect((await app.inject({ url: "/assets/setup.js" })).headers["content-type"]).toContain("javascript");
    expect((await app.inject({ url: "/assets/..%2Fpackage.json" })).statusCode).toBe(404);
  });
});

describe("catalogue", () => {
  it("lists, filters and searches apps", async () => {
    const { app, repo } = fresh();
    const { demoCatalogue } = await import("../src/demo.js");
    repo.seedCatalogue(demoCatalogue(Date.parse("2026-12-14T12:00:00Z")));
    const all = (await app.inject({ url: "/api/v1/apps" })).json();
    expect(all.total).toBe(9);
    expect(all.items[0].slug).toBe("fleet-flasher");
    expect((await app.inject({ url: "/api/v1/apps?type=python" })).json().items.map((i: { slug: string }) => i.slug)).toEqual(["canbus-tools"]);
    expect((await app.inject({ url: "/api/v1/apps?q=modbus" })).json().total).toBe(1);
  });

  it("serves bundled fonts with a long cache", async () => {
    const { app } = fresh();
    const res = await app.inject({ url: "/assets/fonts/Geist-Variable.woff2" });
    expect(res.statusCode).toBe(200);
    expect(res.headers["content-type"]).toBe("font/woff2");
    expect(res.headers["cache-control"]).toContain("immutable");
  });
});

describe("theme preview", () => {
  it("renders scoped css and reports contrast problems", async () => {
    const { app } = fresh();
    const ok = (await app.inject({ method: "POST", url: "/api/v1/theme/preview", payload: { colors: { primary: "#1D4ED8" } } })).json();
    expect(ok.css.startsWith(".preview-frame {")).toBe(true);
    expect(ok.issues).toEqual([]);
    const bad = (await app.inject({ method: "POST", url: "/api/v1/theme/preview", payload: { colors: { primary: "#FDE68A" } } })).json();
    expect(bad.issues.map((i: { pair: string }) => i.pair)).toContain("primary on background (links, focus)");
    expect((await app.inject({ method: "POST", url: "/api/v1/theme/preview", payload: { colors: { primary: "red" } } })).statusCode).toBe(422);
  });
});
