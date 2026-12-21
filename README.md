<div align="center">

<!-- Two images, each shown only in its GitHub theme. <picture> follows the OS setting, which can differ from the GitHub theme. -->
<img src="docs/brand/kofra-logo.svg#gh-light-mode-only" alt="Kofra" width="280">
<img src="docs/brand/kofra-logo-dark.svg#gh-dark-mode-only" alt="" width="280">

### Your own app store. Publish once, everyone gets it.

Kofra is a self-hosted, white-label app store for the tools your organisation builds.<br>
Publish installers from CI or the browser, check them before anyone installs them,<br>
and let people get the right build for their device from one trusted place.

[![CI](https://github.com/vineetjk/kofra/actions/workflows/ci.yml/badge.svg)](https://github.com/vineetjk/kofra/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/vineetjk/kofra?include_prereleases&sort=semver&label=release)](https://github.com/vineetjk/kofra/releases)
![Self-hosted](https://img.shields.io/badge/self--hosted-yes-172033)
![Platforms](https://img.shields.io/badge/runs%20on-Linux%20%C2%B7%20Windows%20%C2%B7%20Docker-D97706)
[![Install Kofra for VS Code](https://img.shields.io/visual-studio-marketplace/v/kofra.kofra?label=Install%20in%20VS%20Code&color=B45309)](https://vineetjk.github.io/kofra/vscode)

[**Documentation**](https://vineetjk.github.io/kofra/) · [**Try it in one command**](#install) · [**Publish an app**](#publish-an-app) · [**Roadmap**](https://vineetjk.github.io/kofra/roadmap) · [**Code signing policy**](https://vineetjk.github.io/kofra/code-signing)

<br>

<img src="docs/images/demo.gif" alt="A short tour of Kofra: the store's home page, browsing apps, an app page, the review queue, the console and dark mode" width="900">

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
- **See how your apps are doing.** Add a small SDK and get live usage, crash-free sessions and
  crash reports grouped by cause, in the store itself.
- **Your data stays in-house.** Runs on your own server, with a built-in database. Nothing is
  loaded from the internet, not even fonts. The AI assistant is optional and uses the model
  endpoint you choose, including one you host yourself.

## Who it's for

- **Companies with internal tools.** Desktop utilities, firmware images, scripts and VS Code extensions that don't
  belong in a public store.
- **Engineering and R&D teams.** Get builds to test benches, field engineers and other teams without email
  attachments or shared drives.
- **IT and security teams.** One place to review what gets installed, with the source code scanned and each file's
  network addresses listed before anyone approves it.
- **Colleges and communities.** A branded store for the software your members make and use.

## Features

<table>
<tr>
<td width="50%" valign="top">

**For everyone**
- Discover page with featured banners and shelves of new, popular, top-rated and
  made-for-your-device apps
- App pages with icon, screenshot gallery, description and what's new
- One-click download for your OS and CPU, plus every other build
- **Kofra Desktop** for Windows, Linux and macOS: install and update apps in one click,
  with checksums verified before anything runs
- **[Kofra for VS Code](https://marketplace.visualstudio.com/items?itemName=kofra.kofra)** on the Visual Studio
  Marketplace: browse, install and update your store's extensions from the editor
  ([open it in VS Code](https://vineetjk.github.io/kofra/vscode))
- **Install with pip, apt and dnf** from the store's own package repositories
- Star ratings, reviews and likes
- Everyone starts as a member; people **apply for developer access** to publish
- Private apps: people ask a team for access in one click
- Light and dark mode; works on phones

</td>
<td width="50%" valign="top">

**For publishers**
- Any kind of app: MSI, EXE, MSIX, DEB, RPM, AppImage, DMG, PKG,
  APK, VSIX, Python wheels, firmware images, MCP servers, plain files
- Drag-and-drop releases with automatic platform detection
- Attach each release's **source code**: a GitLab project (sign in with GitLab, or a
  read-only service account), an SVN path, or a zip
- If the code scan finds issues, the report comes back by file and line; send the fixed
  code without filling in the release again
- Publish from GitHub Actions or any CI with an API token
- **Insights:** live usage, versions, platforms, custom events and crash reports from
  JavaScript and Python SDKs (or plain HTTP)
- **AI help** (optional): draft descriptions and release notes, write screenshot alt text
- Install statistics per app

</td>
</tr>
<tr>
<td width="50%" valign="top">

**For admins**
- A separate **console** for admins and reviewers, so the store stays a store
- Sign-in with LDAP / Active Directory (groups map to roles), OpenID Connect single sign-on
  (Entra ID, Google, Okta, Keycloak) and local accounts
- **Code scanning gate:** each release's source code is scanned with Fortify (on-premises
  SSC / ScanCentral, or Fortify on Demand) and only goes to review when it passes your rule
- **Network check:** every uploaded file is read for the internet addresses it may contact,
  shown to reviewers next to the approve button; optional CAPE sandbox runs
- Review queue with multi-step **approval flows**: approve, or send back with a reason
- Teams, custom roles, private apps and access requests
- Developer requests: approve who can publish, or send back with a note
- **Email** through your own SMTP server: requests, decisions and announcements
- Store-wide statistics: installs per day, per platform, top apps
- Feature apps in the Discover banner
- **Announcements**: news and app updates that pop up once for each person, with scheduling
  and audiences
- **AI store insights** (optional): what's growing, what's crashing, what needs attention

</td>
<td width="50%" valign="top">

**For whoever runs it**
- One `.deb`, one `.msi` or one container
- Built-in database, or your own PostgreSQL
- Your name, brand colour and style, set in a short setup wizard, with any
  OpenAI-compatible endpoint (OpenAI, Azure, Ollama, vLLM) as an optional last step
- Upgrades: admins see an **Update now** strip when a new release is out (`.deb` and `.msi`),
  or install the newer package yourself; migrations run themselves
- Published versions can't be changed; the `.deb` backs up the database before each upgrade

</td>
</tr>
</table>

## Screenshots

| An app page, offering the Windows installer | Insights: live usage and crashes |
| :---: | :---: |
| <img src="docs/images/app-page.png" alt="App page with the download for Windows, ratings, installs and screenshots" width="440"> | <img src="docs/images/insights.png" alt="Insights for an app: active devices, sessions, crash-free rate and activity over 24 hours" width="440"> |
| **Publishing a release, with its source code** | **The review queue, with the scan result** |
| <img src="docs/images/publish-release.png" alt="The release form with the file drop area and the source code picker for GitLab, SVN or a zip" width="440"> | <img src="docs/images/review-queue.png" alt="A release waiting for review, with its passed code scan, source code, scan report and network check" width="440"> |
| **Dark mode, as a Linux visitor sees it** | **Kofra Desktop** |
| <img src="docs/images/app-page-dark.png" alt="App page in dark mode offering the .deb to a Linux visitor" width="440"> | <img src="docs/images/desktop-rs-home.png" alt="Kofra Desktop showing the store with a featured app and shelves of apps" width="440"> |
| **The console overview** | **Kofra for VS Code** |
| <img src="docs/images/admin-overview.png" alt="The console overview: installs, apps, people, releases waiting for review and installs per day" width="440"> | <img src="docs/images/vscode-ext-detail-light.png" alt="An extension's page inside VS Code, with Update, Uninstall, its details and version information" width="440"> |

<p align="center"><img src="docs/images/mobile.png" alt="An app page on an Android phone" width="260"><br><sub>On a phone</sub></p>

## Install

Kofra runs on one machine and needs nothing else: the installers include their own runtime and
a built-in database.

**Docker, in one command**

```bash
docker run -d --name kofra -p 8080:8080 -v kofra-data:/var/lib/kofra ghcr.io/vineetjk/kofra:latest
docker logs kofra   # shows the setup link
```

Or with Docker Compose from a clone of this repository (add `--profile postgres` for a separate
PostgreSQL server):

```bash
docker compose -f deploy/compose/docker-compose.yml up -d
docker compose -f deploy/compose/docker-compose.yml logs kofra   # shows the setup link
```

**Ubuntu / Debian**

```bash
sudo apt install ./kofra_<version>_amd64.deb
```

The installer starts the `kofra` service on port 8080 and prints a setup link.

**Windows / Windows Server**

Run `kofra-<version>-x64.msi`. Kofra installs as a Windows service. The setup link is in
`C:\ProgramData\Kofra\data\setup-link.txt`.

Installers are on the [Releases](https://github.com/vineetjk/kofra/releases) page. Open the
setup link, name your store, pick a brand colour, create the admin account, and you're done.

LDAP / Active Directory, single sign-on, HTTPS behind a proxy, external PostgreSQL, upgrades and backups are
covered in the **[documentation](https://vineetjk.github.io/kofra/install/)**.

**Kofra Desktop on macOS**

Open the `.dmg` and drag **Kofra Desktop** to **Applications**, or install it with Homebrew or in one line:

```bash
brew install vineetjk/tap/kofra-desktop
# or
curl -fsSL https://vineetjk.github.io/kofra/install-macos.sh | sh
```

Homebrew asks once whether you trust the tap. The script checks the download against the release's `SHA256SUMS` before installing. The Mac app isn't notarized by
Apple yet, so if you installed from the `.dmg`, macOS blocks the first launch: open **System Settings → Privacy &
Security** and choose **Open Anyway** next to Kofra Desktop, or run
`xattr -dr com.apple.quarantine "/Applications/Kofra Desktop.app"`.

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
and plain scripts are covered in the **[publishing guide](https://vineetjk.github.io/kofra/publish/ci)**.

## How it works

```mermaid
flowchart LR
  subgraph Publish
    W[Browser upload]
    C[GitHub Actions / any CI]
  end
  W & C -->|HTTPS + token or session| K[(Kofra server)]
  G[GitLab / SVN / zip] -. source code .-> K
  K --> F{Code scan, when on}
  F -->|needs fixes| W
  F -->|passed| R{Review policy}
  R -->|approved or auto| S[Store: Discover and app pages]
  S -->|detects OS and CPU| D[Right installer for each device]
  L[LDAP / Active Directory] -. sign-in and roles .-> K
```

- One server process with a web UI and a [documented REST API](https://vineetjk.github.io/kofra/reference/api).
- A built-in PostgreSQL (embedded) keeps apps, releases, reviews and statistics. Uploaded files
  are stored on disk, addressed by their SHA-256.
- Visitors' platforms come from browser client hints and the user agent. Files' platforms come
  from their names (`.msi` → Windows, `_arm64.deb` → Linux ARM64…) or are set by the publisher.

## Documentation

The full documentation is at **[vineetjk.github.io/kofra](https://vineetjk.github.io/kofra/)**:

| Section | What's in it |
| --- | --- |
| [Getting started](https://vineetjk.github.io/kofra/guide/introduction) | What Kofra is, a two-minute quick start, and the concepts |
| [Install](https://vineetjk.github.io/kofra/install/) | `.deb`, `.msi`, Docker, from source, first-run setup |
| [Configure](https://vineetjk.github.io/kofra/configure/settings) | Settings reference, LDAP / Active Directory, single sign-on, HTTPS, PostgreSQL, the AI assistant |
| [Operate](https://vineetjk.github.io/kofra/operate/upgrades) | Upgrades, backups, command line, troubleshooting |
| [Publishing](https://vineetjk.github.io/kofra/publish/) | Browser, GitHub Actions and other CI, platform detection, tokens |
| [Telemetry](https://vineetjk.github.io/kofra/telemetry/) | JavaScript and Python SDKs, the HTTP API, examples for .NET, C++, Go and firmware, the Insights console |
| [Kofra Desktop](https://vineetjk.github.io/kofra/use/desktop) | Installing apps in one click, updates, deployment |
| [Administration](https://vineetjk.github.io/kofra/admin/people) | People and roles, teams, approval flows and the network check, source code and code scanning, featuring apps, announcements, settings |
| [REST API](https://vineetjk.github.io/kofra/reference/api) | Every endpoint, authentication, errors |

The site is built from [`docs/`](docs) with VitePress: `npm run docs:dev` previews it locally.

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
| `apps/web/public` | Web UI: HTML, CSS and ES modules, no build step; telemetry SDKs in `sdk/` |
| `apps/desktop-rs` | Kofra Desktop (Rust and Tauri): installs and updates apps from the store |
| `packages/schema` | Shared data rules and the `kofra.yaml` format |
| `packages/theme` | Theme tokens, contrast checks, dark palette |
| `db/migrations` | SQL migrations, applied on start |
| `packaging` | `.deb` (systemd) and `.msi` (WiX + WinSW) builders |
| `deploy` | Dockerfile and Docker Compose |
| `integrations/github-action` | Action for publishing from CI |

**Releasing Kofra:** push a version tag (`git tag v0.2.0 && git push origin v0.2.0`). The
[release workflow](.github/workflows/release.yml) runs a security scan, tests, builds the `.deb` (x64 and
ARM64), the `.msi`, Kofra Desktop and the container image, test-installs them, and publishes a GitHub
Release with `SHA256SUMS` and the scan's reports.

## Contributing

Issues and pull requests are welcome, and [CONTRIBUTING.md](CONTRIBUTING.md) has how to get
started. For anything larger than a fix, please open an issue first so we can agree on the approach. Run `npm test` and `npm run typecheck` before sending a
pull request, and keep UI changes within the [UI rules](https://vineetjk.github.io/kofra/contributing/ui-rules): colours, fonts and
radii come from the store theme (`--kofra-*` CSS variables), and every weight and colour has a
stated reason.

## License

Kofra is released under the [MIT License](LICENSE).
