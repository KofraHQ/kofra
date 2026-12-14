# Kofra

**Your own app store.** Kofra is a self-hosted, white-label app store for companies, teams,
colleges and communities. Publish once — from the browser or your CI pipeline — and everyone
gets the right build for their device, from one trusted place inside your network.

- **Any kind of app:** Windows (MSI, EXE, MSIX), Linux (.deb, .rpm, AppImage), macOS (DMG, PKG),
  Android (APK), VS Code extensions, Python packages, firmware images, MCP servers and plain files.
- **Right build for every device:** Kofra detects the visitor's operating system and CPU and
  offers the matching download first. Apps with a build for your device sort to the top.
- **Store experience:** app pages with icon, screenshots, description, what's new, version
  history, ratings, reviews, likes and install statistics.
- **Publish from anywhere:** drag-and-drop in the browser, or straight from GitHub Actions (or
  any CI) with an API token. Optional review before a release goes live.
- **Sign in your way:** local accounts and LDAP / Active Directory, with directory groups
  mapped to admin and publisher roles.
- **Yours:** your name, colours and corner style, set in a three-step setup wizard. Dark mode
  and accessible contrast are worked out for you.
- **Easy to run:** one installer (`.deb` or `.msi`) or one container. A database is built in;
  an external PostgreSQL server is optional.

## Install

| Platform | How |
| --- | --- |
| Ubuntu / Debian | `sudo apt install ./kofra_<version>_amd64.deb` |
| Windows Server / Windows | Run `kofra-<version>-x64.msi` |
| Docker | `docker run -d -p 8080:8080 -v kofra-data:/var/lib/kofra ghcr.io/vineetjk/kofra` |

Download installers from the [Releases](https://github.com/vineetjk/kofra/releases) page. After
installing, open the setup link the installer prints (or the one in the server's data folder)
to name your store and create the first admin account.

The full guide — configuration, LDAP / Active Directory, HTTPS, upgrades, backups — is in
**[docs/install.md](docs/install.md)**.

## Publish an app

1. Sign in as a publisher and choose **Publish an app**.
2. Fill in the listing, then upload your installers (one per platform) and screenshots.
3. If your store reviews new apps, an admin approves the first release. It's then live.

To publish from CI, create an API token under **Account** and add this step to your workflow:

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

See **[docs/publishing.md](docs/publishing.md)** for the full guide, including a complete
workflow that builds an MSI and a .deb, and how to publish from other CI systems.

## Develop

Requirements: Node.js 22+. On Linux, `slapd` (OpenLDAP) enables the directory sign-in tests.

```bash
npm ci
npm test               # unit and API tests (embedded Postgres, real OpenLDAP when installed)
npm run dev:demo       # dev server with sample apps on http://localhost:8080
npm run build          # self-contained server in dist/kofra
```

The dev server prints a setup link on first start. Data is kept in `.kofra-data/`; delete it
to start over.

| Path | What it is |
| --- | --- |
| `apps/api` | Server: HTTP API, sign-in, storage, CLI (`serve`, `migrate`, `reset-password`) |
| `apps/web/public` | Web UI: plain HTML, CSS and ES modules, no build step |
| `packages/schema` | Shared data rules (zod) and the `kofra.yaml` format |
| `packages/theme` | Theme tokens → CSS variables, contrast checks, dark palette |
| `db/migrations` | SQL migrations, applied automatically on start |
| `packaging/` | `.deb` (systemd) and `.msi` (WiX + WinSW) builders |
| `deploy/` | Dockerfile and Docker Compose |
| `integrations/github-action` | Action for publishing from CI |
| `docs/` | Install, publishing, API, architecture, roadmap |

UI rules: colours, fonts and radii come from the store theme as `--kofra-*` CSS variables;
one typeface (Geist, bundled); a 4 px spacing grid; hairline borders rather than shadows; the
brand colour marks primary actions, focus and the current location only. Nothing is loaded
from outside the store.

## Releasing Kofra

Push a version tag. The [release workflow](.github/workflows/release.yml) runs the tests,
builds the `.deb` (x64 and ARM64), the `.msi` and the container image, smoke-tests the
installers and attaches them to a GitHub Release with `SHA256SUMS`.

```bash
git tag v0.2.0 && git push origin v0.2.0
```

## Status

Kofra is young. What works today and what's next is in [docs/roadmap.md](docs/roadmap.md).
The API is documented in [docs/api.md](docs/api.md).
