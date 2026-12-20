---
title: Architecture
description: How Kofra is put together, the clients that use it and the systems it relies on.
---

# Architecture

Kofra is one server program with one public REST API. The web store, the console, Kofra Desktop, the VS Code
extension, the MCP server and CI pipelines are all clients of that API, so the same rules apply whichever way a
release is published or an app is installed.

<div class="k-diagram"><svg viewBox="0 0 760 640" role="img" aria-label="Kofra&#x27;s parts: the clients at the top, the Kofra server in the middle, the systems it uses at the bottom" xmlns="http://www.w3.org/2000/svg"><defs><marker id="sys-a" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0 0 L10 5 L0 10 z" class="k-arrow"/></marker></defs><text x="20" y="22" class="k-h" text-anchor="start">People and tools</text><g class="k-client"><rect x="20" y="34" width="226" height="60" rx="10"/><text x="133.0" y="61.0" class="k-t" text-anchor="middle">Web store and console</text><text x="133.0" y="78.0" class="k-s" text-anchor="middle">any browser</text></g><g class="k-client"><rect x="267" y="34" width="226" height="60" rx="10"/><text x="380.0" y="61.0" class="k-t" text-anchor="middle">Kofra Desktop</text><text x="380.0" y="78.0" class="k-s" text-anchor="middle">Windows, macOS, Linux</text></g><g class="k-client"><rect x="514" y="34" width="226" height="60" rx="10"/><text x="627.0" y="61.0" class="k-t" text-anchor="middle">Kofra for VS Code</text><text x="627.0" y="78.0" class="k-s" text-anchor="middle">editor extension</text></g><g class="k-client"><rect x="20" y="106" width="226" height="60" rx="10"/><text x="133.0" y="133.0" class="k-t" text-anchor="middle">MCP server</text><text x="133.0" y="150.0" class="k-s" text-anchor="middle">on a publisher&#x27;s computer</text></g><g class="k-client"><rect x="267" y="106" width="226" height="60" rx="10"/><text x="380.0" y="133.0" class="k-t" text-anchor="middle">GitHub Action, publish.sh</text><text x="380.0" y="150.0" class="k-s" text-anchor="middle">CI pipelines</text></g><g class="k-client"><rect x="514" y="106" width="226" height="60" rx="10"/><text x="627.0" y="133.0" class="k-t" text-anchor="middle">pip, apt, dnf, editors</text><text x="627.0" y="150.0" class="k-s" text-anchor="middle">package managers</text></g><path d="M380 168 L380 200" class="k-line" marker-end="url(#sys-a)"/><text x="520" y="189" class="k-l" text-anchor="middle">HTTPS: one API for every client</text><g class="k-frame"><rect x="20" y="202" width="720" height="232" rx="14"/><text x="36" y="226" class="k-t k-ft">Kofra server · one Node.js process</text></g><g class="k-core"><rect x="40" y="238" width="330" height="74" rx="10"/><text x="205.0" y="265.0" class="k-t" text-anchor="middle">REST API  /api/v1</text><text x="205.0" y="282.0" class="k-s" text-anchor="middle">sign-in, apps, releases, reviews,</text><text x="205.0" y="297.0" class="k-s" text-anchor="middle">approvals, settings, audit log</text></g><g class="k-core"><rect x="390" y="238" width="330" height="74" rx="10"/><text x="555.0" y="265.0" class="k-t" text-anchor="middle">Web app</text><text x="555.0" y="282.0" class="k-s" text-anchor="middle">the store and the /console pages,</text><text x="555.0" y="297.0" class="k-s" text-anchor="middle">on the same address</text></g><g class="k-core"><rect x="40" y="326" width="213" height="90" rx="10"/><text x="146.5" y="354.0" class="k-t" text-anchor="middle">Package feeds</text><text x="146.5" y="371.0" class="k-s" text-anchor="middle">pip index, APT and RPM</text><text x="146.5" y="386.0" class="k-s" text-anchor="middle">repositories, VS Code</text><text x="146.5" y="401.0" class="k-s" text-anchor="middle">extension gallery</text></g><g class="k-core"><rect x="273" y="326" width="214" height="90" rx="10"/><text x="380.0" y="354.0" class="k-t" text-anchor="middle">Background jobs</text><text x="380.0" y="371.0" class="k-s" text-anchor="middle">network check, SBOM,</text><text x="380.0" y="386.0" class="k-s" text-anchor="middle">code scans, clean-up,</text><text x="380.0" y="401.0" class="k-s" text-anchor="middle">desktop updates</text></g><g class="k-core"><rect x="507" y="326" width="213" height="90" rx="10"/><text x="613.5" y="354.0" class="k-t" text-anchor="middle">Telemetry ingest</text><text x="613.5" y="371.0" class="k-s" text-anchor="middle">usage and crash</text><text x="613.5" y="386.0" class="k-s" text-anchor="middle">reports from apps</text><text x="613.5" y="401.0" class="k-s" text-anchor="middle">that use the SDK</text></g><path d="M380 434 L380 466" class="k-line" marker-end="url(#sys-a)"/><text x="505" y="455" class="k-l" text-anchor="middle">only what the admin sets up</text><text x="20" y="488" class="k-h" text-anchor="start">Systems it uses</text><g class="k-ext"><rect x="20" y="500" width="165" height="62" rx="10"/><text x="102.5" y="521.0" class="k-t" text-anchor="middle">Database</text><text x="102.5" y="538.0" class="k-s" text-anchor="middle">built-in PGlite</text><text x="102.5" y="553.0" class="k-s" text-anchor="middle">or PostgreSQL</text></g><g class="k-ext"><rect x="205" y="500" width="165" height="62" rx="10"/><text x="287.5" y="521.0" class="k-t" text-anchor="middle">File storage</text><text x="287.5" y="538.0" class="k-s" text-anchor="middle">a disk folder</text><text x="287.5" y="553.0" class="k-s" text-anchor="middle">or an S3 bucket</text></g><g class="k-ext"><rect x="390" y="500" width="165" height="62" rx="10"/><text x="472.5" y="521.0" class="k-t" text-anchor="middle">Sign-in</text><text x="472.5" y="538.0" class="k-s" text-anchor="middle">LDAP / AD,</text><text x="472.5" y="553.0" class="k-s" text-anchor="middle">OIDC, SAML</text></g><g class="k-ext"><rect x="575" y="500" width="165" height="62" rx="10"/><text x="657.5" y="521.0" class="k-t" text-anchor="middle">Mail</text><text x="657.5" y="538.0" class="k-s" text-anchor="middle">SMTP for</text><text x="657.5" y="553.0" class="k-s" text-anchor="middle">notifications</text></g><g class="k-ext"><rect x="20" y="572" width="226" height="56" rx="10"/><text x="133.0" y="590.0" class="k-t" text-anchor="middle">Source and scans</text><text x="133.0" y="607.0" class="k-s" text-anchor="middle">GitLab, SVN,</text><text x="133.0" y="622.0" class="k-s" text-anchor="middle">Fortify</text></g><g class="k-ext"><rect x="267" y="572" width="226" height="56" rx="10"/><text x="380.0" y="590.0" class="k-t" text-anchor="middle">AI endpoint</text><text x="380.0" y="607.0" class="k-s" text-anchor="middle">optional, drafts</text><text x="380.0" y="622.0" class="k-s" text-anchor="middle">listing text</text></g><g class="k-ext"><rect x="514" y="572" width="226" height="56" rx="10"/><text x="627.0" y="590.0" class="k-t" text-anchor="middle">GitHub releases</text><text x="627.0" y="607.0" class="k-s" text-anchor="middle">Kofra Desktop</text><text x="627.0" y="622.0" class="k-s" text-anchor="middle">updates</text></g></svg></div>

## The parts

| Part | What it does |
| --- | --- |
| **Kofra server** | One Node.js process. It serves the REST API under `/api/v1`, the web store and console pages, the package feeds and telemetry ingest, and runs the background jobs. Installs as a `.deb`, an `.msi` or a Docker image |
| **Web store and console** | The store everyone uses, and `/console` for admins and reviewers, served from the same address as the API |
| **Kofra Desktop** | A native app (Rust and Tauri) that browses one store, installs and updates its apps, and updates itself through that store |
| **Kofra for VS Code** | Browses and installs the store's extensions from inside the editor |
| **MCP server** | One file that runs on the publisher's computer and lets an AI assistant search the store and publish releases with an API token |
| **GitHub Action and `publish.sh`** | Publish a release from a CI pipeline with an API token |
| **Package feeds** | A pip index, APT and RPM repositories and a VS Code extension gallery, so `pip`, `apt`, `dnf` and editors install from the store |
| **Database** | The built-in database (PGlite, in the data folder) or an external PostgreSQL 13 or newer |
| **File storage** | Release files, on the server's disk (`KOFRA_FILES_DIR`) or in an S3-compatible bucket |

The server only contacts the systems its admin sets up: a directory (LDAP or Active Directory), single sign-on
(OpenID Connect or SAML), a mail server, GitLab and SVN for source code, a Fortify code scanner, an AI endpoint, and
GitHub for Kofra Desktop updates.

## Principles

- **API first.** Every client uses the same public API. There are no private endpoints for the web pages.
- **One path for releases.** A release from the browser, CI or the MCP server goes through the same checks,
  approvals and audit log.
- **The store decides.** Who sees an app, who approves a release and who gets a new version are store settings,
  checked by the server on every request.
- **People decide, not tools.** Scans and checks inform reviewers; a person approves what goes live. AI only drafts
  text for a person to edit.

## Read on

- [Releases: publish, scan and review](./releases)
- [Installs and updates](./installs)
- [Data, storage and scaling](./data)
- [Sign-in and security](./security)
