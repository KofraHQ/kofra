<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/brand/kofra-logo-dark.svg">
  <img src="docs/brand/kofra-logo.svg" alt="Kofra" width="280">
</picture>

### Your own app store. Publish once, everyone gets it.

Kofra is a self-hosted, white-label app store for companies, teams, colleges and communities.<br>
Ship installers from your CI pipeline or the browser, and let people install the right build<br>
for their device from one trusted place inside your network.

[![CI](https://github.com/vineetjk/kofra/actions/workflows/ci.yml/badge.svg)](https://github.com/vineetjk/kofra/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/vineetjk/kofra?include_prereleases&sort=semver&label=release)](https://github.com/vineetjk/kofra/releases)
![Self-hosted](https://img.shields.io/badge/self--hosted-yes-172033)
![Platforms](https://img.shields.io/badge/runs%20on-Linux%20%C2%B7%20Windows%20%C2%B7%20Docker-D97706)

[**Install**](#install) · [**Publish an app**](#publish-an-app) · [**Docs**](#documentation) · [**Roadmap**](docs/roadmap.md)

<br>

<img src="docs/images/app-page.png" alt="An app page in Kofra: download button for the visitor's device, ratings, installs, screenshots" width="900">

</div>

<br>

## Why Kofra

Internal tools usually travel as attachments in chat, links in old emails and folders on a
shared drive. Nobody is sure which version is current, which file is for their machine, or
whether it's safe to run. Public app stores don't help with software that has to stay inside
your organisation.

Kofra gives you an app store of your own:

- **One trusted place.** Every app, every version, with who published it, when, and the
  SHA-256 of every file.
- **The right build, automatically.** Kofra detects the visitor's operating system and CPU and
  offers the matching installer first: the `.msi` on Windows, the `.deb` on Ubuntu, the `.apk`
  on Android.
- **Publish once.** A tag in Git builds your installers and puts them in the store. People see
  the new version straight away, or after an admin approves it.
- **Your data stays in-house.** Runs on your own server, with a built-in database. Nothing is
  loaded from the internet, not even fonts.

## Features

<table>
<tr>
<td width="50%" valign="top">

**For everyone**
- Discover page sorted for your device, with search and filters
- App pages with icon, screenshot gallery, description and what's new
- One-click download for your OS and CPU, plus every other build
- Star ratings, reviews and likes
- Light and dark mode; works on phones

</td>
<td width="50%" valign="top">

**For publishers**
- Any kind of app: MSI, EXE, MSIX, DEB, RPM, AppImage, DMG, PKG,
  APK, VSIX, Python wheels, firmware images, MCP servers, plain files
- Drag-and-drop releases with automatic platform detection
- Publish from GitHub Actions or any CI with an API token
- Install statistics per app

</td>
</tr>
<tr>
<td width="50%" valign="top">

**For admins**
- Sign-in with LDAP / Active Directory (groups map to roles) and local accounts
- Review queue: approve, or send back with a reason
- Roles: member, publisher, admin
- Store-wide statistics: installs per day, per platform, top apps

</td>
<td width="50%" valign="top">

**For whoever runs it**
- One `.deb`, one `.msi` or one container
- Built-in database, or your own PostgreSQL
- Your name, brand colour and style, set in a 3-step wizard
- Upgrades are installing the newer package; migrations run themselves
- Published versions can't be changed; the `.deb` backs up the database before each upgrade

</td>
</tr>
</table>

## Screenshots

| Discover, sorted for this device | Publishing a release |
| :---: | :---: |
| <img src="docs/images/discover.png" alt="Discover page showing apps available for Windows x64 first" width="440"> | <img src="docs/images/publish-release.png" alt="Release upload with detected platforms for each file" width="440"> |
| **Review queue** | **Admin overview** |
| <img src="docs/images/review-queue.png" alt="Review queue with approve and send back" width="440"> | <img src="docs/images/admin-overview.png" alt="Installs per day, by platform and top apps" width="440"> |
| **Dark mode, as a Linux visitor sees it** | **On a phone** |
| <img src="docs/images/app-page-dark.png" alt="App page in dark mode offering the .deb to a Linux visitor" width="440"> | <img src="docs/images/mobile.png" alt="App page on an Android phone" width="200"> |

## Install

Kofra runs on one machine and needs nothing else: the installers include their own runtime and
a built-in database.

**Ubuntu / Debian**

```bash
sudo apt install ./kofra_<version>_amd64.deb
```

The installer starts the `kofra` service on port 8080 and prints a setup link.

**Windows / Windows Server**

Run `kofra-<version>-x64.msi`. Kofra installs as a Windows service. The setup link is in
`C:\ProgramData\Kofra\data\setup-link.txt`.

**Docker**

```bash
docker run -d --name kofra -p 8080:8080 -v kofra-data:/var/lib/kofra ghcr.io/vineetjk/kofra:latest
docker logs kofra   # shows the setup link
```

Installers are on the [Releases](https://github.com/vineetjk/kofra/releases) page. Open the
setup link, name your store, pick a brand colour, create the admin account, and you're done.

LDAP / Active Directory, HTTPS behind a proxy, external PostgreSQL, upgrades and backups are
covered in the **[installation guide](docs/install.md)**.

<details>
<summary><b>Try it with sample apps</b></summary>

```bash
git clone https://github.com/vineetjk/kofra && cd kofra
npm ci
npm run dev:demo
```

Open the setup link printed in the terminal. The store is filled with sample apps, releases,
ratings and install history so you can click around.

</details>

## Publish an app

**From the browser:** choose **Publish an app**, fill in the listing, then drop in one installer
per platform. Kofra shows which platform it detected for each file.

**From GitHub Actions:** create an API token under **Account**, save it as the secret
`KOFRA_TOKEN`, and add one step after your build:

```yaml
- uses: vineetjk/kofra/integrations/github-action@main
  with:
    server: https://apps.example.com
    token: ${{ secrets.KOFRA_TOKEN }}
    app: my-tool
    version: ${{ github.ref_name }}
    files: |
      dist/*.msi
      dist/*.deb
```

[`docs/examples/publish-msi-and-deb.yml`](docs/examples/publish-msi-and-deb.yml) is a complete
workflow that builds an MSI and a `.deb` on every tag and publishes both. GitLab CI, Jenkins
and plain scripts are covered in the **[publishing guide](docs/publishing.md)**.

## How it works

```mermaid
flowchart LR
  subgraph Publish
    W[Browser upload]
    C[GitHub Actions / any CI]
  end
  W & C -->|HTTPS + token or session| K[(Kofra server)]
  K --> R{Review policy}
  R -->|approved or auto| S[Store: Discover and app pages]
  S -->|detects OS and CPU| D[Right installer for each device]
  L[LDAP / Active Directory] -. sign-in and roles .-> K
```

- One server process with a web UI and a [documented REST API](docs/api.md).
- A built-in PostgreSQL (embedded) keeps apps, releases, reviews and statistics. Uploaded files
  are stored on disk, addressed by their SHA-256.
- Visitors' platforms come from browser client hints and the user agent. Files' platforms come
  from their names (`.msi` → Windows, `_arm64.deb` → Linux ARM64…) or are set by the publisher.

## Documentation

| Guide | What's in it |
| --- | --- |
| [Installation](docs/install.md) | `.deb`, `.msi`, Docker, configuration, LDAP / AD, HTTPS, upgrades, backups, troubleshooting |
| [Publishing](docs/publishing.md) | Browser, GitHub Actions, other CI, platform detection, tokens |
| [API](docs/api.md) | Every endpoint, authentication, errors |
| [Roadmap](docs/roadmap.md) | What works today and what's next |
| [Architecture](docs/architecture.md) | Where the design is heading |

## Development

Requirements: Node.js 22+. On Linux, installing `slapd` (OpenLDAP) also runs the directory
sign-in tests against a real server.

```bash
npm ci
npm test            # API, sign-in, publishing and catalogue tests
npm run dev:demo    # http://localhost:8080 with sample data
npm run build       # self-contained server in dist/kofra
```

| Path | Contents |
| --- | --- |
| `apps/api` | Server: REST API, sign-in, storage, CLI |
| `apps/web/public` | Web UI: HTML, CSS and ES modules, no build step |
| `packages/schema` | Shared data rules and the `kofra.yaml` format |
| `packages/theme` | Theme tokens, contrast checks, dark palette |
| `db/migrations` | SQL migrations, applied on start |
| `packaging` | `.deb` (systemd) and `.msi` (WiX + WinSW) builders |
| `deploy` | Dockerfile and Docker Compose |
| `integrations/github-action` | Action for publishing from CI |

**Releasing Kofra:** push a version tag (`git tag v0.2.0 && git push origin v0.2.0`). The
[release workflow](.github/workflows/release.yml) tests, builds the `.deb` (x64 and ARM64), the
`.msi` and the container image, test-installs them, and publishes a GitHub Release with
`SHA256SUMS`.

## Contributing

Issues and pull requests are welcome. For anything larger than a fix, please open an issue
first so we can agree on the approach. Run `npm test` and `npm run typecheck` before sending a
pull request, and keep UI changes within the design rules: colours, fonts and radii come from
the store theme (`--kofra-*` CSS variables), one typeface, a 4 px spacing grid, and the brand
colour only for primary actions, focus and the current location.

## License

A license has not been chosen yet. Until one is added, all rights are reserved by the author.
