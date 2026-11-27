#!/bin/sh
# Flatpak entry point: the Electron base app provides the runtime.
exec zypak-wrapper /app/arena-os/electron/arena-os /app/arena-os "$@"
