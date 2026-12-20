---
title: Installs and updates
description: How people install apps from the store, how Kofra Desktop updates itself, and which clients do what.
---

# Installs and updates

Every way of installing an app ends at the same download route, `GET /download/:id`. The store checks access there,
counts the download for the person and streams the file from storage.

<div class="k-diagram"><svg viewBox="0 0 760 390" role="img" aria-label="How an app is installed, and how Kofra Desktop updates itself" xmlns="http://www.w3.org/2000/svg"><defs><marker id="ins-a" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0 0 L10 5 L0 10 z" class="k-arrow"/></marker></defs><text x="20" y="22" class="k-h" text-anchor="start">Installing an app</text><g class="k-client"><rect x="20" y="34" width="165" height="72" rx="10"/><text x="102.5" y="60.0" class="k-t" text-anchor="middle">Client</text><text x="102.5" y="77.0" class="k-s" text-anchor="middle">Kofra Desktop, browser,</text><text x="102.5" y="92.0" class="k-s" text-anchor="middle">VS Code, pip, apt</text></g><g class="k-core"><rect x="205" y="34" width="165" height="72" rx="10"/><text x="287.5" y="60.0" class="k-t" text-anchor="middle">Access check</text><text x="287.5" y="77.0" class="k-s" text-anchor="middle">teams, rollout,</text><text x="287.5" y="92.0" class="k-s" text-anchor="middle">release state</text></g><path d="M185 70 L203 70" class="k-line" marker-end="url(#ins-a)"/><g class="k-core"><rect x="390" y="34" width="165" height="72" rx="10"/><text x="472.5" y="60.0" class="k-t" text-anchor="middle">Download</text><text x="472.5" y="77.0" class="k-s" text-anchor="middle">GET /download/:id,</text><text x="472.5" y="92.0" class="k-s" text-anchor="middle">counted per person</text></g><path d="M370 70 L388 70" class="k-line" marker-end="url(#ins-a)"/><g class="k-ok"><rect x="575" y="34" width="165" height="72" rx="10"/><text x="657.5" y="60.0" class="k-t" text-anchor="middle">Install</text><text x="657.5" y="77.0" class="k-s" text-anchor="middle">SHA-256 checked</text><text x="657.5" y="92.0" class="k-s" text-anchor="middle">before it runs</text></g><path d="M555 70 L573 70" class="k-line" marker-end="url(#ins-a)"/><text x="20" y="168" class="k-h" text-anchor="start">Kofra Desktop updating itself</text><g class="k-client"><rect x="20" y="180" width="165" height="72" rx="10"/><text x="102.5" y="206.0" class="k-t" text-anchor="middle">Kofra Desktop</text><text x="102.5" y="223.0" class="k-s" text-anchor="middle">asks its own store,</text><text x="102.5" y="238.0" class="k-s" text-anchor="middle">never GitHub</text></g><g class="k-core"><rect x="205" y="180" width="165" height="72" rx="10"/><text x="287.5" y="206.0" class="k-t" text-anchor="middle">Store</text><text x="287.5" y="223.0" class="k-s" text-anchor="middle">/api/v1/desktop/update,</text><text x="287.5" y="238.0" class="k-s" text-anchor="middle">fetches each version once</text></g><g class="k-ext"><rect x="390" y="180" width="165" height="72" rx="10"/><text x="472.5" y="206.0" class="k-t" text-anchor="middle">GitHub releases</text><text x="472.5" y="223.0" class="k-s" text-anchor="middle">or an internal copy</text><text x="472.5" y="238.0" class="k-s" text-anchor="middle">of the update files</text></g><g class="k-ok"><rect x="575" y="180" width="165" height="72" rx="10"/><text x="657.5" y="206.0" class="k-t" text-anchor="middle">Update installs</text><text x="657.5" y="223.0" class="k-s" text-anchor="middle">only with a signature</text><text x="657.5" y="238.0" class="k-s" text-anchor="middle">that matches the app</text></g><path d="M185 216 L203 216" class="k-line" marker-end="url(#ins-a)" marker-start="url(#ins-a)"/><path d="M370 216 L388 216" class="k-line" marker-end="url(#ins-a)" marker-start="url(#ins-a)"/><path d="M472 252 L472 300 L657 300 L657 254" class="k-line" marker-end="url(#ins-a)"/><text x="565" y="293" class="k-l" text-anchor="middle">file passed on by the store</text><text x="20" y="350" class="k-s">The app only installs an update file whose signature matches the public key built into it.</text></svg></div>

## Installing an app

1. **Access.** The server checks that the person may see the app (open to everyone, limited to chosen teams, or by
   request), that the version is live, and that a staged rollout has reached them.
2. **Download.** It records the download with the person and their operating system, for install stats, and streams
   the file from disk or the S3 bucket.
3. **Install.** Kofra Desktop checks the file's SHA-256 against the store's before it opens anything. A file that
   doesn't match is deleted. It then runs the installer and remembers what it installed.

| Client | How it installs |
| --- | --- |
| Web store | The browser downloads the file, or **Add to Chrome** installs a browser extension where policy allows it |
| Kofra Desktop | Downloads, checks the SHA-256 and runs the installer; offers updates for what it installed |
| Kofra for VS Code | Downloads the `.vsix` and installs it in VS Code |
| pip, apt, dnf | The store's pip index and APT and RPM repositories, with an API token as the password |
| Editors | VS Code and compatible editors can use the store as their extension gallery |

## Kofra Desktop updating itself

Kofra Desktop only ever talks to the store it's connected to, so computers without internet access still get
updates.

1. The app asks `GET /api/v1/desktop/update` with its version, system and installer type.
2. The store reads the latest Kofra release from GitHub, or from an internal copy set in `KOFRA_DESKTOP_UPDATE_URL`,
   and answers when a newer version is out.
3. The update file comes through the store, which fetches each version once.
4. The app installs it only if its signature matches the public key built into the app.

Admins can turn this off with `KOFRA_DESKTOP_UPDATES=false`. See [Kofra Desktop](/use/desktop).

## Telemetry

Apps that include Kofra's telemetry SDK send usage and crash reports to `POST /ingest/v1/events` on the same store,
with an ingest key that can only send data for that one app. Nothing goes anywhere else. See
[Telemetry and crash reports](/telemetry/).
