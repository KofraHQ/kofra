#!/usr/bin/env bash
# Uploads a release to a Kofra store. Used by the GitHub Action and usable from any CI:
#   KOFRA_SERVER=https://apps.example.com KOFRA_TOKEN=kfr_... \
#   KOFRA_APP=my-app KOFRA_VERSION=1.2.3 KOFRA_FILES="dist/*.msi dist/*.deb" ./publish.sh
# Optional: KOFRA_CHANNEL (stable), KOFRA_NOTES or KOFRA_NOTES_FILE, KOFRA_OS / KOFRA_ARCH
# (override detection for every file), KOFRA_SBOM (a CycloneDX or SPDX JSON file), KOFRA_SOURCE (ci).
set -euo pipefail
: "${KOFRA_SERVER:?set the store address}" "${KOFRA_TOKEN:?set an API token}" "${KOFRA_APP:?set the app short name}" "${KOFRA_VERSION:?set the version}" "${KOFRA_FILES:?set the files to upload}"
version="${KOFRA_VERSION#v}"
version="${version#refs/tags/}"
version="${version#v}"

shopt -s nullglob globstar
files=()
while IFS= read -r pattern; do
  for p in $pattern; do
    for f in $p; do [ -f "$f" ] && files+=("$f"); done
  done
done <<< "$(printf '%s\n' "$KOFRA_FILES" | tr ',' '\n')"
if [ ${#files[@]} -eq 0 ]; then echo "::error::No files match: $KOFRA_FILES" >&2; exit 1; fi

notes="${KOFRA_NOTES:-}"
if [ -n "${KOFRA_NOTES_FILE:-}" ]; then notes="$(cat "$KOFRA_NOTES_FILE")"; fi

args=(-F "version=$version" -F "channel=${KOFRA_CHANNEL:-stable}" -F "source=${KOFRA_SOURCE:-ci}" --form-string "notes=$notes")
# Staged rollout (optional): KOFRA_ROLLOUT_PERCENT (0-100) and KOFRA_ROLLOUT_TEAMS (team names, comma separated).
[ -n "${KOFRA_ROLLOUT_PERCENT:-}" ] && args+=(--form-string "rolloutPercent=$KOFRA_ROLLOUT_PERCENT")
[ -n "${KOFRA_ROLLOUT_TEAMS:-}" ] && args+=(--form-string "rolloutTeams=$KOFRA_ROLLOUT_TEAMS")
[ -n "${KOFRA_OS:-}" ] && args+=(-F "os=$KOFRA_OS")
[ -n "${KOFRA_ARCH:-}" ] && args+=(-F "arch=$KOFRA_ARCH")
if [ -n "${KOFRA_SBOM:-}" ]; then
  if [ ! -f "$KOFRA_SBOM" ]; then echo "::error::SBOM file not found: $KOFRA_SBOM" >&2; exit 1; fi
  echo "Attaching SBOM $(basename "$KOFRA_SBOM")"
  args+=(-F "sbom=@$KOFRA_SBOM;filename=$(basename "$KOFRA_SBOM");type=application/json")
fi
for f in "${files[@]}"; do
  echo "Uploading $(basename "$f") ($(du -h "$f" | cut -f1))"
  args+=(-F "files=@$f;filename=$(basename "$f")")
done

response="$(mktemp)"
status="$(curl -sS -o "$response" -w '%{http_code}' --retry 2 --retry-connrefused \
  -H "Authorization: Bearer $KOFRA_TOKEN" "${args[@]}" \
  "${KOFRA_SERVER%/}/api/v1/apps/${KOFRA_APP}/releases")"

if [ "$status" != "201" ]; then
  echo "::error::Kofra rejected the release (HTTP $status): $(cat "$response")" >&2
  exit 1
fi
state="$(sed -n 's/.*"state":"\([a-z_]*\)".*/\1/p' "$response")"
id="$(sed -n 's/.*"id":"\([0-9a-f-]*\)".*/\1/p' "$response")"
url="${KOFRA_SERVER%/}/apps/${KOFRA_APP}"
echo "Kofra: ${KOFRA_APP} ${version} is ${state/in_review/waiting for review} — $url"
if [ -n "${GITHUB_OUTPUT:-}" ]; then
  { echo "state=$state"; echo "release-id=$id"; echo "url=$url"; } >> "$GITHUB_OUTPUT"
fi
