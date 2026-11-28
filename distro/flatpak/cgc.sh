#!/bin/sh
# Flatpak entry point: the Electron base app provides the runtime.
exec zypak-wrapper /app/cgc-download-manager/electron/cgc-download-manager /app/cgc-download-manager "$@"
