# Publishing apps to Kofra

You need the **Publisher** or **Admin** role. Ask a store admin if you don't see
**Publish an app** in the sidebar.

## From the browser

1. **Publish an app** — enter the name, short name (used in links and by CI; it can't be
   changed later), type, one-line summary, description, category and an optional link to docs.
2. On the app's **Manage** page, under **New release**:
   - enter the version (for example `1.4.0`) and channel (stable, beta or nightly),
   - write what's new,
   - drop in one file per platform. Kofra shows the platform and CPU it detected for each file;
     change them if needed,
   - choose **Upload release**.
3. Add **screenshots** (PNG, JPEG or WebP, up to 10 MB each; the first one leads the gallery)
   and an **icon** (square, at least 256×256).

Depending on the store's settings, the release is live immediately or waits in the admin's
review queue. You'll see "In review", "Live" or "Rejected" (with the admin's reason) next to
each version.

Published versions are permanent: you can't replace the files of a version. Fix a problem by
publishing a new version; an admin can withdraw a bad one.

## How platforms are detected

Visitors get the file that matches their device. Kofra works out each file's platform from its
name:

| File | Platform |
| --- | --- |
| `.msi` `.msix` `.appx` `.exe` | Windows |
| `.deb` `.rpm` `.AppImage` `.snap` `.flatpak` | Linux |
| `.dmg` `.pkg` | macOS |
| `.apk` `.aab` | Android |
| `.ipa` | iOS |
| `.bin` `.hex` `.img` `.elf` `.uf2` `.fw` `.dfu` | Firmware |
| `.whl` | From the wheel's platform tag (`win_amd64`, `manylinux…`, `macosx…`), else any |
| anything else (`.vsix`, `.zip`, …) | All platforms |

CPU comes from words in the name: `x64` / `amd64` / `x86_64`, `arm64` / `aarch64`, `armv7` /
`armhf`, `x86` / `i686`, `universal`. A name without one means any CPU.

Name files like `my-tool-1.4.0-x64.msi`, `my-tool_1.4.0_arm64.deb` and detection just works.
Otherwise set the platform per file in the browser, or with `os` / `arch` in CI.

## From GitHub Actions

1. In Kofra, open **Account → API tokens**, create a token and copy it.
2. In your GitHub repository, add it as the secret `KOFRA_TOKEN`.
3. Add a step after your build:

```yaml
- uses: vineetjk/kofra/integrations/github-action@main
  with:
    server: https://apps.example.com
    token: ${{ secrets.KOFRA_TOKEN }}
    app: my-tool
    version: ${{ github.ref_name }}     # v1.4.0 → 1.4.0
    files: |
      dist/*.msi
      dist/*.deb
    notes-file: CHANGELOG-latest.md     # or notes: "…"
```

| Input | Required | Meaning |
| --- | --- | --- |
| `server` | yes | Store address |
| `token` | yes | API token with the publish scope |
| `app` | yes | The app's short name |
| `version` | yes | Version; a leading `v` or `refs/tags/` is removed |
| `files` | yes | Globs separated by spaces, commas or new lines |
| `channel` | | `stable` (default), `beta`, `nightly`… |
| `notes` / `notes-file` | | What's new |
| `os` / `arch` | | Force the platform or CPU for every file |

Outputs: `state` (`published` or `in_review`), `release-id` and `url`.

[`docs/examples/publish-msi-and-deb.yml`](examples/publish-msi-and-deb.yml) is a complete
workflow that builds an MSI with WiX and a .deb with nFPM on every tag and publishes both as
one release.

## From other CI systems or scripts

The Action is a thin wrapper around
[`integrations/github-action/publish.sh`](../integrations/github-action/publish.sh), which
works anywhere with bash and curl:

```bash
KOFRA_SERVER=https://apps.example.com KOFRA_TOKEN=$KOFRA_TOKEN \
KOFRA_APP=my-tool KOFRA_VERSION=1.4.0 KOFRA_FILES="dist/*.msi dist/*.deb" \
./publish.sh
```

Or call the API directly (send the `version` field before the files):

```bash
curl --fail-with-body -H "Authorization: Bearer $KOFRA_TOKEN" \
  -F version=1.4.0 -F channel=stable -F "notes=Faster startup" \
  -F "files=@dist/my-tool-1.4.0-x64.msi" -F "files=@dist/my-tool_1.4.0_amd64.deb" \
  https://apps.example.com/api/v1/apps/my-tool/releases
```

**GitLab CI**

```yaml
publish:
  stage: deploy
  image: alpine:3.20
  rules: [{ if: $CI_COMMIT_TAG }]
  script:
    - apk add --no-cache bash curl
    - wget -qO publish.sh https://raw.githubusercontent.com/vineetjk/kofra/main/integrations/github-action/publish.sh
    - KOFRA_SERVER=$KOFRA_SERVER KOFRA_TOKEN=$KOFRA_TOKEN KOFRA_APP=my-tool KOFRA_VERSION=$CI_COMMIT_TAG KOFRA_FILES="dist/*" bash publish.sh
```

**Jenkins / Azure DevOps** — run the same script in a shell step with the token from your
credentials store.

## Tokens

- Tokens act as the person who created them, with the **publish** scope.
- They expire after 30, 90 or 365 days. Create one token per pipeline so you can revoke one
  without breaking others.
- The token is shown once. Kofra stores only a hash of it.
- Revoke a token on the **Account** page; it stops working immediately.
