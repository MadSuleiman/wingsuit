#!/bin/sh
set -eu
cd "$(dirname "$0")"
./build.sh
exec "${CARGO_TARGET_DIR:-target}/release/wingsuit" install
