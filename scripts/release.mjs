#!/usr/bin/env node
// Prepares a release: sets one version everywhere and checks the changelog has notes for it.
// Usage: node scripts/release.mjs 0.2.0      (or 0.2.0-rc.1 for a release candidate)
// It changes files only. Review, then commit, tag and push as it prints. See RELEASING.md.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const root = new URL("..", import.meta.url).pathname;
const version = process.argv[2]?.replace(/^v/, "");
const fail = (m) => { console.error(`release: ${m}`); process.exit(1); };

if (!version || !/^\d+\.\d+\.\d+(-(rc|beta|alpha)\.\d+)?$/.test(version)) fail("give a version like 0.2.0 or 0.2.0-rc.1");
// Commands run without a shell, with each argument passed as it is.
const sh = (cmd, ...args) => execFileSync(cmd, args, { cwd: root, encoding: "utf8" }).trim();
if (sh("git", "status", "--porcelain")) fail("the working tree has uncommitted changes; commit or stash them first");
// Releases are prepared on a release branch from dev (release-pr.yml makes one) or a hotfix branch from main.
const branch = sh("git", "rev-parse", "--abbrev-ref", "HEAD");
if (!/^(main|release\/.+|hotfix\/.+)$/.test(branch)) fail("prepare a release on a release/ or hotfix/ branch (or main), not on " + branch);
if (sh("git", "tag", "-l", `v${version}`)) fail(`v${version} already exists`);

const plain = version.split("-")[0];
const notes = readFileSync(join(root, "CHANGELOG.md"), "utf8");
const heading = `## ${plain}`;
if (!notes.split(/\r?\n/).some((line) => line === heading || line.startsWith(`${heading} `) || line.startsWith(`${heading}\t`))) fail(`CHANGELOG.md has no "## ${plain}" section; write the release notes first`);

// Every workspace package carries the release version, and the internal @kofra/* pins follow it.
const workspaceManifests = (dir) => readdirSync(join(root, dir)).sort().map((name) => `${dir}/${name}/package.json`).filter((rel) => existsSync(join(root, rel)));
const manifests = ["package.json", ...workspaceManifests("apps"), ...workspaceManifests("packages")];
for (const rel of manifests) {
  const file = join(root, rel);
  const pkg = JSON.parse(readFileSync(file, "utf8"));
  // The VS Code marketplaces only accept x.y.z, so the extension carries the plain version.
  pkg.version = rel === "apps/vscode/package.json" ? plain : version;
  for (const deps of [pkg.dependencies, pkg.devDependencies]) {
    for (const name of Object.keys(deps ?? {})) if (name.startsWith("@kofra/")) deps[name] = version;
  }
  writeFileSync(file, JSON.stringify(pkg, null, 2) + "\n");
  console.log(`  ${rel}: ${pkg.version}`);
}

// Kofra Desktop (Rust): Cargo.toml and Cargo.lock carry the release version, tauri.conf.json the plain one
// (Windows installers only take x.y.z). release.yml sets the same when it builds.
const desktop = join(root, "apps/desktop-rs/src-tauri");
const setFirst = (rel, re, line) => {
  const file = join(desktop, rel);
  const text = readFileSync(file, "utf8");
  if (!re.test(text)) fail(`no version found in apps/desktop-rs/src-tauri/${rel}`);
  writeFileSync(file, text.replace(re, line));
  console.log(`  apps/desktop-rs/src-tauri/${rel}: updated`);
};
setFirst("Cargo.toml", /^version = ".*"$/m, `version = "${version}"`);
setFirst("Cargo.lock", /(name = "kofra-desktop"\nversion = )".*"/, `$1"${version}"`);
setFirst("tauri.conf.json", /"version": ".*?"/, `"version": "${plain}"`);

// The extension's own changelog: its "Unreleased" notes become this version's.
const extLog = join(root, "apps/vscode/CHANGELOG.md");
const ext = readFileSync(extLog, "utf8");
if (ext.includes("## Unreleased")) { writeFileSync(extLog, ext.replace("## Unreleased", `## ${plain}`)); console.log(`  apps/vscode/CHANGELOG.md: Unreleased -> ${plain}`); }

// npm is a .cmd script on Windows, which only runs through a shell; the arguments are fixed.
execFileSync("npm", ["install", "--package-lock-only", "--ignore-scripts", "--no-audit", "--no-fund"], { cwd: root, stdio: "inherit", shell: process.platform === "win32" });
console.log(`  package-lock.json updated

Next:
  git commit -am "release: ${version}"
  push the branch and open a pull request to main. When it's merged, release-tag.yml tags
  v${version} and starts the release workflow. See RELEASING.md.`);
