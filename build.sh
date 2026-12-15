#!/bin/sh
# Source builds only. The downloadable Mac build already contains everything.
set -eu
cd "$(dirname "$0")"
cargo build --locked --release
"${CARGO_TARGET_DIR:-target}/release/wingsuit" self-test
