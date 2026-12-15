#!/bin/sh
set -eu
launcher="$HOME/Library/Application Support/Wingsuit/wingsuit"
if [ ! -x "$launcher" ]; then
  echo "Wingsuit is not installed."
  exit 0
fi
exec "$launcher" uninstall
