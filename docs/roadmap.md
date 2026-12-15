# Roadmap

## Available now

**Store**
- [x] First-run setup wizard with branding, live preview and contrast checks; light and dark mode
- [x] Discover with device detection (client hints and user agent), manual override, filters and sorting
- [x] App pages: icon, screenshot gallery, about, what's new, versions with files and SHA-256,
      download button for the visitor's OS and CPU, other downloads
- [x] Ratings with histogram, reviews (one per person, editable, admin moderation), likes
- [x] Install statistics per app (30 days) and store-wide (per day, per platform, top apps)

**Publishing**
- [x] Create apps; upload releases with per-file platform detection and override; screenshots and icon
- [x] Review queue: approve, send back with a note, withdraw; review policy (new apps / every release / never)
- [x] Immutable versions
- [x] API tokens; GitHub Action and a portable publish script for any CI

**Accounts**
- [x] Local accounts, LDAP / Active Directory with group → role mapping, roles (member, publisher, admin)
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
- [x] Release job that publishes the VS Code extension to the Visual Studio Marketplace and Open VSX when `VSCE_PAT` / `OVSX_PAT` secrets are set (nothing is published yet: the publisher account and tokens are still to be created)
- [x] Extension gallery: VSCodium, Code - OSS and similar editors search, install and update extensions from the store
- [x] APT and RPM repositories: `apt install` and `dnf install` from the store (unsigned for now)
- [x] pip index: `pip install` from the store with a token (PEP 503), plus read-only tokens for members
- [x] Single sign-on with OpenID Connect (Entra ID, Google, Okta, Keycloak), with group → role mapping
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
- [x] Release pipeline signs and notarises Kofra Desktop when certificates are added as secrets (none are configured yet), and can sign `SHA256SUMS` with GPG
- [x] Serve the store under a path (`/store`) as well as on a subdomain, with a setting for it in the settings console
- [x] Sign in from the VS Code extension with your store account (password, LDAP) or in the browser (single sign-on), with no API token to copy

## Next

| Area | Items |
| --- | --- |
| Trust | Virus scanning (ClamAV), signature checks for MSI/APK/VSIX, SBOM, two-factor sign-in |
| Publishing | MCP server for publishing from a laptop, `kofra.yaml` support in the Action, OIDC trusted publishing (no stored tokens) |
| Sign-in | SAML single sign-on |
| Store | Categories page, update notifications, collections, teams filled from directory or single sign-on groups |
| Native installs | winget source, `twine` uploads for the pip index, the Open VSX REST API and `ovsx publish`, signed APT/RPM repositories, F-Droid |
| Scale | Multi-store mode, search with typo tolerance |
| Clients | Signing for the Linux packages and the server `.msi`, silent updates for MSI apps, uninstall from Kofra Desktop |
