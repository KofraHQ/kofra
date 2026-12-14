import { buildApp } from "./app.js";
import { demoCatalogue } from "./demo.js";
import { MemoryRepository } from "./repository.js";

const port = Number(process.env.KOFRA_PORT ?? 8080);
const host = process.env.KOFRA_HOST ?? "0.0.0.0";

// Postgres storage lands next; until then the API runs on the in-memory repository.
const repo = new MemoryRepository();
if (process.env.KOFRA_DEMO === "1") repo.seedCatalogue(demoCatalogue());
const { app, setupToken } = buildApp({ repo, logger: true, setupToken: process.env.KOFRA_SETUP_TOKEN });

await app.listen({ port, host });

if (!(await repo.getStore())) {
  const line = "-".repeat(64);
  console.log(`\n${line}\n  Kofra is not set up yet.\n  Setup token: ${setupToken}\n  Open http://localhost:${port}/setup?token=${setupToken}\n${line}\n`);
}
