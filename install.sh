#!/bin/sh
set -eu
cd "$(dirname "$0")"
if [ "$(uname)" != Darwin ] || [ "$(id -u)" = 0 ]; then
  echo "Run as your regular macOS user, without sudo." >&2
  exit 1
fi
for cmd in node npm clang; do
  command -v "$cmd" >/dev/null || { echo "Missing $cmd. See README.md for prerequisites." >&2; exit 1; }
done
umask 077
exec node install.js
