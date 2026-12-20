---
title: Data, storage and scaling
description: Where Kofra keeps its data and files, how to back them up, and how to run more than one server.
---

# Data, storage and scaling

Kofra keeps two things: the **database** (people, apps, releases, reviews, approvals, statistics, settings and the
audit log) and the **files** (release files, screenshots, logos, SBOMs and source snapshots).

## Where it lives

| What | Default | Other options |
| --- | --- | --- |
| Data folder | `KOFRA_DATA_DIR`: `/var/lib/kofra` (`.deb`), `C:\ProgramData\Kofra\data` (`.msi`), a Docker volume | Any folder |
| Database | Built-in PGlite in `<data folder>/db` | [External PostgreSQL](/configure/database) 13 or newer with `DATABASE_URL` |
| Files | `KOFRA_FILES_DIR`, `<data folder>/files` | A larger disk, a network share, or an [S3-compatible bucket](/configure/storage) |
| Encryption key | `<data folder>/secret.key` | `KOFRA_SECRET`, the same on every server |
| Settings | The settings file (`/etc/kofra/kofra.env` or `C:\ProgramData\Kofra\kofra.env`) and the console | Environment variables |

Files on disk are named by their SHA-256, so identical uploads share one file. With S3 on, new files go to the
bucket, and files still on disk keep working. Downloads always go through the server, which checks access first.

## Backups

Back up the data folder, the settings file and, with PostgreSQL, the database. The data folder holds `secret.key`:
without it, stored secrets such as the AI key or the GitLab token can't be read and have to be entered again. See
[Backups and restore](/operate/backups).

## Moving to PostgreSQL

Set `DATABASE_URL` to an empty database and restart. Kofra copies the built-in database into it in one
transaction, checks every table's row count, and keeps the old folder as a backup. Files stay where they are.

## More than one server

<div class="k-diagram"><svg viewBox="0 0 760 330" role="img" aria-label="Several Kofra servers behind a load balancer, sharing one database and one file store" xmlns="http://www.w3.org/2000/svg"><defs><marker id="scl-a" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0 0 L10 5 L0 10 z" class="k-arrow"/></marker></defs><g class="k-client"><rect x="20" y="128" width="130" height="72" rx="10"/><text x="85.0" y="154.0" class="k-t" text-anchor="middle">Clients</text><text x="85.0" y="171.0" class="k-s" text-anchor="middle">browsers, apps,</text><text x="85.0" y="186.0" class="k-s" text-anchor="middle">CI, feeds</text></g><g class="k-ext"><rect x="170" y="128" width="130" height="72" rx="10"/><text x="235.0" y="154.0" class="k-t" text-anchor="middle">Load balancer</text><text x="235.0" y="171.0" class="k-s" text-anchor="middle">sticky sessions</text><text x="235.0" y="186.0" class="k-s" text-anchor="middle">for Insights</text></g><path d="M150 164 L168 164" class="k-line" marker-end="url(#scl-a)"/><g class="k-core"><rect x="340" y="20" width="170" height="72" rx="10"/><text x="425.0" y="46.0" class="k-t" text-anchor="middle">Kofra server 1</text><text x="425.0" y="63.0" class="k-s" text-anchor="middle">same version and</text><text x="425.0" y="78.0" class="k-s" text-anchor="middle">KOFRA_SECRET</text></g><path d="M300 164 L320 164 L320 56 L338 56" class="k-line" marker-end="url(#scl-a)"/><path d="M510 56 L530 56 L530 92 L548 92" class="k-line" marker-end="url(#scl-a)"/><path d="M510 56 L530 56 L530 238 L548 238" class="k-line" marker-end="url(#scl-a)"/><g class="k-core"><rect x="340" y="128" width="170" height="72" rx="10"/><text x="425.0" y="154.0" class="k-t" text-anchor="middle">Kofra server 2</text><text x="425.0" y="171.0" class="k-s" text-anchor="middle">same version and</text><text x="425.0" y="186.0" class="k-s" text-anchor="middle">KOFRA_SECRET</text></g><path d="M300 164 L320 164 L320 164 L338 164" class="k-line" marker-end="url(#scl-a)"/><path d="M510 164 L530 164 L530 92 L548 92" class="k-line" marker-end="url(#scl-a)"/><path d="M510 164 L530 164 L530 238 L548 238" class="k-line" marker-end="url(#scl-a)"/><g class="k-core"><rect x="340" y="236" width="170" height="72" rx="10"/><text x="425.0" y="262.0" class="k-t" text-anchor="middle">Kofra server 3</text><text x="425.0" y="279.0" class="k-s" text-anchor="middle">same version and</text><text x="425.0" y="294.0" class="k-s" text-anchor="middle">KOFRA_SECRET</text></g><path d="M300 164 L320 164 L320 272 L338 272" class="k-line" marker-end="url(#scl-a)"/><path d="M510 272 L530 272 L530 92 L548 92" class="k-line" marker-end="url(#scl-a)"/><path d="M510 272 L530 272 L530 238 L548 238" class="k-line" marker-end="url(#scl-a)"/><g class="k-ext"><rect x="550" y="52" width="190" height="80" rx="10"/><text x="645.0" y="82.0" class="k-t" text-anchor="middle">PostgreSQL</text><text x="645.0" y="99.0" class="k-s" text-anchor="middle">DATABASE_URL, shared</text><text x="645.0" y="114.0" class="k-s" text-anchor="middle">by every server</text></g><g class="k-ext"><rect x="550" y="198" width="190" height="80" rx="10"/><text x="645.0" y="228.0" class="k-t" text-anchor="middle">Shared files</text><text x="645.0" y="245.0" class="k-s" text-anchor="middle">S3 bucket, or</text><text x="645.0" y="260.0" class="k-s" text-anchor="middle">KOFRA_FILES_DIR on NFS/SMB</text></g></svg></div>

With PostgreSQL you can run several Kofra servers behind a load balancer:

- every server uses the same `DATABASE_URL` and the same `KOFRA_SECRET`;
- files are shared: an S3 bucket, or `KOFRA_FILES_DIR` on NFS or SMB mounted on every server;
- live telemetry streams belong to one server, so use sticky sessions for the Insights page.
