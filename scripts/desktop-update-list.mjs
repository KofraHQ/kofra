#!/usr/bin/env node
// Writes latest.json, the list Kofra Desktop's updater reads (through the store), from the signed
// files a release build left in a folder. Each installer kind gets its own entry, so an app
// installed from the MSI is updated with the MSI and one installed with the setup .exe with that.
// Usage: node scripts/desktop-update-list.mjs <folder> <version> <download base URL> [notes file]
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** File name ending → the updater's platform keys (target-arch, then target-arch-installer). */
export const KINDS = [
  [/-win-x64\.exe$/, ["windows-x86_64", "windows-x86_64-nsis"]],
  [/-win-x64\.msi$/, ["windows-x86_64-msi"]],
  [/-win-arm64\.exe$/, ["windows-aarch64", "windows-aarch64-nsis"]],
  [/-linux-x86_64\.AppImage$/, ["linux-x86_64", "linux-x86_64-appimage"]],
  [/-linux-amd64\.deb$/, ["linux-x86_64-deb"]],
  [/-mac-universal\.app\.tar\.gz$/, ["darwin-aarch64", "darwin-x86_64", "darwin-aarch64-app", "darwin-x86_64-app"]],
];

export function updateList(files, { version, base, notes = "", date = new Date().toISOString() }) {
  const platforms = {};
  for (const [name, signature] of files) {
    const kind = KINDS.find(([re]) => re.test(name));
    if (!kind || !name.startsWith("kofra-desktop-")) continue;
    for (const key of kind[1]) platforms[key] = { signature: signature.trim(), url: `${base.replace(/\/$/, "")}/${encodeURIComponent(name)}` };
  }
  return { version, notes, pub_date: date, platforms };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const [dir, rawVersion, base, notesFile] = process.argv.slice(2);
  if (!dir || !rawVersion || !base) {
    console.error("usage: desktop-update-list.mjs <folder> <version> <download base URL> [notes file]");
    process.exit(1);
  }
  // The app is built, and its update signed, with the plain x.y.z (installers take nothing else).
  const version = rawVersion.replace(/^v/, "").split("-")[0];
  const signed = readdirSync(dir).filter((f) => f.endsWith(".sig")).map((f) => [f.slice(0, -4), readFileSync(join(dir, f), "utf8")]);
  const notes = notesFile && existsSync(notesFile) ? readFileSync(notesFile, "utf8").trim().slice(0, 4000) : "";
  const list = updateList(signed.filter(([name]) => existsSync(join(dir, name))), { version, base, notes });
  const found = Object.keys(list.platforms);
  if (!found.length) {
    console.log("No signed Kofra Desktop files: no update list written.");
    process.exit(0);
  }
  writeFileSync(join(dir, "latest.json"), `${JSON.stringify(list, null, 2)}\n`);
  console.log(`latest.json for ${version}: ${found.join(", ")}`);
}
