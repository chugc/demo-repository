#!/bin/sh
# Flatpak entry point.
#
# The Electron base app ships *zygote-less* Electron under /app: the binary is at
# /app/lib/electron/electron and the browser sandbox helper (chrome-sandbox) is
# not setuid inside the sandbox. So:
#
#   • run that binary, not a path under /app/cgc-download-manager (that is the
#     app payload: index.html + dist + electron/main.cjs, no Electron runtime);
#   • --no-sandbox, because the helper cannot be setuid here (Flatpak's own
#     sandbox is the outer boundary);
#   • point electron at the payload directory, which holds package.json with
#     "main": "electron/main.cjs".
set -e

APP=/app/cgc-download-manager
ELECTRON=/app/lib/electron/electron

if [ ! -x "$ELECTRON" ]; then
  echo "cgc-download-manager: $ELECTRON is missing — this bundle must be run with" >&2
  echo "  flatpak run edu.bd.chunarughat.cgc   (the Electron base app provides it)" >&2
  exit 1
fi

exec "$ELECTRON" --no-sandbox "$APP" "$@"
