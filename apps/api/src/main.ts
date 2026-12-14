import { buildApp } from "./app.js";
import { loadConfig } from "./config.js";
import { migrate, openDb } from "./db.js";
import { seedDemo } from "./demo.js";
import { hashPassword, newToken } from "./passwords.js";

export const VERSION = process.env.KOFRA_VERSION ?? "0.1.0";

const HELP = `Kofra ${VERSION} — self-hosted app store

Usage: kofra [command]

  serve                       Start the server (default)
  migrate                     Apply database migrations and exit
  reset-password <email>      Set a new random password for a local account
  version                     Print the version

Configuration is read from environment variables and from the file named by KOFRA_CONFIG.
See docs/install.md for every setting.`;

async function main() {
  const [command = "serve", ...args] = process.argv.slice(2);
  if (command === "version" || command === "--version") return console.log(VERSION);
  if (command === "help" || command === "--help") return console.log(HELP);

  const config = loadConfig();
  const db = await openDb({ url: config.databaseUrl, dataDir: config.databaseUrl ? undefined : `${config.dataDir}/db` });
  const applied = await migrate(db, config.migrationsDir);

  if (command === "migrate") {
    console.log(applied.length ? `Applied: ${applied.join(", ")}` : "Database is up to date.");
    return db.close();
  }

  if (command === "reset-password") {
    const email = args[0];
    if (!email) throw new Error("Usage: kofra reset-password <email>");
    const password = newToken(12);
    const rows = await db.query("UPDATE users SET password_hash = $2 WHERE lower(email) = lower($1) AND auth_source = 'local' RETURNING id", [email, await hashPassword(password)]);
    console.log(rows.length ? `New password for ${email}: ${password}` : `No local account with email ${email}`);
    if (rows.length) await db.query("DELETE FROM sessions WHERE user_id = $1", [(rows[0] as { id: string }).id]);
    return db.close();
  }

  if (command !== "serve") {
    console.error(HELP);
    process.exit(2);
  }

  const { app, ctx, setupToken } = buildApp({ db, config, logger: { level: config.logLevel } });
  if (applied.length) app.log.info({ applied }, "database migrated");

  if (config.demo) {
    // Seed as soon as a store exists: now, or right after setup completes.
    const trySeed = async () => (await seedDemo(ctx)) && app.log.info("demo catalogue added");
    app.addHook("onResponse", async (req, reply) => {
      if (req.url === "/api/v1/setup" && reply.statusCode === 201) await trySeed();
    });
    await trySeed();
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
    console.log(`\n${line}\n  Kofra is not set up yet. Open this link to finish setup:\n\n    ${base}/setup?token=${setupToken}\n\n  (database: ${db.kind}, data: ${config.dataDir})\n${line}\n`);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
