# Changelog

All notable changes to Kofra. Versions follow [Semantic Versioning](https://semver.org); see [RELEASING.md](RELEASING.md).

## Unreleased

### Added

- **Daily dev releases.** Each night that the `dev` branch changes, a pre-release such as `0.9.0-dev.20261225` is
  built from it, with a Docker image tagged `dev`, for trying what's coming. Stores and Kofra Desktop don't update to
  dev releases. Production releases come weekly. See [RELEASING.md](https://github.com/kofrahq/kofra/blob/main/RELEASING.md).

## 0.8.0

Fortify can scan code on the Kofra server itself, reviewers can mark scan findings as false alarms, and fixes from a
Fortify scan of 0.7.0.

**Before upgrading:**

- **Two database migrations** (`0022_local_sourceanalyzer` and `0023_scan_false_alarms`), applied automatically at start.
  Back up the database first: going back to 0.7.0 after they have run is not supported.
- **The Compose file has no default PostgreSQL password any more.** If you use the `postgres` profile, set
  `POSTGRES_PASSWORD` in `deploy/compose/.env`. A database that already exists keeps the password it was created with.

### Added

- **Fortify scans on the Kofra server.** Code scanning can run Fortify's `sourceanalyzer` installed next to Kofra, with no
  SSC, ScanCentral or Fortify on Demand. A release doesn't pass when Fortify left out code it can only read during a
  build, such as C and C++, unless an admin accepts that. Set `KOFRA_SOURCEANALYZER` if the command isn't on the `PATH`.
  Kofra scans a clean copy of the code (no `.git` or `node_modules`) and counts issues with Fortify's `FPRUtility`. The
  scan report lists every code file Fortify didn't read, such as Rust, shell and PowerShell, and offers Fortify's PDF
  report (set `KOFRA_BIRT_REPORT_GENERATOR`) and results file to download.
  See [Source code and code scanning](https://kofrahq.github.io/kofra/admin/code-scanning#fortify-on-this-server-sourceanalyzer).
  Running scans has so far been tested with stand-in Fortify commands, not a licensed install, so try it on a test app
  first.
- **False alarms in code scans.** Reviewers and admins can mark a finding as a false alarm, with a reason. It stays in
  the report but doesn't count towards the pass rule, later scans of the app keep the mark, and it comes back for review
  when the code around it changes. Nobody can mark findings in their own app. Marks and undos are in the audit log.
- **Stopped by the code scan** in the review queue lists the releases the scan held back, with their reports.

### Security

- The sign-in and setup forms post their fields, so a password never ends up in the page address if the page's script
  doesn't load.
- The setup token no longer travels in links between the setup pages. It stays in the browser tab where it was entered.
- Part tags from an S3 service are checked before they go back to it inside the upload's XML.
- Kofra Desktop follows only page addresses and app names in the form it makes them, and shows message text as plain
  text.
- Tests make their passwords and secrets fresh on each run instead of keeping them in the code.
- S3 part tags are also escaped when they go into the upload's XML.
- The documentation site is built with VitePress 2, which clears the npm warnings about the Vite and esbuild versions
  VitePress 1 used (they only affected the docs preview on a developer's computer).

### Fixed

- On a phone, **Send back** and **Approve** no longer cover the app's name in the review queue.
- The scan report's file list has visible borders in the dark theme, and its focus outline is no longer cut off.

## 0.7.0

Stores can import installers in bulk from a folder, S3 bucket or SMB share, Kofra Desktop can open and uninstall apps,
and Kofra has a new home at [github.com/KofraHQ/kofra](https://github.com/KofraHQ/kofra).

**Before upgrading:**

- **One database migration** (`0021_folder_import`), applied automatically at start. Back up the database first: going
  back to 0.6.0 after it has run is not supported.
- **Docker images have a new address.** From this release they are published as `ghcr.io/kofrahq/kofra`. The old
  `ghcr.io/vineetjk/kofra` stays at 0.6.0, so change the image name in your compose file or `docker run` command.
- **Kofra moved from `vineetjk/kofra` to `KofraHQ/kofra` on GitHub.** GitHub redirects the old repository address, so
  installed stores still find updates. The documentation is now at
  [kofrahq.github.io/kofra](https://kofrahq.github.io/kofra/), and its old address no longer works. If you set
  `KOFRA_UPDATE_REPO` to `vineetjk/kofra`, change it to `kofrahq/kofra`.

### Added

- **Import from a folder, S3 bucket or SMB share.** Admins can bring installers from a NAS share laid out by platform
  and category, an S3 or S3-compatible bucket, or an SMB share into the store in one go: Kofra reads apps, versions,
  platforms and categories from the folder and file names, shows what it found, and imports what you pick, through review
  by default. A place can be watched so new installers are imported every 10 minutes. S3 and SMB are read directly,
  without mounting; their keys and passwords are stored encrypted and never shown. Set `KOFRA_IMPORT_DIRS` for folders
  on the server. SMB shares need the new SMB add-on on Linux: the Docker image `ghcr.io/kofrahq/kofra:smb`, or
  `apt install smbclient` (the `.deb` suggests it); Windows servers read shares without it. See
  [Import from a folder](https://kofrahq.github.io/kofra/admin/folder-import).
- **Platform logos.** Windows, macOS, iOS, Linux, Android and Python show their logos wherever the store and
  Kofra Desktop name a platform: filters, cards, app pages and downloads. To show macOS and iOS without Apple's logo,
  set `APPLE_LOGO` to `false`. Credits are in `NOTICE.md` and Kofra Desktop's settings.
- **Open and uninstall in Kofra Desktop.** An installed app's button says **Open**, and **…** beside it can install it
  again, show where it's installed, or uninstall it. See
  [Kofra Desktop](https://kofrahq.github.io/kofra/use/desktop#open-and-uninstall).

### Changed

- **Clearer app buttons.** **Get** is filled, **Open** is outlined with a tick, and **View** is plain text with an
  arrow, in the store and Kofra Desktop, so an app you have no longer looks like one you can get.
- **The VS Code extension uses your store's brand colour** for its buttons and highlights. High contrast themes keep
  VS Code's colours.

## 0.6.0

Kofra Desktop is now a native Rust app, every release can carry its source code and pass a code scan before review,
admins and reviewers get their own console, and stores gain SAML sign-in, an audit log, staged rollouts, SBOMs,
install stats and an MCP server for publishing from the editor.

**Before upgrading:**

- **Five database migrations** (`0016_profiles_and_application_forms`, `0017_source_scans`, `0018_release_sboms`,
  `0019_staged_rollouts`, `0020_saml_and_audit`), applied automatically at start. Back up the database first: going
  back to 0.5.x after they have run is not supported. Versions released before the upgrade stay out to everyone, and
  have no SBOM until one is added.
- **Kofra Desktop is now the Rust app, and the Electron version is gone.** Release downloads keep the same file names,
  so the store's Kofra Desktop page offers the new installers. The new app reads the earlier version's store address
  and installed apps the first time it starts. The earlier version won't update to it: install it once from the
  store's Kofra Desktop page, then uninstall the old one.
- **The ScanCentral client is now a server setting.** Set `KOFRA_SCANCENTRAL_CLIENT` to its name or full path (default
  `scancentral`). The console no longer chooses which program code scans run. If you had set a client path in the
  console, set it on the server before upgrading.
- **`reset-password` asks for the new password.** It no longer makes one up and prints it to the terminal. Type it
  twice when asked, or pipe it in on standard input; it needs at least 12 characters.
- **New limits per address.** Sign-in, token and single sign-on return requests are limited to 30 a minute, password
  changes to 10, server updates to 6, Kofra Desktop update files to 30, and the APT, RPM and Python package
  repositories to 600. Going over returns 429.
- **The Docker image no longer ships npm, npx, corepack or yarn.** In the container, run commands as `docker exec -it
  kofra node /opt/kofra/server.mjs <command>`.
- **Admin pages moved to `/console`.** Old `/admin` links redirect to the matching console page.

### Added

- **Kofra Desktop updates itself through your store.** The app asks the store it's connected to, and the store
  fetches each new version once and passes it on, so computers without internet access still get updates. Updates
  are signed and checked by the app before they install. New settings: `KOFRA_DESKTOP_UPDATES` and
  `KOFRA_DESKTOP_UPDATE_URL` (an internal copy of the update files). One address can fetch up to 30 update files a
  minute.
- Kofra Desktop is on WinGet as `Kofra.KofraDesktop`, and each release sends the new version there.
- **Source code and a code scan before review.** Publishers send the source with each release: from GitLab (sign in
  with GitLab, or a read-only service token), from SVN at a revision, or as a zip. Kofra keeps a snapshot of exactly
  what was sent. When scanning is on, each release is scanned with Fortify SSC and ScanCentral SAST, Fortify on
  Demand, or a built-in test scanner. A release that breaks the store's pass rule goes back to its publisher with the
  report and an email, and they send fixed code without filling in the form again. A release that passes goes to
  review, where reviewers see the scan summary, the source and the report. Set it up in **Console → Code scanning**;
  its secrets are stored encrypted.
- **A separate console for admins and reviewers.** The store gets a sidebar everyone shares (Home, Top charts, New
  releases, Updates, All apps, categories, My downloads), filter chips for platform, category, team and rating, and
  sorting by popular, newest and top rated. Admin and review work moves to `/console`, opened from **Open console** in
  the account menu; reviewers see only the review queue and the app list. Kofra Desktop stays a store with no admin
  screens, and opens the console in the browser.
- **Profiles.** On first sign-in people give their full name and team. The username comes from the account: the
  directory account ID for LDAP and Active Directory, the sign-in name for single sign-on, and the part of the email
  before the @ for store accounts.
- **Publisher application form** that admins can change: switch questions on or off, mark them required, reorder them
  and add their own. The source code can be a link or an uploaded archive.
- **Automatic banners and logos.** Discover shows banners designed for featured, popular and new apps, and admins can
  add their own. Apps without an icon get a logo drawn from their name, in the store and in Kofra Desktop.
- **Staged rollouts and rollback.** A new version can go to a share of people or chosen teams first (**Who gets
  it** on the release form, or the `rollout-percent` and `rollout-teams` inputs of the GitHub Action), then be
  widened or released to everyone from **Manage → Releases**. The same people keep it as it widens. **Roll back to
  this** takes every newer version out of use and makes an earlier one the newest again, and **Release again** undoes
  that. The app page, Kofra Desktop, the extension gallery and the pip, APT and RPM indexes all follow the rollout.
  Each change goes in the audit log. A migration (`0019_staged_rollouts`) adds the rollout columns; existing versions
  stay out to everyone.
- **An SBOM for every version.** Publishers send a CycloneDX or SPDX JSON file with the release (the `sbom` input
  of the GitHub Action, `KOFRA_SBOM` for the publish script, or the new field on the release form), or add one later.
  Without one, Kofra makes a CycloneDX list from the lock files in the source snapshot and the packages inside
  `.vsix` and `.zip` files. The app page shows the latest version's list under **What's inside**, with search and a
  **Download SBOM** button, and each version links its own file. A migration (`0018_release_sboms`) adds the table;
  versions released before the upgrade have no SBOM until one is added.
- **Single sign-on with SAML 2.0.** People can sign in through ADFS, Entra ID, Okta, Keycloak, Shibboleth and other
  SAML providers, with group → role mapping and allowed email domains, the same as OpenID Connect. Give the provider
  `/api/v1/auth/saml/metadata`, and set `KOFRA_SAML_ENTRY_POINT` and `KOFRA_SAML_IDP_CERT` (or use the settings
  console, whose **Test provider** checks the certificate). Both kinds can be on at once. Uses the new
  `@node-saml/node-saml` package. See [Single sign-on (SAML)](docs/configure/saml.md).
- **Audit log in the console.** Admins, and people given the new **See the audit log** responsibility, open
  **Admin → Audit log** to see sign-ins (with how, and failed ones with the reason) and changes across the store:
  people, teams, apps, releases, access requests, settings (key names only, never values), tokens and announcements.
  Filter by action, person, text and date, and export to CSV. Many of these changes weren't recorded before.
- **Install stats for 90 days and a year, per version, with CSV export.** The console overview's install chart
  offers 30 days, 90 days or 1 year (weekly bars). Each app's Insights page has one time switch, from 24 hours to
  1 year, for its usage, errors and a new **Installs** panel with installs and people per version and per
  platform, counted from store downloads, so it works without telemetry. **Export CSV** downloads either one, with spreadsheet formulas escaped. New API routes:
  `/api/v1/apps/:slug/installs`, `/api/v1/apps/:slug/installs.csv` and `/api/v1/stats.csv`; `/api/v1/stats`
  takes `?range=`.
- **Kofra MCP server.** An AI assistant in VS Code, Cursor or another MCP client can search your store, create apps
  and publish releases from files on your computer, with an API token. It's one file that runs on Node.js 22 or
  later, attached to each release as `kofra-mcp-<version>.mjs`. See *Publishing → MCP server* in the docs.

### Changed

- Fewer, clearer theme presets that pass contrast checks, thin themed scrollbars, branded Windows installer screens,
  an **Add to Chrome** guide for the browser extension, and Ctrl or ⌘ shown in the search shortcut to match the
  computer.
- Pages fit narrow and wide screens better: wider pages on large screens, tables and settings forms that reflow on
  small ones, and Kofra Desktop's app shelves fade at the edge instead of cutting a card in half.
- Kofra for VS Code has a new theme-aware sidebar and extension page.
- **Test buttons save first.** GitLab, the code scanner and the AI assistant now test their saved settings, and the
  console's **Save and test** saves the form before testing it.
- Pull requests get Rust formatting and lint checks, script and docs build checks, CodeQL, dependency review, and one
  "All checks passed" check to require. Dependabot opens weekly updates for a maintainer to review and merge.

### Security

- A security scan runs before every release (secrets in the Git history, the npm and Rust packages that ship, the
  Docker image and open CodeQL alerts), stops the release on a serious finding, and attaches its reports.
- The server refuses cloud metadata and link-local addresses (such as `169.254.169.254`), and addresses with a user
  name or password in them, for GitLab, Fortify and the AI endpoint. Internal hosts and localhost still work.
- Fixed the high CodeQL findings: files outside the web folder can't be served, the secrets key and console settings
  are created and read without a gap between check and use, settings names from a request are checked against the
  known list, a few text checks no longer slow down on long input, and IDs come from a secure random source.
- The Docker image installs Debian's security updates when it's built.

### Known issues

- Kofra Desktop's installers are unsigned until code signing is set up for the Rust app, so Windows SmartScreen warns
  on the first install.

## 0.5.0

A network check for every upload: approvers see which internet addresses a file may contact before they approve it,
with sandbox results from CAPE or any other sandbox next to it.

**Before upgrading:**

- **One database migration** (`0015_network_reports`), applied automatically at start. Back up the database first:
  going back to 0.4.x after it has run is not supported.
- **Only files uploaded after the upgrade are checked.** Releases already waiting for approval have no network
  report, and can be approved as before.
- **Approving waits for the check.** A release can't be approved while its files are still being read, which takes
  seconds for most files. A check that fails doesn't block approval.
- **Set your allowed addresses** in **Admin → Settings → Access and review**. Until you do, every internet address a
  file contains is flagged as **Not allowed** for approvers to look at.

### Added

- **Network check in review.** Kofra reads every uploaded file in the background and lists the internet addresses it
  may contact (URLs, host names, `address:port` pairs, in ASCII and UTF-16) and the analytics and crash-reporting SDKs
  it carries. Zip-based packages are opened entry by entry. Approvers see each address marked **Not allowed**,
  **Allowed** or usual (schemas, licences, certificate checks, your own network), and a release can't be approved
  until its check has finished. The audit log records the unlisted addresses with each approval.
- **Allowed addresses.** Admins list the domains, addresses and ranges apps may contact in **Admin → Settings → Access
  and review**, or choose **Allow** on the **Approvals** page.
- **Sandbox results.** A sandbox token (admins only) can list files waiting for approval, download them and report the
  connections it saw when running them, through `GET /api/v1/network-checks/queue` and
  `PUT /api/v1/artifacts/:id/network-report`. Its results appear next to Kofra's own check.
- **CAPE bridge** (`integrations/cape-bridge`): a standard-library Python script for the CAPE server that submits
  every file waiting for approval to CAPE and reports the connections from its network analysis to Kofra. It checks
  each file's SHA-256, retries failed analyses, survives restarts, and leaves out the guest's own traffic through a
  baseline taken from a clean run. Ships with a systemd unit and a setup guide.
- The ready-made **Desktop software** and **Mobile apps** approval flows ask publishers which internet addresses the
  app contacts.

### Changed

- **Kofra Desktop downloads.** The store's Desktop page links straight to the latest Kofra Desktop installer for each
  system, instead of sending people to the GitHub releases page. `KOFRA_DESKTOP_URL` is now only needed to send those
  downloads to an internal mirror. Other links to GitHub in the store point to the documentation.
- **Kofra for VS Code** is on the [Visual Studio Marketplace](https://marketplace.visualstudio.com/items?itemName=kofra.kofra),
  and the documentation now points there. Its Marketplace page has a new README: features, sign-in, commands,
  settings, privacy and troubleshooting.

### Fixed

- Saving some store settings no longer resets others to their defaults (for example `allowedEmailDomains`, or sign-in
  and telemetry retention when only one setting is sent through the API).
- The app icon of Kofra Desktop and Kofra for VS Code has all four corners rounded.
- The store fits the browser window, with the sidebar and footer staying in place while the page scrolls.

## 0.4.1

No changes to the server or Kofra Desktop, and no migration. The VS Code extension is now published to the Visual Studio
Marketplace (as `kofra.kofra`) when a release is tagged.

### Changed

- The release workflow publishes the extension with Marketplace trusted publishing (a GitHub OIDC token) instead of a
  stored token, so there is no `VSCE_PAT` secret to manage. Open VSX still uses `OVSX_PAT`.

## 0.4.0

Approval flows per app type, custom roles, and theme presets with gradients. One database migration
(`0014_approval_flows`), applied automatically at start; back up the database before upgrading, because going back to
0.3.0 after it has run is not supported.

### Added

- **Approval flows.** Admins define flows in **Admin → Approval flows** and assign app types to them, for example
  Windows, macOS and Linux installers through Security and then IT. Each flow has:
  - ordered steps, each approved by the store's reviewers, a team or a custom role, needing one or more approvals;
  - questions the publisher answers when uploading (vendor, licence, business reason…), shown to approvers;
  - whether it covers first releases or every release, whether admins can decide any step, and whether admins' own
    releases go through it. One flow can be the default for every other type.
  Types without a flow keep the store's review setting. A release keeps the flow it started with when the flow changes.
- **Approval history.** Every approval and send-back is recorded with who, which step, when and the comment, shown in
  **Admin → Approvals** and on the app's **Manage** page, and written to the audit log. Approvers are emailed when a
  release reaches their step, and publishers when it's published or sent back (when email is set up).
- **Approvals page** (was the review queue): shows each release's steps, the publisher's answers, files and decisions,
  with a comment on approval. Team and role approvers who aren't admins get it in their sidebar with a count.
- **Custom roles.** Admins create roles in **Admin → Roles** with any of these responsibilities: review releases,
  withdraw releases, manage every app, see every app's insights, manage people, manage teams, review developer
  requests, review access requests, post announcements. Roles are given on top of member, publisher or admin, from the
  role or from the People page. A role with no responsibilities works as an approval group. Settings, roles and
  approval flows stay with admins; people managers can't make or change admins.
- **Theme presets and gradients.** **Settings → Appearance** now has 14 presets (flat colours and gradients, two in
  dark mode), editing of all six colours, an optional gradient (start, middle, end, angle) for primary buttons, the
  store mark and banners, density, corners from 0 to 20 px, and a live preview. Text on the gradient is checked for
  contrast along its whole length.
- `kofra apply-update --package FILE` installs a local Kofra `.deb` the same way as an update from the store (as root).

### Changed

- Withdrawing a release needs the **Withdraw releases** responsibility (admins have it).
- `POST /api/v1/releases/:id/approve` takes an optional `{ comment }` and returns the step reached.

### Fixed

- **Updating from the store could hang on Debian and Ubuntu, with the store stopped.** When a release changed the
  `kofra.env` template, dpkg stopped to ask whether to keep the server's `kofra.env`, which the package had changed
  itself by writing the setup token into it, and nothing could answer. Now:
  - `/etc/kofra/kofra.env` is no longer a dpkg conffile. It's made from a template on first install and never
    changed again; the newest template is at `/usr/share/kofra/kofra.env`. This also covers servers whose updater
    is still 0.3.0's.
  - The setup token lives in `/var/lib/kofra/setup-token` (owner `kofra`, mode 600) and is deleted once setup is
    done. Upgrading moves an existing token there.
  - The updater runs dpkg with `--force-confdef --force-confold`, nothing on its input and a 10-minute limit. If dpkg
    fails or hangs, it repairs with `dpkg --configure -a` and starts the store again.
  - The update strip shows each stage (downloading, verifying, installing, configuring, restarting) and, when an
    update fails, the installer's last lines.
- A server already stuck at that question needs one manual fix; see "If an update from the store doesn't finish" in
  the upgrade guide.

## 0.3.0

Directory sign-in for Active Directory without a service account. No database migrations; going back to 0.2.1 is safe.

### Before you upgrade

- Directories set up in search mode (the default, and the only mode before) keep working as they are.
- With directory sign-in on, a password that doesn't match a local account is now also tried against the directory.
  If the directory accepts it and has the same email, that local account becomes a directory account (as already
  happened when someone signed in with their directory user name). Local accounts whose password does match, such
  as the break-glass admin, are unaffected.
- The settings console checks the directory address more strictly: `ldap://host[:port]` or `ldaps://host[:port]`,
  with no path.

### Added

- Directory sign-in without a service account (`KOFRA_LDAP_MODE=direct`): Kofra binds as the person, using
  `KOFRA_LDAP_BIND_TEMPLATE` (such as `{{username}}@corp.example.com`, `CORP\{{username}}` or a DN), then reads
  their entry on that connection. No directory password is stored. People can type `jdoe`, `jdoe@corp.example.com`
  or `CORP\jdoe`. `KOFRA_LDAP_DEFAULT_DOMAIN` fills in the domain for `{{upn}}`.
- An **Active Directory preset** in Admin → Server → Directory sign-in, and a **Test username** and **Test
  password** there: the test signs the person in for real without creating an account, and shows the email, name,
  groups and role they would get. The test password is never saved or logged.
- `KOFRA_LDAP_STARTTLS` to encrypt `ldap://` connections, and `KOFRA_LDAP_CA_FILE` to trust a company CA.
- Nested Active Directory groups count for the admin and publisher groups.

### Changed

- `KOFRA_LDAP_BASE_DN` may be empty: Kofra reads the directory's `defaultNamingContext`. A search base on another
  domain (a referral) is explained, with the naming contexts the server does hold.
- Active Directory's reasons for a refused sign-in (wrong password, locked, expired, disabled…) are logged. People
  whose account is locked or whose password has expired are told so; everyone else still sees "Wrong username or
  password". Search mode works as before.
- `jdoe`, `jdoe@domain` and `DOMAIN\jdoe` share one count of failed sign-ins.

## 0.2.1

The first published release with everything in 0.2.0 below. The 0.2.0 tag only produced the Docker image: its Kofra Desktop
build for Windows failed a test, so no installers were published for it. If you're upgrading from 0.1.0, read
"Before you upgrade" under 0.2.0.

### Fixed

- Kofra Desktop looked for VS Code with the path style of the machine running the code rather than the system it
  targets. Real installs weren't affected, but its tests failed on Windows.
- The release workflow no longer cancels the other Kofra Desktop builds when one fails, and retries `npm ci` once
  when a download times out.

### Planned

- Kofra Desktop rebuilt in Rust (Tauri). See the roadmap.

## 0.2.0

### Before you upgrade

- **Back up the data folder (or your PostgreSQL database) first.** This release adds ten database migrations
  (`0004` to `0013`). They run on their own at start-up, but only go forward: going back to 0.1.0 needs the backup.
- **Proxy trust changed.** Kofra now believes `X-Forwarded-For` and `X-Forwarded-Proto` only from proxies on the
  same machine or a private network (`KOFRA_TRUST_PROXY=loopback,linklocal,uniquelocal`). If your reverse proxy reaches
  Kofra from a public address, set `KOFRA_TRUST_PROXY` to that address. Otherwise sign-in limits and HTTPS detection see the proxy instead of visitors.
- **Sign-in is required when LDAP / Active Directory or single sign-on is connected.** Browsing without an account is turned off for those stores.
- Sign-in limits now also apply per account: about 50 failed attempts in 15 minutes lock that account for 15 minutes, whatever addresses they come from.

### New

- **Settings console** at first run and under Admin → Server for the server's main settings: address, database, email, sign-in and storage, with connection tests and a restart button.
- **Serve the store under a path** such as `https://example.com/store` (`KOFRA_BASE_PATH`, or the path of `KOFRA_PUBLIC_URL`), as well as on its own subdomain.
- **Kofra for VS Code**: browse, install and update the store's extensions from the sidebar, with extension pages (README, changelog, versions). Sign in with your store account (password or LDAP) or in the browser (single sign-on). There's no API token to copy.
- **Single sign-on** with OpenID Connect.
- **Teams and private apps**, and **access requests** for apps that need approval.
- **Package repositories** served by the store: a pip index, APT and RPM repositories, and a VS Code extension gallery for VSCodium and other open-source builds.
- **S3-compatible file storage** as an option.
- **Password reset** by email, and changing your own password.
- **Developer access requests**, **announcements**, **email** (SMTP) and in-store **update notices**.
- Telemetry: release health per version, email alerts for new issues, a retention setting, and .NET and C++ SDKs.
- Store logo upload, light and dark theme switch.
- Moving from the built-in database to PostgreSQL happens on its own when `DATABASE_URL` is set.
- Kofra Desktop for Windows, Linux and macOS is built with each release, and installs `.vsix` files.

### Fixed

- Switching pages no longer feels like a full reload.
- Several security fixes: forwarded addresses can no longer be faked to get around sign-in limits, and saved
  LDAP, OIDC and S3 secrets are no longer sent to a changed server address unless they are entered again.
  Every response also has `X-Content-Type-Options: nosniff`, and the login page no longer redirects off-site through `next=/\…`.
- Extension tiles in VS Code showed grey instead of their colours.

## 0.1.0

First release: the store, publishing from CI or the browser, the server as `.deb` and `.msi`, and directory (LDAP) sign-in.
