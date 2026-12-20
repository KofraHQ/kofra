# Roadmap

## Available now

**Store**
- [x] First-run setup wizard with branding, live preview and contrast checks; light and dark mode
- [x] Discover with device detection (client hints and user agent), manual override, filters and sorting
- [x] App pages: icon, screenshot gallery, about, what's new, versions with files and SHA-256,
      download button for the visitor's OS and CPU, other downloads
- [x] Ratings with histogram, reviews (one per person, editable, admin moderation), likes
- [x] Install statistics per app and store-wide for 30 days, 90 days or a year: per day or week, per version, per platform, top apps, with CSV export

**Publishing**
- [x] Create apps; upload releases with per-file platform detection and override; screenshots and icon
- [x] Review queue: approve, send back with a note, withdraw; review policy (new apps / every release / never)
- [x] Approval flows per app type: ordered steps approved by reviewers, teams or roles, required approvals, questions for the publisher, full history
- [x] Network check in review: the internet addresses and analytics SDKs in every uploaded file, against an allowed list, with sandbox results through the API
- [x] Immutable versions
- [x] Staged rollouts to a share of people or chosen teams, widened later, and rollback to an earlier version
- [x] API tokens; GitHub Action and a portable publish script for any CI
- [x] MCP server: browse the store and publish releases from an AI assistant in the editor, with an API token
- [x] SBOM for every version: sent from the build (CycloneDX or SPDX JSON) or made by Kofra from lock files, shown on the app page and downloadable

**Accounts**
- [x] Local accounts, LDAP / Active Directory with group → role mapping, roles (member, publisher, admin)
- [x] Custom roles with responsibilities, given on top of member, publisher or admin
- [x] Everyone starts as a member; people apply for developer access and an admin decides
- [x] A connected directory leads the sign-in page and requires sign-in, so every download is tied to a person
- [x] Password reset by email and changing your own password
- [x] Teams, and apps limited to chosen teams (hidden from everyone else)
- [x] Request access to a private app, approved by its owner or an admin
- [x] Release health per version: adoption, crash-free sessions and users, new issues
- [x] Email alerts to the app's owner when a new issue appears or a resolved one returns
- [x] Telemetry SDKs for .NET 6+ and C++17, next to the JavaScript and Python ones
- [x] Telemetry retention: raw events deleted after a configurable number of days (default 90)
- [x] Kofra for VS Code: an extension that lists, installs and updates the store's extensions in standard VS Code
- [x] Kofra for VS Code redesigned: icon cards, search, an extension page with README, changelog, versions (install an older one) and installation details, in light and dark themes
- [x] Settings console: public address, port, database, file storage, single sign-on and directory sign-in on one screen, with connection tests and a restart button, at first run and under Admin → Server
- [x] Release job that publishes the VS Code extension to the Visual Studio Marketplace and Open VSX when `VSCE_PAT` / `OVSX_PAT` secrets are set (published to the Visual Studio Marketplace as `kofra.kofra` from 0.6.0; Open VSX waits for its `OVSX_PAT` secret)
- [x] Extension gallery: VSCodium, Code - OSS and similar editors search, install and update extensions from the store
- [x] APT and RPM repositories: `apt install` and `dnf install` from the store (unsigned for now)
- [x] pip index: `pip install` from the store with a token (PEP 503), plus read-only tokens for members
- [x] Single sign-on with OpenID Connect (Entra ID, Google, Okta, Keycloak), with group → role mapping
- [x] Single sign-on with SAML 2.0 (Entra ID, ADFS, Okta, Keycloak, Shibboleth), with group → role mapping
- [x] Audit log in the console: sign-ins (and failed ones, with the reason) and changes across the store, with filters and CSV export
- [x] Session cookies with cross-site protection, sign-in throttling, password reset from the command line

