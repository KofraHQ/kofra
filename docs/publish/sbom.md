# SBOM

An SBOM (software bill of materials) lists the libraries and packages a version is built from, with
their versions and licences. Kofra keeps one for every version, shows it on the app page and lets
anyone who can see the version download it, so IT can check a version against a new advisory
without asking the developer.

## Where the SBOM comes from

| Source | When | What it lists |
| --- | --- | --- |
| **Your build** | You send a CycloneDX or SPDX JSON file with the release, or add it later | Everything your SBOM tool found. This is the complete list, so send one when you can |
| **Made by Kofra** | You send none | What the lock files in the source snapshot and the packages inside `.vsix` and `.zip` files name: `package-lock.json`, `npm-shrinkwrap.json`, `Cargo.lock`, `poetry.lock`, `requirements*.txt` (exact `==` pins), `go.mod`, and bundled `node_modules` |

A list Kofra made says so on the app page, and if it found no lock files it says that too. It can't see
inside compiled installers (`.msi`, `.exe`, `.deb`), so for those send the SBOM from your build.

Kofra reads **CycloneDX JSON** (any 1.x version) and **SPDX JSON** (2.x). CycloneDX XML and SPDX
tag-value aren't read yet; convert them to JSON first. The file can be up to 100 MB.

## Sending one from your build

### GitHub Actions with Syft

```yaml
- uses: anchore/sbom-action@v0
  with:
    path: .
    format: cyclonedx-json
    output-file: sbom.cdx.json
- uses: vineetjk/kofra/integrations/github-action@main
  with:
    server: https://apps.example.com
    token: ${{ secrets.KOFRA_TOKEN }}
    app: my-tool
    version: ${{ github.ref_name }}
    files: dist/*.msi
    sbom: sbom.cdx.json
```

### cdxgen

```bash
npx @cyclonedx/cdxgen -o sbom.cdx.json .
KOFRA_SBOM=sbom.cdx.json KOFRA_FILES="dist/*" … bash publish.sh
```

### From the browser

The **New release** form on the app's manage page has an optional **SBOM** field. To add or replace one
for a version that's already uploaded, use **Add** or **Replace** in the SBOM column of the releases
table. The newest SBOM of a version is the one shown; earlier ones stay in the audit log.

### With curl

```bash
# With the release
curl --fail-with-body -H "Authorization: Bearer $KOFRA_TOKEN" \
  -F version=1.4.0 -F "sbom=@sbom.cdx.json" -F "files=@dist/my-tool.msi" \
  https://apps.example.com/api/v1/apps/my-tool/releases

# Later
curl --fail-with-body -H "Authorization: Bearer $KOFRA_TOKEN" \
  -F "sbom=@sbom.cdx.json" \
  https://apps.example.com/api/v1/apps/my-tool/releases/1.4.0/sbom
```

An SBOM that can't be read stops the upload with the reason, and nothing is saved.

## For IT

- The app page shows the latest version's list under **What's inside**, with a search by name or
  licence, and a **Download SBOM** button. Each version under **Versions** has its own SBOM link.
- The download is the file as it was sent, or Kofra's CycloneDX 1.6 file, named
  `<app>-<version>.cdx.json` or `.spdx.json`, ready for Dependency-Track, Grype (`grype sbom:file.json`)
  or any other tool that reads SBOMs.
- `GET /api/v1/apps/:slug/releases/:version/sbom` downloads it with a token, so a script can collect
  every app's SBOM. See the [API reference](/reference/api#sboms).
- Who can see it: the same people who can see the version. Versions waiting for review are visible to
  the app's owners, reviewers and the people asked to approve them.
- Each SBOM saved is recorded in the audit log, with who sent it or that Kofra made it.
