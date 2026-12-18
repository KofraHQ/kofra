# Releasing Kofra

Releases are built by GitHub Actions from a version tag.

```bash
git tag v0.2.0
git push origin v0.2.0
```

The [release workflow](https://github.com/vineetjk/kofra/blob/main/.github/workflows/release.yml):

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
   `ghcr.io/vineetjk/kofra:<version>` and `:latest`;
8. creates the GitHub Release with every file, the scan's reports as `kofra-<version>-security-reports.zip`
   and `SHA256SUMS` (plus `SHA256SUMS.asc` when a GPG key is configured).

To try the build without releasing, run the workflow by hand (**Actions → release → Run
workflow**) with a version such as `0.2.0-test`. It builds and uploads the files as workflow
artifacts but doesn't publish a release or an image.

## Security scan

[`security.yml`](https://github.com/vineetjk/kofra/blob/main/.github/workflows/security.yml) runs before
every release, every Monday, and by hand from **Actions → security**. Each part fails on its own, and any
failure stops the release:

| Scan | What stops a release |
| --- | --- |
| gitleaks, over the whole Git history | Any secret it recognises. Made-up values in tests are listed in `.gitleaks.toml` |
| `npm audit` of the packages that ship (not dev tools) | A High or Critical vulnerability that has a fix |
| `cargo audit` of Kofra Desktop's crates | Any known vulnerability (warnings about unmaintained crates don't stop it) |
| Grype on the Docker image | A High or Critical vulnerability that has a fix |
| CodeQL alerts on `main` ([`codeql.yml`](https://github.com/vineetjk/kofra/blob/main/.github/workflows/codeql.yml)) | An open High or Critical alert. Fix it, or dismiss it with a reason under **Security → Code scanning** |

The gitleaks and image results also show under **Security → Code scanning**.

## Checks on pull requests

[`ci.yml`](https://github.com/vineetjk/kofra/blob/main/.github/workflows/ci.yml) runs the tests, the code
checks, the docs build and, when Kofra Desktop changed, `cargo fmt`, Clippy and its tests. Its last job,
**All checks passed**, is the one to require in the branch rule on `main`. CodeQL and
[dependency review](https://github.com/vineetjk/kofra/blob/main/.github/workflows/dependency-review.yml)
also run on every pull request. Dependabot opens weekly update pull requests; a maintainer reviews and
merges each one, as for any outside change.

## Code signing

Kofra Desktop is built unsigned for now: signing for its Windows and macOS installers is still to be
added to the release workflow. Windows SmartScreen and macOS Gatekeeper ask people to confirm the first
time; [Kofra Desktop](/use/desktop) says how.

| Secret | What it is |
| --- | --- |
| `GPG_PRIVATE_KEY`, `GPG_PASSPHRASE` | Optional. Signs `SHA256SUMS`, so people can check the checksum list itself |

Add it under **Settings → Secrets and variables → Actions**.

## Documentation

The [docs workflow](https://github.com/vineetjk/kofra/blob/main/.github/workflows/docs.yml)
publishes this site to GitHub Pages whenever `docs/` changes on `main`.
