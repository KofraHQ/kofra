import { existsSync, mkdtempSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { buildApp } from "../src/app.js";
import { loadConfig } from "../src/config.js";
import { type Db, migrate, openDb } from "../src/db.js";
import { importBuiltIn } from "../src/import-builtin.js";
import { Agent, SETUP, TOKEN, releaseForm } from "./helpers.js";
import { secret } from "./secrets.js";

const MIGRATIONS = fileURLToPath(new URL("../../../db/migrations/", import.meta.url));
const quiet = { info: () => {}, warn: () => {} };

/** A data folder with a real built-in database that has a store, people, an app and a release in it. */
async function builtInStore() {
  const dataDir = mkdtempSync(join(tmpdir(), "kofra-import-"));
  const config = { ...loadConfig({}), dataDir, filesDir: join(dataDir, "files"), setupToken: TOKEN };
  const db = await openDb({ dataDir: join(dataDir, "db") });
  await migrate(db, MIGRATIONS);
  const { app } = buildApp({ db, config });
  await app.ready();
  const admin = new Agent(app);
  expect((await admin.post("/api/v1/setup", SETUP, { "x-setup-token": TOKEN })).statusCode).toBe(201);
  await admin.post("/api/v1/users", { email: "dev@example.com", password: secret("user"), role: "publisher" });
  await admin.post("/api/v1/apps", { slug: "tool", name: "Tool", type: "windows", summary: "A tool" });
  expect((await admin.post("/api/v1/apps/tool/releases", releaseForm("1.0.0", { "tool-1.0.0-x64.msi": "msi bytes" }))).statusCode).toBe(201);
  await admin.post("/api/v1/tokens", { name: "CI" }); // text[] column
  await db.query("INSERT INTO passkeys (id, user_id, store_id, public_key) SELECT '\\xdeadbeef'::bytea, id, store_id, '\\x0102'::bytea FROM users LIMIT 1"); // bytea
  await db.query("INSERT INTO audit_events (store_id, source, action, target, details, hash) SELECT id, 'web', 'x', 'y', '{\"list\":[1,2]}', 'h' FROM stores"); // bigserial and json arrays
  await app.close();
  const counts = Object.fromEntries((await db.query<{ t: string }>("SELECT tablename AS t FROM pg_tables WHERE schemaname = 'public' AND tablename <> 'schema_migrations'")).map((r) => [r.t, 0]));
  for (const t of Object.keys(counts)) counts[t] = Number((await db.one<{ n: number }>(`SELECT count(*)::int AS n FROM "${t}"`))!.n);
  await db.close();
  return { dataDir, config: { ...config, databaseUrl: "postgres://external/kofra" }, counts };
}

async function emptyTarget(): Promise<Db> {
  const target = await openDb({ dataDir: "memory://" });
  await migrate(target, MIGRATIONS);
  return target;
}

describe("moving the built-in database to PostgreSQL", { timeout: 90_000 }, () => {
  it("copies every table, fixes sequences, and keeps the old folder as a backup, once", async () => {
    const { dataDir, config, counts } = await builtInStore();
    const target = await emptyTarget();
    const r = await importBuiltIn({ config, target, migrationsDir: MIGRATIONS, log: quiet });

    expect(r).toBeDefined();
    expect(r!.tables).toBe(Object.keys(counts).length);
    expect(counts.users).toBe(2);
    for (const [table, n] of Object.entries(counts)) {
      expect(Number((await target.one<{ n: number }>(`SELECT count(*)::int AS n FROM "${table}"`))!.n), table).toBe(n);
    }
    // Types survive: bytea, arrays, json.
    expect((await target.one<{ h: string }>("SELECT encode(id, 'hex') AS h FROM passkeys"))!.h).toBe("deadbeef");
    expect((await target.one<{ s: string[] }>("SELECT scopes AS s FROM api_tokens"))!.s).toEqual(["publish"]);
    expect((await target.one<{ d: { list: number[] } }>("SELECT details AS d FROM audit_events WHERE action = 'x'"))!.d).toEqual({ list: [1, 2] });
    // The next audit row gets a fresh id instead of colliding with copied ones.
    await target.query("INSERT INTO audit_events (store_id, source, action, target, details, hash) SELECT id, 'web', 'after', 'y', '{}', 'h2' FROM stores");
    expect((await target.one<{ n: number }>("SELECT count(DISTINCT id)::int AS n FROM audit_events"))!.n).toBe(counts.audit_events! + 1);

    const names = readdirSync(dataDir);
    expect(names).not.toContain("db");
    expect(names.some((n) => n.startsWith("db.imported-"))).toBe(true);
    expect(names.some((n) => n.startsWith("import-work-"))).toBe(false);

    // A second start finds nothing to import.
    expect(await importBuiltIn({ config, target, migrationsDir: MIGRATIONS, log: quiet })).toBeUndefined();
    await target.close();
  });

  it("leaves things alone when the PostgreSQL database already has a store, or the step is switched off", async () => {
    const { dataDir, config } = await builtInStore();
    const target = await emptyTarget();
    expect(await importBuiltIn({ config: { ...config, importBuiltIn: false }, target, migrationsDir: MIGRATIONS, log: quiet })).toBeUndefined();
    expect(await importBuiltIn({ config: { ...config, databaseUrl: undefined }, target, migrationsDir: MIGRATIONS, log: quiet })).toBeUndefined();
    expect(existsSync(join(dataDir, "db"))).toBe(true);

    await target.query("INSERT INTO stores (slug, name) VALUES ('other', 'Other')");
    const warnings: string[] = [];
    expect(await importBuiltIn({ config, target, migrationsDir: MIGRATIONS, log: { info: () => {}, warn: (m) => warnings.push(m) } })).toBeUndefined();
    expect(warnings[0]).toContain("already has a store");
    expect(existsSync(join(dataDir, "db"))).toBe(true);
    expect((await target.one<{ n: number }>("SELECT count(*)::int AS n FROM users"))!.n).toBe(0);
    await target.close();
  });

  it("changes nothing when the copy fails", async () => {
    const { dataDir, config } = await builtInStore();
    const target = await emptyTarget();
    await target.exec("DROP TABLE announcement_reads");
    await expect(importBuiltIn({ config, target, migrationsDir: MIGRATIONS, log: quiet })).rejects.toThrow(/missing tables.*announcement_reads/s);
    expect(existsSync(join(dataDir, "db"))).toBe(true);
    expect(readdirSync(dataDir).some((n) => n.startsWith("import-work-"))).toBe(false);
    expect((await target.one<{ n: number }>("SELECT count(*)::int AS n FROM stores"))!.n).toBe(0);
    await target.close();
  });
});