**Telemetry and AI**
- [x] Per-app telemetry: sessions, events, errors and crashes; JavaScript and Python SDKs; HTTP ingest
- [x] Insights console: crash-free sessions, versions, platforms, top events, live feed, issues grouped by cause
- [x] Optional AI assistant on any OpenAI-compatible endpoint: listings, release notes, screenshot alt text, store insights

**Clients**
- [x] Kofra Desktop for Windows, Linux and macOS: one-click installs with checksum checks, update checks, tray
- [x] Featured apps in a Discover banner carousel; shelves of new, popular and top-rated apps
- [x] Announcements: scheduled popups for news and app updates, by audience, shown once per person, optionally emailed
- [x] Kofra Desktop installs `.vsix` files straight into VS Code, Insiders, VSCodium or Cursor
- [x] Install guide for VS Code extensions, with a copy-command button on the app page

**Branding and email**
- [x] Store name, brand colour, your own logo in any shape, and a light/dark switch on every page
- [x] SMTP settings in the app (encrypted password), a test email, and the emails the store sends

**Running Kofra**
- [x] Updates from GitHub releases: one strip shows admins a new version, **Update** downloads, checks and installs it with a backup
- [x] Moves the built-in database to PostgreSQL by itself when `DATABASE_URL` is set
- [x] File storage in any S3-compatible bucket (Amazon S3, MinIO, R2, B2), optional, with a command to copy existing files
- [x] Built-in database (embedded PostgreSQL) or an external PostgreSQL server
- [x] Automatic migrations; `.deb` with systemd and pre-upgrade backup; `.msi` with a Windows service;
      Docker image and Compose
- [x] Release workflow building `.deb` (x64, ARM64), `.msi`, Kofra Desktop and the image on every version tag
- [x] Release pipeline signs `SHA256SUMS` with GPG when a key is added as a secret
- [x] Security scan before every release (gitleaks, npm audit, cargo audit, the Docker image, CodeQL alerts), with the reports on the release
- [x] Kofra Desktop rebuilt in Rust and Tauri; the Electron version is removed
- [x] Serve the store under a path (`/store`) as well as on a subdomain, with a setting for it in the settings console
- [x] Sign in from the VS Code extension with your store account (password, LDAP) or in the browser (single sign-on), with no API token to copy

## Next

