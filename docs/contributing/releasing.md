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
7. creates the GitHub Release with every file and `SHA256SUMS`.

To try the build without releasing, run the workflow by hand (**Actions → release → Run
workflow**) with a version such as `0.2.0-test`. It builds and uploads the files as workflow
artifacts but doesn't publish a release or an image.

## Documentation

The [docs workflow](https://github.com/vineetjk/kofra/blob/main/.github/workflows/docs.yml)
publishes this site to GitHub Pages whenever `docs/` changes on `main`.
