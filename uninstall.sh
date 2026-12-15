#!/bin/sh
set -eu
launcher="$HOME/Library/Application Support/MicRelay/micrelay"
if [ ! -x "$launcher" ]; then
  echo "MicRelay is not installed."
  exit 0
fi
exec "$launcher" uninstall
