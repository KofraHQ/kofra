# Installation overview

Kofra is **one server process**. It keeps its data in a built-in PostgreSQL database
(embedded in the process) and a folder of uploaded files, so a single machine is enough. For
larger stores you can use an [external PostgreSQL server](/configure/database).

## Choose a method

| Method | Best for | Guide |
| --- | --- | --- |
| `.deb` package | Ubuntu and Debian servers. Runs as a hardened systemd service | [Ubuntu and Debian](./linux) |
| `.msi` installer | Windows Server or a Windows PC. Runs as a Windows service | [Windows](./windows) |
| Container image | Any Docker or Kubernetes host | [Docker](./docker) |
| Self-contained folder | Anything else with Node.js 22+ | [From source](./source) |

The `.deb` and `.msi` include their own Node.js runtime; nothing else needs to be installed.
Get them from the [Download page](/download), which offers the right file for your system and
lists every release, each with a `SHA256SUMS` file.

## Requirements

| | Minimum | Recommended |
| --- | --- | --- |
| CPU | 1 core | 2 cores |
| Memory | 1 GB | 2 GB |
| Disk | 2 GB plus the size of your installers | SSD |
| OS | Ubuntu 20.04+, Debian 11+, Windows 10+ / Windows Server 2019+, or any Docker host | |
| Network | One TCP port (8080 by default). No internet access needed at run time | HTTPS through a [reverse proxy](/configure/https) |

## After installing

1. Open the **setup link** the installer shows: see [First-run setup](./setup).
2. Put the store behind HTTPS and set `KOFRA_PUBLIC_URL`: see [HTTPS](/configure/https).
3. Optionally connect your directory: see [LDAP and Active Directory](/configure/ldap).
4. Add publishers and admins: see [People and roles](/admin/people).
