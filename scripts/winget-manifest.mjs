#!/usr/bin/env node
// Writes the WinGet manifests for one Kofra Desktop release, in the folder layout of
// microsoft/winget-pkgs, from the release's SHA256SUMS. Used for the first submission; after that
// the release workflow sends each new version to WinGet itself (see docs/contributing/releasing.md).
// Usage: node scripts/winget-manifest.mjs <version> <SHA256SUMS file> [output folder]
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export const ID = "Kofra.KofraDesktop";
const REPO = "https://github.com/kofrahq/kofra";
const SCHEMA = "1.12.0";
// Kofra Desktop's MSI keeps this upgrade code across versions (apps/desktop-rs/src-tauri/tauri.conf.json).
const UPGRADE_CODE = "{6F1F4A76-8A0C-4F8E-9F55-1C2C6E7D9A31}";

export function manifests(version, sums) {
  const sha256hex = (name) => {
    const hit = sums.split("\n").map((l) => l.trim().split(/\s+\*?/)).find(([, f]) => f === name);
    if (!hit) throw new Error(`${name} isn't in SHA256SUMS`);
    return hit[0].toUpperCase();
  };
  const url = (name) => `${REPO}/releases/download/v${version}/${name}`;
  const file = (suffix) => `kofra-desktop-${version}-${suffix}`;
  const head = `# yaml-language-server: $schema=https://aka.ms/winget-manifest.TYPE.${SCHEMA}.schema.json\n\nPackageIdentifier: ${ID}\nPackageVersion: ${version}\n`;
  const entry = (type) => `    AppsAndFeaturesEntries:\n      - DisplayName: Kofra Desktop\n        Publisher: Kofra\n${type === "msi" ? `        UpgradeCode: "${UPGRADE_CODE}"\n` : ""}`;
  const nsis = (arch, name) => `  - Architecture: ${arch}
    InstallerType: nullsoft
    Scope: user
    InstallerUrl: ${url(name)}
    InstallerSha256: ${sha256hex(name)}
    UpgradeBehavior: install
${entry("nullsoft")}`;
  const installer = `${head.replace("TYPE", "installer")}InstallerLocale: en-US
MinimumOSVersion: 10.0.17763.0
ReleaseDate: ${new Date().toISOString().slice(0, 10)}
Installers:
${nsis("x64", file("win-x64.exe"))}${nsis("arm64", file("win-arm64.exe"))}  - Architecture: x64
    InstallerType: wix
    Scope: machine
    InstallerUrl: ${url(file("win-x64.msi"))}
    InstallerSha256: ${sha256hex(file("win-x64.msi"))}
    UpgradeBehavior: install
${entry("msi")}ManifestType: installer
ManifestVersion: ${SCHEMA}
`;
  const locale = `${head.replace("TYPE", "defaultLocale")}PackageLocale: en-US
Publisher: Kofra
PublisherUrl: ${REPO}
PublisherSupportUrl: ${REPO}/issues
PrivacyUrl: https://kofrahq.github.io/kofra/privacy
PackageName: Kofra Desktop
PackageUrl: ${REPO}
License: MIT
LicenseUrl: ${REPO}/blob/main/LICENSE
Copyright: Copyright (c) Vineet Karni
ShortDescription: Install and update apps from your organisation's Kofra app store.
Description: |-
  Kofra Desktop is the desktop app for Kofra, a self-hosted app store for the tools an organisation builds.
  Connect it to your store to browse, install and update its apps in one click. Every download's size and
  SHA-256 are checked before anything runs, and the app keeps itself up to date through your store.
Moniker: kofra
Tags:
  - app-store
  - self-hosted
  - package-manager
  - updater
  - open-source
ReleaseNotesUrl: ${REPO}/releases/tag/v${version}
Documentations:
  - DocumentLabel: Documentation
    DocumentUrl: https://kofrahq.github.io/kofra/use/desktop
ManifestType: defaultLocale
ManifestVersion: ${SCHEMA}
`;
  const versionFile = `${head.replace("TYPE", "version")}DefaultLocale: en-US
ManifestType: version
ManifestVersion: ${SCHEMA}
`;
  return { [`${ID}.yaml`]: versionFile, [`${ID}.installer.yaml`]: installer, [`${ID}.locale.en-US.yaml`]: locale };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const [version, sumsFile, out = "winget-out"] = process.argv.slice(2);
  if (!version || !/^\d+\.\d+\.\d+$/.test(version) || !sumsFile) {
    console.error("usage: winget-manifest.mjs <x.y.z> <SHA256SUMS> [output folder]");
    process.exit(1);
  }
  const dir = join(out, "manifests", "k", "Kofra", "KofraDesktop", version);
  mkdirSync(dir, { recursive: true });
  for (const [name, text] of Object.entries(manifests(version, readFileSync(sumsFile, "utf8")))) writeFileSync(join(dir, name), text);
  console.log(`Wrote ${dir}`);
}
