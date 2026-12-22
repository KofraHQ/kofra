#!/usr/bin/env bash
# Builds kofra_<version>_<arch>.deb from dist/kofra and a Node.js runtime folder.
# Usage: packaging/linux/build-deb.sh <version> <amd64|arm64> <node-dir> [out-dir]
#   node-dir is an extracted official Node.js build (contains bin/node).
set -euo pipefail
VERSION="${1:?version}"; ARCH="${2:?arch}"; NODE_DIR="${3:?node dir}"; OUT="${4:-dist}"
HERE="$(cd "$(dirname "$0")" && pwd)"; ROOT="$(cd "$HERE/../.." && pwd)"
[ -f "$ROOT/dist/kofra/server.mjs" ] || { echo "Run npm run build first" >&2; exit 1; }
STAGE="$(mktemp -d)"; trap 'rm -rf "$STAGE"' EXIT
PKG="$STAGE/kofra"

install -d "$PKG/DEBIAN" "$PKG/opt/kofra/node/bin" "$PKG/etc/kofra" "$PKG/lib/systemd/system" "$PKG/usr/bin" "$PKG/var/lib/kofra" "$PKG/usr/share/doc/kofra" "$PKG/usr/share/kofra"
cp -a "$ROOT/dist/kofra/." "$PKG/opt/kofra/"
install -m 0755 "$NODE_DIR/bin/node" "$PKG/opt/kofra/node/bin/node"
[ -f "$NODE_DIR/LICENSE" ] && install -m 0644 "$NODE_DIR/LICENSE" "$PKG/opt/kofra/node/LICENSE"
# /etc/kofra/kofra.env is not part of the package: postinst creates it from this template on first install and never
# touches it again. (Up to 0.3.0 it was a dpkg conffile, and a changed template made dpkg stop and ask during updates.)
install -m 0644 "$HERE/kofra.env" "$PKG/usr/share/kofra/kofra.env"
install -m 0644 "$HERE/kofra.service" "$PKG/lib/systemd/system/kofra.service"
install -m 0644 "$HERE/kofra-updater.service" "$HERE/kofra-updater.path" "$PKG/lib/systemd/system/"
install -m 0755 "$HERE/kofra.sh" "$PKG/usr/bin/kofra"
install -m 0644 "$ROOT/README.md" "$PKG/usr/share/doc/kofra/README.md"

SIZE="$(du -sk "$PKG" | cut -f1)"
cat > "$PKG/DEBIAN/control" <<CONTROL
Package: kofra
Version: ${VERSION}
Section: web
Priority: optional
Architecture: ${ARCH}
Maintainer: Kofra maintainers <kofra@users.noreply.github.com>
Installed-Size: ${SIZE}
Depends: adduser, ca-certificates
Suggests: smbclient
Homepage: https://github.com/vineetjk/kofra
Description: Self-hosted app store for teams and organisations
 Kofra is a white-label app store you run yourself. Publish Windows, Linux,
 macOS and Android apps, VS Code extensions, Python packages and firmware
 from the browser or CI, and let people install the right build for their
 device. Includes a built-in database; no other services are required.
CONTROL
install -m 0755 "$HERE/debian/preinst" "$HERE/debian/postinst" "$HERE/debian/prerm" "$HERE/debian/postrm" "$PKG/DEBIAN/"

mkdir -p "$OUT"
dpkg-deb --build --root-owner-group -Zxz "$PKG" "$OUT/kofra_${VERSION}_${ARCH}.deb" >/dev/null
echo "$OUT/kofra_${VERSION}_${ARCH}.deb"
