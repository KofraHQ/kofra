#!/bin/sh
# Installs the latest Kofra Desktop on macOS from the GitHub release.
#
#   curl -fsSL https://vineetjk.github.io/kofra/install-macos.sh | sh
#
# It downloads the .dmg and the release's SHA256SUMS, checks the .dmg against it, copies
# "Kofra Desktop.app" to /Applications (replacing an older copy) and clears the quarantine flag, so
# macOS doesn't stop the first launch. Nothing else on the Mac is changed.
set -eu

REPO="vineetjk/kofra"
APP="Kofra Desktop.app"
DEST="/Applications"

say() { printf '%s\n' "$*"; }
fail() { printf 'Error: %s\n' "$*" >&2; exit 1; }

[ "$(uname -s)" = "Darwin" ] || fail "this script is for macOS."
command -v curl >/dev/null || fail "curl is needed."

say "Finding the latest Kofra release..."
tag=$(curl -fsSL "https://api.github.com/repos/$REPO/releases/latest" \
  | sed -n 's/.*"tag_name": *"\([^"]*\)".*/\1/p' | head -n 1)
[ -n "$tag" ] || fail "couldn't read the latest release from GitHub."
version=${tag#v}
dmg="kofra-desktop-$version-mac-universal.dmg"
base="https://github.com/$REPO/releases/download/$tag"

work=$(mktemp -d)
mnt=""
cleanup() {
  if [ -n "$mnt" ]; then hdiutil detach "$mnt" -quiet 2>/dev/null || true; fi
  rm -rf "$work"
}
trap cleanup EXIT

say "Downloading $dmg..."
curl -fL --progress-bar -o "$work/$dmg" "$base/$dmg"
curl -fsSL -o "$work/SHA256SUMS" "$base/SHA256SUMS"

say "Checking its SHA-256 against the release's SHA256SUMS..."
want=$(awk -v f="$dmg" '$2 == f || $2 == "*" f { print $1 }' "$work/SHA256SUMS")
got=$(shasum -a 256 "$work/$dmg" | awk '{ print $1 }')
[ -n "$want" ] || fail "$dmg isn't listed in SHA256SUMS."
[ "$want" = "$got" ] || fail "the download doesn't match SHA256SUMS. Nothing was installed."
say "Checksum matches: $got"

say "Opening the disk image..."
mnt="$work/mnt"
mkdir "$mnt"
hdiutil attach "$work/$dmg" -nobrowse -readonly -mountpoint "$mnt" -quiet
[ -d "$mnt/$APP" ] || fail "the disk image doesn't contain $APP."

SUDO=""
[ -w "$DEST" ] || SUDO="sudo"
if [ -d "$DEST/$APP" ]; then
  say "Replacing the copy in $DEST..."
  $SUDO rm -rf "/Applications/Kofra Desktop.app"
else
  say "Copying $APP to $DEST..."
fi
$SUDO ditto "$mnt/$APP" "$DEST/$APP"

say "Clearing the quarantine flag, so macOS doesn't block the first launch..."
$SUDO xattr -dr com.apple.quarantine "$DEST/$APP" 2>/dev/null || true

say ""
say "Kofra Desktop $version is installed in $DEST."
say "Open it from Applications, or run: open -a \"Kofra Desktop\""
