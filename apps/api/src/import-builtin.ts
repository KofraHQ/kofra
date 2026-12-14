import { cp, readdir, rename, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import type { Config } from "./config.js";
import { type Db, migrate, openDb } from "./db.js";

/*
 * Moving from the built-in database to an external PostgreSQL server, automatically.
 *
 * When Kofra starts with DATABASE_URL set, an empty external database, and a built-in database
 * folder (<data dir>/db) that has a store in it, everything is copied across in one transaction
 * and checked table by table. Only then is the built-in folder renamed to db.imported-<time>:
 * kept as a backup, never deleted, and never imported twice. Any failure stops the start with
 * the reason; the built-in folder is untouched until the copy has been committed and verified.
 */

export interface ImportResult {
  tables: number;
  rows: number;
  backup: string;
}

type Log = { info(msg: string): void; warn(msg: string): void };

const q = (id: string) => `"${id.replace(/"/g, '""')}"`;
const BATCH = 500;

interface Table {
  name: string;
  columns: string[];
  /** Single-column primary key, for paging without OFFSET. */
  key?: { column: string; type: string };
  orderBy: string;
  sequences: Array<{ column: string }>;
}

async function tablesOf(db: Db): Promise<Table[]> {
  const names = (await db.query<{ name: string }>(
    `SELECT c.relname AS name FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public' AND c.relkind = 'r' AND c.relname <> 'schema_migrations' ORDER BY c.relname`)).map((r) => r.name);

  // Parents before children, so foreign keys hold at every step.
  const deps = await db.query<{ child: string; parent: string }>(
    `SELECT cl.relname AS child, pl.relname AS parent FROM pg_constraint k
       JOIN pg_class cl ON cl.oid = k.conrelid JOIN pg_class pl ON pl.oid = k.confrelid
       JOIN pg_namespace n ON n.oid = cl.relnamespace WHERE k.contype = 'f' AND n.nspname = 'public' AND cl.relname <> pl.relname`);
  const ordered: string[] = [];
  const left = new Set(names);
  while (left.size) {
    const ready = [...left].filter((t) => deps.every((d) => d.child !== t || !left.has(d.parent)));
    if (!ready.length) throw new Error(`Tables depend on each other in a loop (${[...left].join(", ")}); can't copy them in order`);
    for (const t of ready.sort()) { ordered.push(t); left.delete(t); }
  }

  const out: Table[] = [];
  for (const name of ordered) {
    const columns = (await db.query<{ name: string }>(
      `SELECT a.attname AS name FROM pg_attribute a WHERE a.attrelid = $1::regclass AND a.attnum > 0 AND NOT a.attisdropped AND a.attgenerated = '' ORDER BY a.attnum`, [`public.${q(name)}`])).map((r) => r.name);
    const pk = await db.query<{ name: string; type: string }>(
      `SELECT a.attname AS name, format_type(a.atttypid, a.atttypmod) AS type FROM pg_index i
         JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = ANY(i.indkey)
        WHERE i.indrelid = $1::regclass AND i.indisprimary ORDER BY array_position(i.indkey::int[], a.attnum::int)`, [`public.${q(name)}`]);
    const sequences = (await db.query<{ column: string }>(
      `SELECT c AS "column" FROM unnest($1::text[]) c WHERE pg_get_serial_sequence($2, c) IS NOT NULL`, [columns, `public.${q(name)}`]));
    out.push({
      name, columns, sequences,
      key: pk.length === 1 ? { column: pk[0]!.name, type: pk[0]!.type } : undefined,
      orderBy: pk.length ? pk.map((p) => q(p.name)).join(", ") : "ctid",
    });
  }
  return out;
}

/** Rows as one JSON array per batch; the other side rebuilds typed rows from it, so no type needs special care. */
async function* batches(db: Db, t: Table): AsyncGenerator<unknown[]> {
  const cols = t.columns.map(q).join(", ");
  let last: string | null = null;
  for (let offset = 0; ; offset += BATCH) {
    const sql = t.key
      ? `SELECT coalesce(jsonb_agg(to_jsonb(x)), '[]'::jsonb) AS rows FROM (SELECT ${cols} FROM ${q(t.name)} WHERE ($1::text IS NULL OR ${q(t.key.column)} > $1::${t.key.type}) ORDER BY ${q(t.key.column)} LIMIT ${BATCH}) x`
      : `SELECT coalesce(jsonb_agg(to_jsonb(x)), '[]'::jsonb) AS rows FROM (SELECT ${cols} FROM ${q(t.name)} ORDER BY ${t.orderBy} LIMIT ${BATCH} OFFSET ${offset}) x`;
    const row: { rows: unknown[] | string } | undefined = await db.one<{ rows: unknown[] | string }>(sql, t.key ? [last] : []);
    const rows: unknown[] = typeof row!.rows === "string" ? (JSON.parse(row!.rows) as unknown[]) : row!.rows;
    if (!rows.length) return;
    yield rows;
    if (t.key) last = String((rows.at(-1) as Record<string, unknown>)[t.key.column]);
    if (rows.length < BATCH) return;
  }
}

const count = async (db: Db, table: string) => Number((await db.one<{ n: string | number }>(`SELECT count(*) AS n FROM ${q(table)}`))!.n);
const exists = (p: string) => stat(p).then(() => true, () => false);

export async function importBuiltIn(opts: { config: Config; target: Db; migrationsDir: string; log?: Log; now?: () => Date }): Promise<ImportResult | undefined> {
  const { config, target, migrationsDir } = opts;
  const log = opts.log ?? { info: (m) => console.log(m), warn: (m) => console.warn(m) };
  const builtIn = join(config.dataDir, "db");
  if (!config.databaseUrl || !config.importBuiltIn || !(await exists(join(builtIn, "PG_VERSION")))) return undefined;

  if ((await count(target, "stores")) > 0) {
    log.warn(`Found a built-in database in ${builtIn}, but the PostgreSQL database already has a store, so it was not imported. Remove the folder if you no longer need it.`);
    return undefined;
  }

  const stamp = (opts.now?.() ?? new Date()).toISOString().replace(/[-:]/g, "").replace(/\..*/, "").replace("T", "-");
  const work = join(config.dataDir, `import-work-${stamp}`);
  // Work on a copy so the original isn't touched (not even by migrations) until the import is verified.
  await cp(builtIn, work, { recursive: true });
  let source: Db | undefined;
  try {
    source = await openDb({ dataDir: work });
    await migrate(source, migrationsDir);
    if ((await count(source, "stores")) === 0) {
      await source.close();
      source = undefined;
      await rm(work, { recursive: true, force: true });
      const done = `${builtIn}.empty-${stamp}`;
      await rename(builtIn, done);
      log.info(`The built-in database had no store in it; moved it to ${done}.`);
      return undefined;
    }

    log.info("Copying the built-in database to PostgreSQL…");
    const sourceTables = await tablesOf(source);
    const targetNames = new Set((await tablesOf(target)).map((t) => t.name));
    const missing = sourceTables.filter((t) => !targetNames.has(t.name)).map((t) => t.name);
    if (missing.length) throw new Error(`The PostgreSQL database is missing tables (${missing.join(", ")}). It must be created by this version of Kofra.`);

    let rows = 0;
    await target.tx(async (tx) => {
      for (const t of sourceTables) {
        const cols = t.columns.map(q).join(", ");
        for await (const chunk of batches(source!, t)) {
          await tx.query(`INSERT INTO ${q(t.name)} (${cols}) SELECT ${cols} FROM jsonb_populate_recordset(null::${q(t.name)}, $1::jsonb)`, [JSON.stringify(chunk)]);
        }
        for (const s of t.sequences) {
          await tx.query(`SELECT setval(pg_get_serial_sequence($1, $2), coalesce(max(${q(s.column)}), 0) + 1, false) FROM ${q(t.name)}`, [`public.${q(t.name)}`, s.column]);
        }
        const [a, b] = [await count(source!, t.name), await count(tx, t.name)];
        if (a !== b) throw new Error(`Table ${t.name} has ${a} rows in the built-in database but ${b} after copying. Nothing was changed.`);
        rows += a;
      }
      await tx.query("INSERT INTO schema_migrations (name, applied_at) SELECT name, applied_at FROM jsonb_populate_recordset(null::schema_migrations, $1::jsonb) ON CONFLICT DO NOTHING",
        [JSON.stringify(await source!.query("SELECT name, applied_at FROM schema_migrations"))]);
    });

    await source.close();
    source = undefined;
    await rm(work, { recursive: true, force: true });
    const backup = `${builtIn}.imported-${stamp}`;
    await rename(builtIn, backup);
    log.info(`Copied ${rows} rows from ${sourceTables.length} tables. The built-in database is kept as ${backup}; delete it once you're happy.`);
    return { tables: sourceTables.length, rows, backup };
  } catch (err) {
    await source?.close().catch(() => {});
    await rm(work, { recursive: true, force: true });
    throw new Error(`Couldn't move the built-in database to PostgreSQL: ${(err as Error).message}\nThe built-in database in ${builtIn} was not changed. Fix the problem and start again, or set KOFRA_IMPORT_BUILTIN=false to skip this step.`);
  }
}

/** Leftover work folders from a crash are safe to remove: the original is never modified. */
export async function cleanImportWork(dataDir: string) {
  for (const n of await readdir(dataDir).catch(() => [] as string[])) if (n.startsWith("import-work-")) await rm(join(dataDir, n), { recursive: true, force: true });
}
