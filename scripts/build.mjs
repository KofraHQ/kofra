// Builds the self-contained server into dist/kofra:
//   server.mjs       the API and CLI, bundled with esbuild
//   web/             the UI
//   migrations/      SQL migrations, applied on start
//   node_modules/    only the embedded database (it loads its own data files)
// Packaging (deb, msi, docker) adds a Node.js runtime next to it.
import { build } from "esbuild";
import { cp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const out = join(root, "dist", "kofra");
const pkg = JSON.parse(await readFile(join(root, "package.json"), "utf8"));
const version = (process.env.KOFRA_VERSION ?? pkg.version).replace(/^v/, "");

await rm(out, { recursive: true, force: true });
await mkdir(out, { recursive: true });

await build({
  entryPoints: [join(root, "apps/api/src/main.ts")],
  outfile: join(out, "server.mjs"),
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node22",
  minify: false,
  sourcemap: false,
  legalComments: "external",
  external: ["@electric-sql/pglite", "pg-native"],
  define: { "process.env.KOFRA_VERSION": JSON.stringify(version) },
  banner: { js: "import { createRequire as __kofraRequire } from 'node:module'; const require = __kofraRequire(import.meta.url);" },
});

await cp(join(root, "apps/web/public"), join(out, "web"), { recursive: true });
await cp(join(root, "db/migrations"), join(out, "migrations"), { recursive: true });
await cp(join(root, "node_modules/@electric-sql/pglite"), join(out, "node_modules/@electric-sql/pglite"), { recursive: true });
await writeFile(join(out, "package.json"), JSON.stringify({ name: "kofra", version, private: true, type: "module" }, null, 2) + "\n");
await writeFile(join(out, "VERSION"), version + "\n");
console.log(`Built Kofra ${version} in ${out}`);
