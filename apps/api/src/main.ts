import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { buildApp } from "./app.js";
import { loadConfig, setupTokenFile } from "./config.js";
import { migrate, openDb } from "./db.js";
import { cleanImportWork, importBuiltIn } from "./import-builtin.js";
import { seedDemo } from "./demo.js";
import { hashPassword } from "./passwords.js";
import { S3Storage } from "./s3.js";
import { LocalStorage } from "./storage.js";
import { applyUpdate } from "./updater.js";
import { VERSION } from "./version.js";
import { askNewPassword } from "./prompt.js";


const HELP = `Kofra ${VERSION} — self-hosted app store

Usage: kofra [command]

  serve                       Start the server (default)
  migrate                     Apply database migrations and exit
  reset-password <email>      Set a new password for a local account (typed in, or read from standard input)
  copy-files-to-s3            Upload the files stored on this server to the S3 bucket
  apply-update                Install the update an admin requested (run by the system updater)
  apply-update --package F    Install a local Kofra .deb the same way (as root)
  version                     Print the version

Configuration is read from environment variables and from the file named by KOFRA_CONFIG.
See docs/install.md for every setting.`;

async function main() {
  const [command = "serve", ...args] = process.argv.slice(2);
  if (command === "version" || command === "--version") return console.log(VERSION);
  if (command === "help" || command === "--help") return console.log(HELP);

  if (command === "apply-update") {
    // Runs as root or SYSTEM, outside the server, so it never opens the database.
    if (process.platform === "win32" && !process.env.KOFRA_CONFIG && process.env.ProgramData) process.env.KOFRA_CONFIG = join(process.env.ProgramData, "Kofra", "kofra.env");
    if (process.platform === "win32") process.env.KOFRA_INSTALL_METHOD ??= "msi";
    // --package FILE installs a local .deb (root only), for offline servers and the packaging tests.
    const at = args.indexOf("--package");
    const localPackage = at >= 0 ? args[at + 1] : undefined;
    if (at >= 0 && !localPackage) { console.error("--package needs a .deb file"); return process.exit(2); }
    return process.exit((await applyUpdate({ config: loadConfig(), currentVersion: VERSION, localPackage })) ? 0 : 1);
  }

  const config = loadConfig();
  const db = await openDb({ url: config.databaseUrl, dataDir: config.databaseUrl ? undefined : `${config.dataDir}/db` });
  const applied = await migrate(db, config.migrationsDir);
  if (config.databaseUrl) {
    await cleanImportWork(config.dataDir);
    await importBuiltIn({ config, target: db, migrationsDir: config.migrationsDir });
  }

  if (command === "migrate") {
    console.log(applied.length ? `Applied: ${applied.join(", ")}` : "Database is up to date.");
    return db.close();
  }

  if (command === "copy-files-to-s3") {
    if (!config.s3) throw new Error("Set KOFRA_S3_BUCKET, KOFRA_S3_ACCESS_KEY and KOFRA_S3_SECRET_KEY first");
    const target = new S3Storage(config.s3, { tmpDir: join(config.dataDir, "tmp") });
    await target.check();
    let copied = 0;
    for await (const { key, path } of new LocalStorage(config.filesDir).keys()) {
      await target.uploadFile(key, path);
      if (++copied % 25 === 0) console.log(`${copied} files copied...`);
    }
    console.log(`Done: ${copied} files are in the bucket. They are still in ${config.filesDir}; delete that folder when you are happy.`);
    return db.close();
  }

  if (command === "reset-password") {
    const email = args[0];
    if (!email) throw new Error("Usage: kofra reset-password <email>");
    // The new password is typed in (or piped in), never printed, so it stays out of terminal logs.
    const password = await askNewPassword();
    const rows = await db.query("UPDATE users SET password_hash = $2 WHERE lower(email) = lower($1) AND auth_source = 'local' RETURNING id", [email, await hashPassword(password)]);
    console.log(rows.length ? `Password changed for ${email}. They are signed out everywhere.` : `No local account with email ${email}`);
    if (rows.length) await db.query("DELETE FROM sessions WHERE user_id = $1", [(rows[0] as { id: string }).id]);
    return db.close();
  }

  if (command !== "serve") {
    console.error(HELP);
    process.exit(2);
  }

  const { app, ctx, setupToken } = buildApp({ db, config, logger: { level: config.logLevel } });
  if (applied.length) app.log.info({ applied }, "database migrated");

  const linkFile = join(config.dataDir, "setup-link.txt");
  const seed = config.demo ? async () => { if (await seedDemo(ctx)) app.log.info("demo catalogue added"); } : async () => {};
  ctx.afterSetup = async () => {
    await rm(linkFile, { force: true });
    await rm(setupTokenFile(config.dataDir), { force: true }); // it opens nothing once a store exists
    await seed();
  };
  if (await ctx.store()) await rm(setupTokenFile(config.dataDir), { force: true }).catch(() => {});

  if (config.demo) {
    // Seed as soon as a store exists: now, or right after setup completes.
    await seed();
  }

  const shutdown = async () => {
    await app.close();
    await db.close();
    process.exit(0);
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);

  await app.listen({ port: config.port, host: config.host });

  if (!(await ctx.store())) {
    const base = config.publicUrl ?? `http://localhost:${config.port}`;
    const line = "-".repeat(72);
    const link = `${base}/setup?token=${setupToken}`;
    console.log(`\n${line}\n  Kofra is not set up yet. Open this link to finish setup:\n\n    ${link}\n\n  (database: ${db.kind}, data: ${config.dataDir})\n${line}\n`);
    await mkdir(config.dataDir, { recursive: true });
    await writeFile(linkFile, `Open this link to finish setting up Kofra:\n\n${link}\n\nThis file is deleted when setup is complete.\n`, { mode: 0o600 });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
