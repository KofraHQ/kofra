# Publish from CI

Publishing from your pipeline means every tagged build lands in the store without anyone
uploading files by hand. You need an [API token](./tokens) and the app's short name. Create the
app once in the browser first (see [Publish from the browser](./)).

## GitHub Actions

1. In Kofra, open **Account → API tokens** and create a token.
2. In your GitHub repository, add it as the secret `KOFRA_TOKEN`
   (**Settings → Secrets and variables → Actions**).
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

### Inputs

| Input | Required | Meaning |
| --- | --- | --- |
| `server` | yes | Store address |
| `token` | yes | API token with the publish scope |
| `app` | yes | The app's short name |
| `version` | yes | Version. A leading `v` or `refs/tags/` is removed |
| `files` | yes | Globs separated by spaces, commas or new lines |
| `channel` | | `stable` (default), `beta`, `nightly` |
| `notes` | | What's new |
| `notes-file` | | Read what's new from a file instead |
| `rollout-percent` | | Give the version to this share of people first (0–100). See [Staged rollouts](./rollouts) |
| `rollout-teams` | | Teams that get the version first, by name, comma separated |
| `os` | | Platform for every file, when names don't show it: `windows`, `linux`, `macos`, `android`, `ios`, `firmware`, `any` |
| `arch` | | CPU for every file: `x64`, `arm64`, `x86`, `armv7`, `universal`, `any` |
| `sbom` | | The build's [SBOM](./sbom) (CycloneDX or SPDX JSON). Without one, Kofra lists what your lock files name |

### Outputs

| Output | Meaning |
| --- | --- |
| `state` | `published`, or `in_review` when the store requires approval |
| `release-id` | ID of the new release |
| `url` | The app's page in the store |

### A complete workflow

This builds an MSI on Windows and a `.deb` on Linux whenever a version tag is pushed, then
publishes both as one release:

<<< ../examples/publish-msi-and-deb.yml{yaml}

### Pinning the Action

`@main` follows the latest Action. To pin it, use a release tag or a commit SHA, for example
`vineetjk/kofra/integrations/github-action@v0.1.0`.

## Any CI: the publish script

The Action wraps
[`publish.sh`](https://github.com/vineetjk/kofra/blob/main/integrations/github-action/publish.sh),
which needs only bash and curl, so it runs in any CI:

```bash
curl -fsSLo publish.sh https://raw.githubusercontent.com/vineetjk/kofra/main/integrations/github-action/publish.sh
KOFRA_SERVER=https://apps.example.com \
KOFRA_TOKEN="$KOFRA_TOKEN" \
KOFRA_APP=my-tool \
KOFRA_VERSION=1.4.0 \
KOFRA_FILES="dist/*.msi dist/*.deb" \
KOFRA_NOTES="Faster start-up" \
bash publish.sh
```

| Variable | Same as input |
| --- | --- |
| `KOFRA_SERVER`, `KOFRA_TOKEN`, `KOFRA_APP`, `KOFRA_VERSION`, `KOFRA_FILES` | required |
| `KOFRA_CHANNEL`, `KOFRA_NOTES`, `KOFRA_NOTES_FILE`, `KOFRA_OS`, `KOFRA_ARCH`, `KOFRA_SBOM` | optional |

### GitLab CI

```yaml
publish:
  stage: deploy
  image: alpine:3.20
  rules:
    - if: $CI_COMMIT_TAG
  script:
    - apk add --no-cache bash curl
    - wget -qO publish.sh https://raw.githubusercontent.com/vineetjk/kofra/main/integrations/github-action/publish.sh
    - KOFRA_SERVER=$KOFRA_SERVER KOFRA_TOKEN=$KOFRA_TOKEN KOFRA_APP=my-tool
      KOFRA_VERSION=$CI_COMMIT_TAG KOFRA_FILES="dist/*" bash publish.sh
```

Store `KOFRA_TOKEN` as a masked CI/CD variable.

### Jenkins

```groovy
stage('Publish') {
  when { buildingTag() }
  steps {
    withCredentials([string(credentialsId: 'kofra-token', variable: 'KOFRA_TOKEN')]) {
      sh '''
        curl -fsSLo publish.sh https://raw.githubusercontent.com/vineetjk/kofra/main/integrations/github-action/publish.sh
        KOFRA_SERVER=https://apps.example.com KOFRA_APP=my-tool \
        KOFRA_VERSION="$TAG_NAME" KOFRA_FILES="dist/*" bash publish.sh
      '''
    }
  }
}
```

### Azure DevOps

```yaml
- task: Bash@3
  condition: startsWith(variables['Build.SourceBranch'], 'refs/tags/')
  env:
    KOFRA_TOKEN: $(KofraToken)
  inputs:
    targetType: inline
    script: |
      curl -fsSLo publish.sh https://raw.githubusercontent.com/vineetjk/kofra/main/integrations/github-action/publish.sh
      KOFRA_SERVER=https://apps.example.com KOFRA_APP=my-tool \
      KOFRA_VERSION="$(Build.SourceBranchName)" KOFRA_FILES="dist/*" bash publish.sh
```

## Plain curl

The script is a thin wrapper around one request. Send the text fields **before** the files:

```bash
curl --fail-with-body \
  -H "Authorization: Bearer $KOFRA_TOKEN" \
  -F version=1.4.0 \
  -F channel=stable \
  -F "notes=Faster start-up" \
  -F "files=@dist/my-tool-1.4.0-x64.msi" \
  -F "files=@dist/my-tool_1.4.0_amd64.deb" \
  https://apps.example.com/api/v1/apps/my-tool/releases
```

```json
{ "id": "0c4b…", "version": "1.4.0", "state": "published" }
```

To set one file's platform, add `-F "os:my-tool.zip=windows" -F "arch:my-tool.zip=x64"` before
that file.

## Errors

| Status | Meaning |
| --- | --- |
| 401 | The token is missing, wrong, revoked or expired |
| 403 | The token's owner can't publish this app (not the owner or an admin) |
| 404 | No app with that short name. Create it in the browser first |
| 409 | That version already exists. Versions can't be replaced |
| 413 | A file is larger than the store allows |

Errors come back as JSON with a `title` explaining the problem; `--fail-with-body` prints it.
