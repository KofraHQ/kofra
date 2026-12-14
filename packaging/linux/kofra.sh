#!/bin/sh
# Command-line entry point: kofra [serve|migrate|reset-password <email>|version]
# Runs as the kofra user so files it creates stay owned by the service.
export KOFRA_CONFIG="${KOFRA_CONFIG:-/etc/kofra/kofra.env}"
export KOFRA_HOME=/opt/kofra
if [ "$(id -u)" = "0" ] && [ "${1:-}" != "version" ] && command -v runuser >/dev/null 2>&1; then
  exec runuser -u kofra -- /opt/kofra/node/bin/node /opt/kofra/server.mjs "$@"
fi
exec /opt/kofra/node/bin/node /opt/kofra/server.mjs "$@"
