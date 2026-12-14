# Releasing Kofra

Releases are built by GitHub Actions from a version tag.

```bash
git tag v0.2.0
git push origin v0.2.0
```

The [release workflow](https://github.com/vineetjk/kofra/blob/main/.github/workflows/release.yml):

1. runs the type checks and the full test suite, including LDAP against OpenLDAP;
2. builds the self-contained server bundle;
3. builds `kofra_<version>_amd64.deb` and `_arm64.deb`, installs the amd64 one and checks that
   the service starts and asks for setup;
4. builds `kofra-<version>-x64.msi` with WiX, installs it on Windows and checks the service and
   the setup link;
5. builds Kofra Desktop for Windows, Linux and macOS;
6. builds and pushes the container image for amd64 and arm64 to
   `ghcr.io/vineetjk/kofra:<version>` and `:latest`;
7. creates the GitHub Release with every file and `SHA256SUMS` (plus `SHA256SUMS.asc` when a GPG
   key is configured).

To try the build without releasing, run the workflow by hand (**Actions → release → Run
workflow**) with a version such as `0.2.0-test`. It builds and uploads the files as workflow
artifacts but doesn't publish a release or an image.

## Code signing

Kofra Desktop is signed when the repository has the secrets below, and built unsigned when it
doesn't. The workflow says which in a notice on each job. If only some secrets of a group are set,
the build fails rather than shipping unsigned by accident. When signing is on, the job also checks
the result: Authenticode status on Windows, `codesign`, Gatekeeper and the notarisation ticket on
macOS.

| Secret | What it is |
| --- | --- |
| `WIN_CSC_LINK`, `WIN_CSC_KEY_PASSWORD` | Windows code-signing certificate as a `.pfx`, base64 encoded (or a URL to it), and its password |
| `MAC_CSC_LINK`, `MAC_CSC_KEY_PASSWORD` | "Developer ID Application" certificate as a `.p12`, base64 encoded, and its password |
| `APPLE_ID`, `APPLE_APP_SPECIFIC_PASSWORD`, `APPLE_TEAM_ID` | Used to notarise the macOS build with Apple |
| `GPG_PRIVATE_KEY`, `GPG_PASSPHRASE` | Optional. Signs `SHA256SUMS`, so people can check the checksum list itself |

Add them under **Settings → Secrets and variables → Actions**. Certificates are bought from a
certificate authority (Windows) and the Apple Developer Program (macOS); Kofra doesn't ship any.
Not covered yet: the Linux packages and the server's `.msi`, which are still unsigned. Windows
certificates issued since 2023 often must live on a hardware token or a cloud signing service, which
can't be exported to a `.pfx`; if yours is one of those, the Windows step needs changing to call
that service.

## Documentation

The [docs workflow](https://github.com/vineetjk/kofra/blob/main/.github/workflows/docs.yml)
publishes this site to GitHub Pages whenever `docs/` changes on `main`.
