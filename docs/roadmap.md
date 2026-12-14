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

**Running Kofra**
- [x] Built-in database (embedded PostgreSQL) or an external PostgreSQL server
- [x] Automatic migrations; `.deb` with systemd and pre-upgrade backup; `.msi` with a Windows service;
      Docker image and Compose
- [x] Release workflow building `.deb` (x64, ARM64), `.msi` and the image on every version tag

## Next

| Area | Items |
| --- | --- |
| Trust | Virus scanning (ClamAV), signature checks for MSI/APK/VSIX, SBOM, two-factor sign-in |
| Publishing | AI-drafted listings (OpenAI-compatible, self-hosted models), MCP server for publishing from a laptop, `kofra.yaml` support in the Action, OIDC trusted publishing (no stored tokens) |
| Sign-in | OIDC / SAML single sign-on (Entra ID, Google, Okta) |
| Store | Categories page, update notifications, collections, per-app access (private apps for one team) |
| Native installs | winget source, PyPI index, Open VSX for VS Code, APT/RPM repositories, F-Droid |
| Scale | S3-compatible file storage, multi-store mode, search with typo tolerance |
| Clients | Desktop companion that keeps installed apps up to date |
