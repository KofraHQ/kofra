import { describe, expect, it } from "vitest";
import { freshApp, releaseForm, setupStore, userAgent } from "./helpers.js";

const basic = (token: string) => `Basic ${Buffer.from(`__token__:${token}`).toString("base64")}`;

async function setup(requireSignIn = false) {
  const { app } = await freshApp();
  const admin = await setupStore(app, { reviewMode: "auto", requireSignIn });
  const pub = await userAgent(app, admin, "pub@example.com", "publisher");
  const member = await userAgent(app, admin, "ana@example.com", "member");
  const made = await pub.post("/api/v1/apps", { slug: "bench-lib", name: "Bench Lib", type: "python", summary: "Rig helpers", description: "x" });
  expect(made.statusCode, made.body).toBe(201);
  const rel = await pub.post("/api/v1/apps/bench-lib/releases", releaseForm("1.2.0", { "bench_lib-1.2.0-py3-none-any.whl": "wheel bytes", "bench-lib-1.2.0.tar.gz": "sdist bytes", "notes.txt": "ignored" }));
  expect(rel.statusCode).toBe(201);
  return { app, admin, pub, member };
}

describe("pip index", () => {
  it("lists projects and links their Python files with checksums", async () => {
    const { app } = await setup();
    const root = await app.inject({ method: "GET", url: "/pypi/simple/" });
    expect(root.statusCode).toBe(200);
    expect(root.headers["content-type"]).toContain("text/html");
    expect(root.body).toContain('<a href="/pypi/simple/bench-lib/">bench-lib</a>');

    // PEP 503: any spelling of the name reaches the same project.
    const page = await app.inject({ method: "GET", url: "/pypi/simple/Bench_Lib/" });
    expect(page.statusCode).toBe(200);
    expect(page.body).toMatch(/href="\/download\/[0-9a-f-]{36}\/bench_lib-1\.2\.0-py3-none-any\.whl#sha256=[0-9a-f]{64}"/);
    expect(page.body).toContain("bench-lib-1.2.0.tar.gz");
    expect(page.body).not.toContain("notes.txt");
    expect((await app.inject({ method: "GET", url: "/pypi/simple/nothing/" })).statusCode).toBe(404);
    expect((await app.inject({ method: "GET", url: "/pypi/simple/bench-lib" })).statusCode).toBe(301);

    // The linked file downloads, by id with or without the name.
    const href = /href="([^"#]+\.whl)/.exec(page.body)![1]!;
    const file = await app.inject({ method: "GET", url: href });
    expect(file.statusCode).toBe(200);
    expect(file.body).toBe("wheel bytes");
  });

  it("asks for a token when sign-in is required, and read-only tokens work for members", async () => {
    const { app, member } = await setup(true);
    const anon = await app.inject({ method: "GET", url: "/pypi/simple/" });
    expect(anon.statusCode).toBe(401);
    expect(anon.headers["www-authenticate"]).toContain("Basic");

    const made = await member.post("/api/v1/tokens", { name: "pip", scopes: ["publish"] });
    expect(made.statusCode).toBe(201);
    const token = made.json().token as string;
    const ok = await app.inject({ method: "GET", url: "/pypi/simple/bench-lib/", headers: { authorization: basic(token) } });
    expect(ok.statusCode).toBe(200);
    // Members only ever get read-only tokens, and those can't change anything.
    expect((await app.inject({ method: "PUT", url: "/api/v1/apps/bench-lib/like", headers: { authorization: `Bearer ${token}` } })).statusCode).toBe(403);
    const href = /href="([^"#]+)/.exec(ok.body)![1]!;
    expect((await app.inject({ method: "GET", url: href, headers: { authorization: basic(token) } })).statusCode).toBe(200);
    expect((await app.inject({ method: "GET", url: "/pypi/simple/", headers: { authorization: basic("kfr_wrong") } })).statusCode).toBe(401);
  });

  it("keeps private apps out of the index for people who can't use them", async () => {
    const { app, admin, pub, member } = await setup();
    const team = (await admin.post("/api/v1/teams", { name: "Hardware" })).json();
    await admin.post(`/api/v1/teams/${team.id}/members`, { email: "pub@example.com" });
    await pub.patch("/api/v1/apps/bench-lib", { visibility: "request", teamIds: [team.id] });
    for (const who of [pub, member]) {
      const r = await who.get("/pypi/simple/bench-lib/");
      expect(r.statusCode).toBe(who === pub ? 200 : 404);
    }
    expect((await app.inject({ method: "GET", url: "/pypi/simple/" })).body).not.toContain("bench-lib");
  });
});
