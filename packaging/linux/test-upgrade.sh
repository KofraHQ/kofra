#!/usr/bin/env bash
# Upgrade test for the Debian package. Runs in CI on a throwaway Ubuntu machine: it needs root, systemd and dpkg,
# installs and purges the kofra package, and uses port 8080. Don't run it on a server you care about.
#
#   1. Install the published 0.3.0 package. Then kofra.env was a dpkg conffile, and its postinst wrote the setup
#      token into it, so dpkg counted the file as changed.
#   2. Edit kofra.env as an admin would.
#   3. Install this tree's package the way 0.3.0's updater does: dpkg -i, with stdin a pipe nobody answers.
#      It must finish with no prompt, keep the admin's file and move the token to /var/lib/kofra/setup-token.
#   4. Install a newer package whose kofra.env template changed, through `kofra apply-update --package`.
#   5. Purge, install fresh, finish setup: the token file is made, then deleted.
#
# Usage: sudo packaging/linux/test-upgrade.sh <node-dir>     (node-dir: an extracted official Node.js build)
set -euo pipefail
NODE_DIR="$(cd "${1:?node dir}" && pwd)"
HERE="$(cd "$(dirname "$0")" && pwd)"
OUT="$(mktemp -d)"
OLD=0.3.0
# The test builds must be newer than this tree's own version (which the installed server reports), or
# apply-update refuses them; versions far ahead keep that true for every release.
NEW=99.0.0
NEWER=99.0.1
ENV=/etc/kofra/kofra.env
TOKEN=/var/lib/kofra/setup-token
cp "$HERE/kofra.env" "$OUT/kofra.env.orig"
trap 'cp "$OUT/kofra.env.orig" "$HERE/kofra.env"' EXIT

step() { echo; echo "=== $*"; }
fail() { echo "FAIL: $*" >&2; journalctl -u kofra -u kofra-updater --no-pager -n 60 >&2 || true; exit 1; }
up() { for _ in $(seq 1 90); do curl -sf localhost:8080/healthz >/dev/null && return 0; sleep 1; done; fail "Kofra didn't come up"; }
state() { dpkg-query -W -f='${db:Status-Abbrev}${Version}' kofra 2>/dev/null | tr -s ' '; }
# Runs a command with stdin an open pipe that is never written to, as the 0.3.0 updater gave dpkg.
# A prompt would wait forever; `timeout` turns that into a failure.
no_answer() { timeout 300 "$@" < <(sleep 900); }

step "1. Install the published $OLD package"
curl -fsSL -o "$OUT/old.deb" "https://github.com/vineetjk/kofra/releases/download/v$OLD/kofra_${OLD}_amd64.deb"
dpkg -i "$OUT/old.deb"
up
old_token="$(sed -n 's/^KOFRA_SETUP_TOKEN=//p' "$ENV")"
[ -n "$old_token" ] || fail "the $OLD postinst should have written a setup token into kofra.env"

step "2. An admin edits kofra.env"
echo 'KOFRA_PUBLIC_URL=http://kofra.example.test' >> "$ENV"

step "3. Upgrade to $NEW the way the $OLD updater does (dpkg -i, unanswered stdin)"
"$HERE/build-deb.sh" "$NEW" amd64 "$NODE_DIR" "$OUT" >/dev/null
no_answer dpkg -i "$OUT/kofra_${NEW}_amd64.deb" || fail "dpkg -i didn't finish (a prompt?)"
[ "$(state)" = "ii $NEW" ] || fail "package state is '$(state)', expected 'ii $NEW'"
systemctl is-active --quiet kofra || fail "kofra.service isn't running"
grep -qx 'KOFRA_PUBLIC_URL=http://kofra.example.test' "$ENV" || fail "the admin's kofra.env was not kept"
! grep -q '^KOFRA_SETUP_TOKEN=' "$ENV" || fail "the setup token is still in kofra.env"
[ "$(cat "$TOKEN")" = "$old_token" ] || fail "the setup token wasn't moved to $TOKEN"
[ "$(stat -c '%U %a' "$TOKEN")" = "kofra 600" ] || fail "$TOKEN should be kofra's, mode 600: $(stat -c '%U %a' "$TOKEN")"
! dpkg-query -W -f='${Conffiles}\n' kofra | grep -v obsolete | grep -q "$ENV" || fail "kofra.env is still a live conffile"
up
curl -sf -H "x-setup-token: $old_token" localhost:8080/api/v1/server-settings >/dev/null || fail "the moved setup token doesn't open the settings console"

step "4. Upgrade to $NEWER, with a changed template, through kofra apply-update --package"
echo '# A line only in the newer template.' >> "$HERE/kofra.env"
"$HERE/build-deb.sh" "$NEWER" amd64 "$NODE_DIR" "$OUT" >/dev/null
echo 'KOFRA_LOG_LEVEL=debug' >> "$ENV"
KOFRA_CONFIG="$ENV" KOFRA_HOME=/opt/kofra KOFRA_INSTALL_METHOD=deb \
  no_answer /opt/kofra/node/bin/node /opt/kofra/server.mjs apply-update --package "$OUT/kofra_${NEWER}_amd64.deb" || fail "apply-update failed"
[ "$(state)" = "ii $NEWER" ] || fail "package state is '$(state)', expected 'ii $NEWER'"
systemctl is-active --quiet kofra || fail "kofra.service isn't running"
grep -qx 'KOFRA_LOG_LEVEL=debug' "$ENV" && grep -qx 'KOFRA_PUBLIC_URL=http://kofra.example.test' "$ENV" || fail "the admin's kofra.env was not kept"
grep -q 'A line only in the newer template' /usr/share/kofra/kofra.env || fail "the new template wasn't installed"
! grep -q 'A line only in the newer template' "$ENV" || fail "the template overwrote kofra.env"
grep -q '"state":"done"' /var/lib/kofra/updates/status.json || fail "status.json doesn't say done: $(cat /var/lib/kofra/updates/status.json)"
up

step "5. Fresh install: kofra.env from the template, a token file, deleted after setup"
dpkg --purge kofra
[ ! -e "$ENV" ] || fail "purge left kofra.env behind"
no_answer dpkg -i "$OUT/kofra_${NEWER}_amd64.deb" || fail "fresh install didn't finish"
[ -f "$ENV" ] && [ "$(stat -c '%U:%G %a' "$ENV")" = "root:kofra 640" ] || fail "kofra.env wasn't created root:kofra 640"
token="$(cat "$TOKEN")"
[ -n "$token" ] || fail "no setup token on a fresh install"
up
curl -sf localhost:8080/api/v1/setup/status | grep -q '"setupRequired":true' || fail "setup should be required"
curl -sf -o /dev/null -X POST localhost:8080/api/v1/setup -H "x-setup-token: $token" -H 'content-type: application/json' \
  -d '{"admin":{"email":"admin@example.test","password":"correct horse battery staple"},"store":{"name":"Upgrade test"}}' || fail "setup with the token failed"
[ ! -e "$TOKEN" ] || fail "the setup token wasn't deleted after setup"

dpkg --purge kofra
echo
echo "All Debian upgrade checks passed."