| Area | Items |
| --- | --- |
| Trust | Virus scanning (ClamAV), signature checks for MSI/APK/VSIX, two-factor sign-in |
| Publishing | `kofra.yaml` support in the Action, OIDC trusted publishing (no stored tokens) |
| Store | Categories page, update notifications, collections, teams filled from directory or single sign-on groups |
| Native installs | winget source, `twine` uploads for the pip index, the Open VSX REST API and `ovsx publish`, signed APT/RPM repositories, F-Droid |
| Scale | Multi-store mode, search with typo tolerance |
| Clients | Kofra Desktop updating itself again (Tauri's signed updater) and code signing for its installers, signing for the Linux packages and the server `.msi`, silent updates for MSI apps, uninstall from Kofra Desktop |

## Kofra Desktop in Rust

**Status:** done. The Rust app is Kofra Desktop and the Electron version has been removed. It updates itself
through the store with signed updates, and is on WinGet. Still to do: code signing for its installers. The plan below is kept for the record.

Kofra Desktop is an Electron app today. Its own logic is small (about 500 lines: the connect screen, the installers,
the list of installed apps, update checks and the tray), but each download carries a whole copy of Chromium and Node.js.
The plan is to rebuild it with [Tauri 2](https://tauri.app): the app logic in Rust, with the system's own web view
showing the store.

### Why

- **Smaller and lighter.** Targets: an installer under 20 MB (Electron's is over 100 MB), under 100 MB of memory when
  idle, and start-up in under a second. These are goals to measure in the spike, not promises.
- **Safer installs.** The code that downloads files, checks SHA-256 and starts installers moves to Rust, with a small and
  explicit set of commands the page can call.
- **Signed self-updates.** Tauri's updater only accepts updates signed with the project's own key, on every platform,
  whether or not the installers themselves are code-signed.

### What stays the same

- The store's web pages. The desktop app keeps offering the same `window.kofraDesktop` API (`install`, `installed`,
  `forget`, `checkUpdates`, `connect`, `recent`, `info`), so the store doesn't change and both apps work with any store version.
- The app identifier `dev.kofra.desktop`, the product name and the installer formats, so it upgrades in place.

### How

| Part | Approach |
| --- | --- |
| Shell | Tauri 2 window loading the store's address, including stores served under a path. Links outside the store open in the browser, except the store's own single sign-on start. |
| Bridge | An init script defines `window.kofraDesktop` and calls Rust commands. The connected store's origin is the only remote origin allowed to call them (a capability added at run time). |
| Downloads | `reqwest` (rustls) with progress events, SHA-256 with `sha2`, writes to a temporary file, then renames. |
| Access to private apps | Downloads run in Rust, so they can't use the web view's session cookie. The app signs in the way the VS Code extension does (password or LDAP, or browser approval for single sign-on) and keeps a read-only token in the OS keychain (`keyring`). |
| Installers | A port of `core.cjs`: `msiexec /i … /passive` and `.exe` on Windows; `apt-get`, `dnf` or `zypper` through `pkexec` for `.deb` and `.rpm`, and AppImages made executable, on Linux; `.dmg` and `.pkg` opened on macOS; `.vsix` into VS Code, Insiders, VSCodium or Cursor. |
| Installed apps | The same `installed.json`, read from the Electron app's folder once and moved over. |
| Background | Tray icon, update checks every few hours with OS notifications, a single running copy (`tauri-plugin-single-instance`, `-notification`, `-updater`). |
| Builds | Windows NSIS installer (x64, ARM64), macOS universal `.dmg`, Linux `.deb`, `.rpm` and AppImage. The release workflow builds it in place of `electron-builder`, using the same signing secrets plus the updater key (`TAURI_SIGNING_PRIVATE_KEY`). |

### Steps

1. **Spike (go / no-go).** A Tauri window that connects to a store, exposes `window.kofraDesktop` to that store's page only,
   and installs one `.msi`, `.deb` and `.dmg`. Check single sign-on (Okta / Entra ID) and a store under `/store` in all three
   web views: WebView2 on Windows, WKWebView on macOS and WebKitGTK on Linux. Measure size, memory and start-up.
   Stop if a web view can't run the store or its sign-in.
2. **Core in Rust.** Port `core.cjs` and its tests (`apps/desktop/test/core.test.cjs`) to a `kofra-desktop-core` crate with no UI,
   so it can be tested on its own.
3. **Shell.** Connect screen with recent stores, navigation rules, tray, notifications, update checks, signing in and out.
4. **Builds and CI.** Build and sign in the release workflow. Run an install from a real store on Windows, macOS and Linux
   runners on every release.
5. **Preview** in 0.4.0 next to the Electron app, as "Kofra Desktop (preview)", with installers marked as a preview.
6. **Switch** in 0.5.0. The Rust app becomes Kofra Desktop. The last Electron version updates people to it and its
   installed list moves over. The Electron code is removed one minor release later.

### Risks to settle in the spike

- **Web view support.** The store needs import maps: Safari 16.4 on macOS (macOS 13.3 or newer, or a Safari update on older
  versions) and WebKitGTK 2.40 or newer on Linux. Older systems would need the Electron app, or a store change that doesn't need import maps.
- **Single sign-on in WebKitGTK and WKWebView.** Some identity providers block embedded browsers. Fall back to signing in through the system browser if needed.
- **Moving from the Electron updater to Tauri's.** It needs a tested last Electron release, so nobody is left on an app that no longer updates.
- **Linux packaging.** Package dependencies differ across distributions (WebKitGTK, `libayatana-appindicator` for the tray).

