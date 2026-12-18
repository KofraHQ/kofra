# Releasing Kofra

One version number covers everything built from this repository: the server (`.deb`, `.msi`, Docker image),
Kofra Desktop and the VS Code extension. A release is a `vX.Y.Z` tag on `main`. Pushing the tag runs
`.github/workflows/release.yml`, which tests, builds, and publishes the GitHub release.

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

## When to release

- **Patch:** as soon as a fix for a real problem is on `main`. For a security fix, release the same day.
- **Minor:** when a set of features is finished, documented and tested together. Roughly monthly; don't hold a finished feature back for a date.
- **Not** while CI on `main` is failing, or with features that are only half done. Unfinished work stays on a branch.

## Steps

1. Make sure `main` is green in CI (the `ci` and `docs` workflows).
2. Write the release notes in `CHANGELOG.md` under `## X.Y.Z`. Lead with what admins must know before upgrading.
3. Run `node scripts/release.mjs X.Y.Z`. It sets the version in every `package.json`, in `package-lock.json`, in Kofra Desktop's
   `Cargo.toml`, `Cargo.lock` and `tauri.conf.json`, and in the extension's changelog.
4. Commit it as `release: X.Y.Z`, push `main` and wait for CI to pass.
5. Tag and push the tag:
   ```sh
   git tag -a vX.Y.Z -m "Kofra X.Y.Z"
   git push origin vX.Y.Z
   ```
6. Watch the `release` workflow. It refuses to build if the tag and the `package.json` version disagree, and publishes
   nothing while its security scan finds something serious (see `docs/contributing/releasing.md`).
7. Check the GitHub release: the installers, the `.vsix`, the security reports, `SHA256SUMS`, and the Docker image
   `ghcr.io/vineetjk/kofra:X.Y.Z`.

## Signing and publishing secrets

Without these the release still happens, unsigned and not published to the marketplaces. The workflow says which were missing.
Kofra Desktop's installers are unsigned for now; signing them is on the roadmap.

| Secret | For |
| --- | --- |
| `GPG_PRIVATE_KEY`, `GPG_PASSPHRASE` | Signing `SHA256SUMS` |
| `OVSX_PAT` | Publishing the extension to Open VSX (the Visual Studio Marketplace uses trusted publishing, so it needs no secret) |
