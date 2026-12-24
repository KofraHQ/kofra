# Releasing Kofra

One version number covers everything built from this repository: the server (`.deb`, `.msi`, Docker image),
Kofra Desktop and the VS Code extension. A release is a `vX.Y.Z` tag on `main`. The tag runs
`.github/workflows/release.yml`, which tests, builds, and publishes the GitHub release.

## Branches

| Branch | What it's for |
| --- | --- |
| `dev` | Where all work lands: feature branches, Dependabot updates and fixes are pull requests to `dev`. It's the default branch |
| `main` | What's released. It changes only through a release pull request from `dev`, or a hotfix |
| `release/X.Y.Z` | Made by the release workflow each week, from `dev`, with the version set. Merged into `main` |
| `hotfix/...` | An urgent fix, from `main`, released on its own |

Every night a **dev release** is built from `dev` (`nightly.yml`), and every week a **release pull request** brings `dev`
into `main` (`release-pr.yml`). Merging that pull request makes the production release (`release-tag.yml`).

**Dev releases** are numbered after the next minor version and the date, for example `0.9.0-dev.20261225`. They're
GitHub pre-releases: stores and Kofra Desktop don't update to them, the Docker image moves `dev` (not `latest`), and
nothing goes to Homebrew, WinGet or the VS Code Marketplace. Nights without new commits on `dev` are skipped, and the newest
7 dev releases are kept. Their Windows installers carry `0.9.0`, since Windows only takes `x.y.z`: uninstall a dev build
before installing the production release with the same number.

## Version numbers

Kofra follows [Semantic Versioning](https://semver.org): `MAJOR.MINOR.PATCH`.

**Before 1.0 (now)**

| Bump | When | Examples |
| --- | --- | --- |
| Minor `0.x.0` | New features, a database migration, a changed default, or anything an admin should read before upgrading | VS Code sign-in, base path, new `KOFRA_TRUST_PROXY` default |
| Patch `0.x.y` | Fixes only. No migrations and no new settings, so going back to the previous patch is safe | A page that doesn't load, a wrong message, a security fix |

**From 1.0 on**

- **Major** when an upgrade needs a manual step or breaks something that worked: an API route or setting removed or renamed,
  a supported operating system or PostgreSQL version dropped, data that needs converting by hand.
- **Minor** for new features and additive, automatic migrations.
- **Patch** for fixes.

Database migrations only go forward. A release with one can't be rolled back by installing the older package, so it is never a patch.

**Release candidates** are `X.Y.Z-rc.N`, for example `0.3.0-rc.1`. They are marked as pre-releases on GitHub. They don't
move the Docker `latest` tag, and they are not published to the VS Code marketplaces (the marketplaces only take `x.y.z`,
and the final release needs that number). Use one before a minor or major release that changes migrations or sign-in.

## Hotfixes

For a fix that can't wait for Monday: branch `hotfix/...` from `main`, fix it, add the notes under a new `## X.Y.Z`
patch heading, run `node scripts/release.mjs X.Y.Z` on the branch, and open a pull request to `main`. Merging it tags
and releases it, and opens the pull request back to `dev`, as for any release.

## When to release

- **Weekly:** the release pull request each Monday carries whatever is finished on `dev`.
- **Security fixes:** the same day, as a hotfix.
- **Not** while CI on `dev` is failing, or with features that are only half done. Unfinished work stays on its feature
  branch until it's ready for `dev`, or sits behind a setting that's off.

## Steps

Through the week, each pull request to `dev` adds its notes to `CHANGELOG.md` under `## Unreleased`. Lead with what admins
must know before upgrading.

1. **Monday, 9 AM IST:** `release-pr.yml` opens the release pull request `release: X.Y.Z` from a `release/X.Y.Z` branch
   and assigns it to the maintainer, who gets GitHub's notification. It picks a minor version when `dev` adds a
   database migration or the notes have anything besides fixes, otherwise a patch version. It moves the Unreleased notes
   under `## X.Y.Z` and runs `node scripts/release.mjs X.Y.Z`, which sets the version in every `package.json`, in
   `package-lock.json`, in Kofra Desktop's `Cargo.toml`, `Cargo.lock` and `tauri.conf.json`, and in the extension's
   changelog. Run it by hand from **Actions → release-pr** for a release on another day.
2. Read the notes, fix them on the release branch if needed, and wait for the checks. To skip a week, close it.
3. Merge it. `release-tag.yml` tags `vX.Y.Z` on `main`, starts the release workflow, and opens a pull request that brings
   the release back to `dev`. Merge that one too.
4. Watch the `release` workflow. It refuses to build if the tag and the `package.json` version disagree, and publishes
   nothing while its security scan finds something serious (see `docs/contributing/releasing.md`).
7. Check the GitHub release: the installers, the `.vsix`, the security reports, `SHA256SUMS`, and the Docker image
   `ghcr.io/kofrahq/kofra:X.Y.Z`.

## Signing and publishing secrets

Without these the release still happens, unsigned and not published to the marketplaces. The workflow says which were missing.
Kofra Desktop's installers are unsigned for now; signing them is on the roadmap.

| Secret | For |
| --- | --- |
| `GPG_PRIVATE_KEY`, `GPG_PASSPHRASE` | Signing `SHA256SUMS` |
| `OVSX_PAT` | Publishing the extension to Open VSX (the Visual Studio Marketplace uses trusted publishing, so it needs no secret) |
