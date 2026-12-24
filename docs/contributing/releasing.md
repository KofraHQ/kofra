# Releasing Kofra

Releases are built by GitHub Actions from a version tag. Work lands on `dev`, a release pull request brings it into
`main` each week, and merging it tags the release. Every night a dev pre-release is built from `dev`. The steps are in
[RELEASING.md](https://github.com/kofrahq/kofra/blob/main/RELEASING.md).

The [release workflow](https://github.com/kofrahq/kofra/blob/main/.github/workflows/release.yml):

1. runs the [security scan](#security-scan), and stops before anything is published if it finds
   something serious;
2. runs the type checks and the full test suite, including LDAP against OpenLDAP;
3. builds the self-contained server bundle;
4. builds `kofra_<version>_amd64.deb` and `_arm64.deb`, installs the amd64 one and checks that
   the service starts and asks for setup;
5. builds `kofra-<version>-x64.msi` with WiX, installs it on Windows and checks the service and
   the setup link;
6. builds Kofra Desktop (Rust) for Windows (x64 and ARM64), Linux and macOS;
7. builds and pushes the container image for amd64 and arm64 to
   `ghcr.io/kofrahq/kofra:<version>` and `:latest`;
8. builds the SMB add-on image, scans it with Grype, and pushes it to `ghcr.io/kofrahq/kofra:<version>-smb` and `:smb`.
   A finding in it holds back only the add-on image, never the release;
9. creates the GitHub Release with every file, the scan's reports as `kofra-<version>-security-reports.zip`
   and `SHA256SUMS` (plus `SHA256SUMS.asc` when a GPG key is configured).

To try the build without releasing, run the workflow by hand (**Actions → release → Run
workflow**) with a version such as `0.2.0-test`. It builds and uploads the files as workflow
artifacts but doesn't publish a release or an image.

## Security scan

[`security.yml`](https://github.com/kofrahq/kofra/blob/main/.github/workflows/security.yml) runs before
every release, every Monday, and by hand from **Actions → security**. Each part fails on its own, and any
failure stops the release:

| Scan | What stops a release |
| --- | --- |
| gitleaks, over the whole Git history | Any secret it recognises. Made-up values in tests are listed in `.gitleaks.toml` |
| `npm audit` of the packages that ship (not dev tools) | A High or Critical vulnerability that has a fix |
| `cargo audit` of Kofra Desktop's crates | Any known vulnerability (warnings about unmaintained crates don't stop it) |
| Grype on the Docker image | A High or Critical vulnerability that has a fix |
| CodeQL alerts on `main` ([`codeql.yml`](https://github.com/kofrahq/kofra/blob/main/.github/workflows/codeql.yml)) | An open High or Critical alert. Fix it, or dismiss it with a reason under **Security → Code scanning** |

The gitleaks and image results also show under **Security → Code scanning**.

## Checks on pull requests

[`ci.yml`](https://github.com/kofrahq/kofra/blob/main/.github/workflows/ci.yml) runs the tests, the code
checks, the docs build and, when Kofra Desktop changed, `cargo fmt`, Clippy and its tests. Its last job,
**All checks passed**, is the one to require in the branch rules on `main` and `dev`. CodeQL and
[dependency review](https://github.com/kofrahq/kofra/blob/main/.github/workflows/dependency-review.yml)
also run on every pull request. Dependabot opens weekly update pull requests; a maintainer reviews and
merges each one, as for any outside change.

## Kofra Desktop updates

Kofra Desktop installs an update only when it is signed with the project's update key. Make the key
pair once, on your own computer, and keep the private key out of the repository:

```sh
cargo install tauri-cli --version "^2" --locked
cargo tauri signer generate -w ~/.tauri/kofra-desktop.key
```

It asks for a password and writes `kofra-desktop.key` (private) and `kofra-desktop.key.pub` (public).
Keep a backup of both and the password: a lost key means installed copies can't take updates any more.

| Name | Kind | What to put in it |
| --- | --- | --- |
| `TAURI_SIGNING_PRIVATE_KEY` | Secret | The contents of `kofra-desktop.key` |
| `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` | Secret | Its password |
| `KOFRA_UPDATER_PUBKEY` | Variable | The contents of `kofra-desktop.key.pub`. It is compiled into the app |

With all three set, the release build signs each installer, adds a `.sig` file next to it, and
attaches `latest.json`, the list stores read. Without them Kofra Desktop is built as before and
doesn't update itself.

## WinGet

Kofra Desktop is published to WinGet as `Kofra.KofraDesktop`. The first version goes in by hand:

1. Fork [microsoft/winget-pkgs](https://github.com/microsoft/winget-pkgs) to your account.
2. Download the release's `SHA256SUMS` and run
   `node scripts/winget-manifest.mjs 0.6.0 SHA256SUMS out`.
3. Check the three files in `out/manifests/k/Kofra/KofraDesktop/0.6.0/`, for example with
   `winget validate`, and open a pull request with them to microsoft/winget-pkgs.

After it is merged, every final release sends the new version by itself. That needs a classic personal
access token with the `public_repo` scope from the account that owns the fork, stored as the
`WINGET_TOKEN` secret. Release candidates are not sent.

## Homebrew

Kofra Desktop's cask lives in [vineetjk/homebrew-tap](https://github.com/vineetjk/homebrew-tap)
(`brew install vineetjk/tap/kofra-desktop`). After each final release, the `homebrew` job sets the cask's version
and the `.dmg`'s SHA-256 from the release's `SHA256SUMS` and pushes it to the tap. That needs a fine-grained personal
access token limited to the tap repository with **Contents: Read and write**, stored as the `HOMEBREW_TAP_TOKEN`
secret. Without it the job is skipped with a notice. Release candidates are not sent.

## Code signing

Kofra Desktop's installers are not code-signed yet. Windows SmartScreen and macOS Gatekeeper ask people
to confirm the first time; [Kofra Desktop](/use/desktop) says how. This is separate from update
signing above, which works without a certificate.

- **Windows:** [SignPath Foundation](https://signpath.org) signs open source projects for free once it
  approves them. The release workflow marks where its signing step goes.
- **macOS:** signing and notarisation need a paid Apple Developer Program membership.

| Secret | What it is |
| --- | --- |
| `GPG_PRIVATE_KEY`, `GPG_PASSPHRASE` | Optional. Signs `SHA256SUMS`, so people can check the checksum list itself |

Add secrets under **Settings → Secrets and variables → Actions → Secrets**, and variables under the
**Variables** tab next to it.

## Documentation

The [docs workflow](https://github.com/kofrahq/kofra/blob/main/.github/workflows/docs.yml)
publishes this site to GitHub Pages whenever `docs/` changes on `main`.
