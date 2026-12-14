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
- [x] Session cookies with cross-site protection, sign-in throttling, password reset from the command line

**Telemetry and AI**
- [x] Per-app telemetry: sessions, events, errors and crashes; JavaScript and Python SDKs; HTTP ingest
- [x] Insights console: crash-free sessions, versions, platforms, top events, live feed, issues grouped by cause
- [x] Optional AI assistant on any OpenAI-compatible endpoint: listings, release notes, screenshot alt text, store insights

**Clients**
- [x] Kofra Desktop for Windows, Linux and macOS: one-click installs with checksum checks, update checks, tray
- [x] Featured apps in a Discover banner carousel; shelves of new, popular and top-rated apps
- [x] Announcements: scheduled popups for news and app updates, by audience, shown once per person

**Running Kofra**
- [x] Built-in database (embedded PostgreSQL) or an external PostgreSQL server
- [x] Automatic migrations; `.deb` with systemd and pre-upgrade backup; `.msi` with a Windows service;
      Docker image and Compose
- [x] Release workflow building `.deb` (x64, ARM64), `.msi`, Kofra Desktop and the image on every version tag

## Next

| Area | Items |
| --- | --- |
| Trust | Virus scanning (ClamAV), signature checks for MSI/APK/VSIX, SBOM, two-factor sign-in |
| Publishing | MCP server for publishing from a laptop, `kofra.yaml` support in the Action, OIDC trusted publishing (no stored tokens) |
| Sign-in | OIDC / SAML single sign-on (Entra ID, Google, Okta) |
| Store | Categories page, update notifications, collections, per-app access (private apps for one team) |
| Native installs | winget source, PyPI index, Open VSX for VS Code, APT/RPM repositories, F-Droid |
| Scale | S3-compatible file storage, multi-store mode, search with typo tolerance |
| Clients | Signed Kofra Desktop builds, silent updates for MSI apps, uninstall from Kofra Desktop |
| Telemetry | Retention settings, alerts when a new issue appears, release health per version, .NET and C++ SDKs |
| Accounts | Change your own password, password reset by email |
