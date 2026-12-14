import { readdir, readFile, mkdir } from "node:fs/promises";
import { join } from "node:path";

/** The few database operations Kofra needs, over embedded PGlite or a Postgres server. */
export interface Db {
  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T[]>;
  one<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T | undefined>;
  exec(sql: string): Promise<void>;
  tx<T>(fn: (db: Db) => Promise<T>): Promise<T>;
  close(): Promise<void>;
  readonly kind: "embedded" | "postgres";
}

interface Queryable {
  query(sql: string, params?: unknown[]): Promise<{ rows: unknown[] }>;
}

function wrap(q: Queryable, kind: Db["kind"], tx: Db["tx"], close: () => Promise<void>, exec: (s: string) => Promise<void>): Db {
  const db: Db = {
    kind,
    async query<T>(sql: string, params: unknown[] = []) {
      return (await q.query(sql, params)).rows as T[];
    },
    async one<T>(sql: string, params: unknown[] = []) {
      return ((await q.query(sql, params)).rows as T[])[0];
    },
    exec,
    tx,
    close,
  };
  return db;
}

/**
 * Opens the database. With a `postgres://` URL Kofra uses that server; otherwise it runs
 * Postgres embedded in the process (PGlite) and keeps its files in `dataDir`, or in memory
 * when `dataDir` is "memory://".
 */
export async function openDb(opts: { url?: string; dataDir?: string }): Promise<Db> {
  if (opts.url && /^postgres(ql)?:\/\//.test(opts.url)) {
    const pg = await import("pg");
    const pool = new pg.default.Pool({ connectionString: opts.url, max: 10 });
    const self: Db = wrap(
      pool,
      "postgres",
      async (fn) => {
        const client = await pool.connect();
        try {
          await client.query("BEGIN");
          const inner = wrap(client, "postgres", (f) => f(inner), async () => {}, async (s) => { await client.query(s); });
          const result = await fn(inner);
          await client.query("COMMIT");
          return result;
        } catch (err) {
          await client.query("ROLLBACK");
          throw err;
        } finally {
          client.release();
        }
      },
      () => pool.end(),
      async (s) => { await pool.query(s); },
    );
    return self;
  }

  const { PGlite } = await import("@electric-sql/pglite");
  const dir = opts.dataDir ?? "memory://";
  if (!dir.startsWith("memory://")) await mkdir(dir, { recursive: true });
  const lite = await PGlite.create(dir);
  // PGlite runs one statement at a time, so a simple queue keeps transactions isolated.
  let chain: Promise<unknown> = Promise.resolve();
  const serial = <T>(fn: () => Promise<T>): Promise<T> => {
    const run = chain.then(fn, fn);
    chain = run.catch(() => {});
    return run;
  };
  const queued: Queryable = { query: (sql, params) => serial(() => lite.query(sql, params as unknown[])) };
  return wrap(
    queued,
    "embedded",
    (fn) => serial(() => lite.transaction(async (t) => {
      const q: Queryable = { query: (sql, params) => t.query(sql, params as unknown[]) };
      const inner = wrap(q, "embedded", (f) => f(inner), async () => {}, async (s) => { await t.exec(s); });
      return fn(inner);
    })),
    () => lite.close(),
    (s) => serial(async () => { await lite.exec(s); }),
  );
}

/** Applies every migration in `dir` that has not run yet, in file-name order. */
export async function migrate(db: Db, dir: string): Promise<string[]> {
  await db.exec(`CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())`);
  const done = new Set((await db.query<{ name: string }>("SELECT name FROM schema_migrations")).map((r) => r.name));
  const files = (await readdir(dir)).filter((f) => f.endsWith(".sql")).sort();
  const applied: string[] = [];
  for (const file of files) {
    if (done.has(file)) continue;
    const sql = await readFile(join(dir, file), "utf8");
    await db.tx(async (t) => {
      await t.exec(sql);
      await t.query("INSERT INTO schema_migrations (name) VALUES ($1)", [file]);
    });
    applied.push(file);
  }
  return applied;
}
