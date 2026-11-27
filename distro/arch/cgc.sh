#!/bin/sh
# Arch launcher: use the system Electron (Arch ships it, so we do not bundle one).
set -e
HERE=/usr/lib/chunarughat-govt-college
if [ -x /usr/bin/electron ]; then
  exec electron "$HERE" "$@"
fi
if [ -x /usr/lib/electron/electron ]; then
  exec /usr/lib/electron/electron "$HERE" "$@"
fi
echo "chunarughat-govt-college: the 'electron' package is required (pacman -S electron)" >&2
exit 1
