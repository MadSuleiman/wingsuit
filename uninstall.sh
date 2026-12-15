#!/bin/sh
set -eu
bin="$HOME/Library/Application Support/Wingsuit/wingsuit"
if [ -x "$bin" ]; then exec "$bin" uninstall; fi
echo "Wingsuit is not installed."
