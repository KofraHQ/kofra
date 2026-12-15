#!/bin/sh
# Runs the end-to-end test in a real VS Code, in a throwaway profile (it doesn't touch your own settings or extensions).
# Usage: test-e2e/run.sh <store address> <extension id that the store lists> [read-only token]
# On Linux without a display, run it under xvfb-run and set CODE_APP to the VS Code binary.
set -e
HERE=$(cd "$(dirname "$0")/.." && pwd)
CODE_APP="${CODE_APP:-/Applications/Visual Studio Code.app/Contents/MacOS/Code}"
TMP=$(mktemp -d)
mkdir -p "$TMP/data" "$TMP/ext" "$TMP/work"
# A clean environment: a VS Code started from another VS Code's terminal inherits variables that confuse it.
env -i HOME="$HOME" PATH="/usr/bin:/bin" TMPDIR="${TMPDIR:-/tmp}" DISPLAY="${DISPLAY:-}" \
  KOFRA_E2E_SERVER="$1" KOFRA_E2E_EXTENSION="$2" KOFRA_E2E_TOKEN="${3:-}" KOFRA_E2E_OUT="$TMP/report.json" \
  "$CODE_APP" --user-data-dir "$TMP/data" --extensions-dir "$TMP/ext" --disable-gpu --no-sandbox --disable-workspace-trust \
  --extensionDevelopmentPath="$HERE" --extensionTestsPath="$HERE/test-e2e/index.js" "$TMP/work" >"$TMP/out.log" 2>&1 &
PID=$!
# VS Code stays open after the tests finish, so wait for the report and then close it.
for _ in $(seq 1 120); do [ -f "$TMP/report.json" ] && break; sleep 1; done
sleep 1; kill "$PID" 2>/dev/null || true
if [ -f "$TMP/report.json" ]; then cat "$TMP/report.json"; echo; else echo "no report; VS Code output:"; tail -20 "$TMP/out.log"; fi
rm -rf "$TMP"
