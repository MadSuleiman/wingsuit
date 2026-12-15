#!/bin/bash
# Build the two Mac slices, test the shipping file, and bundle corresponding source.
set -euo pipefail
cd "$(dirname "$0")/.."
git diff --exit-code HEAD -- >/dev/null || { echo 'Commit pending changes before packaging.' >&2; exit 1; }
version=$(sed -n 's/^version = "\(.*\)"/\1/p' Cargo.toml)
name="Wingsuit-$version"
dest="$PWD/dist"
mkdir -p "$dest"
stage=$(mktemp -d "${TMPDIR:-/tmp}/wingsuit-package.XXXXXXXX")
trap 'rm -rf "$stage"' EXIT
export MACOSX_DEPLOYMENT_TARGET=13.0
target=$(cargo metadata --format-version=1 --no-deps --locked | python3 -c 'import json,sys; print(json.load(sys.stdin)["target_directory"])')
export RUSTFLAGS="--remap-path-prefix=$PWD=/wingsuit --remap-path-prefix=${CARGO_HOME:-$HOME/.cargo}=/cargo --remap-path-prefix=${RUSTUP_HOME:-$HOME/.rustup}=/rustup --remap-path-prefix=$target=/build"
cargo build --release --locked --target aarch64-apple-darwin --target x86_64-apple-darwin

bundle="$stage/$name"
mkdir "$bundle"
bin="$bundle/wingsuit"
lipo -create "$target/aarch64-apple-darwin/release/wingsuit" "$target/x86_64-apple-darwin/release/wingsuit" -output "$bin"
case "$(lipo -archs "$bin")" in
    "arm64 x86_64"|"x86_64 arm64") ;;
    *) echo 'Missing a Mac architecture.' >&2; exit 1 ;;
esac
codesign --force --sign - --identifier com.madsuleiman.wingsuit "$bin"
codesign --verify --strict --all-architectures "$bin"
./test/install.sh "$bin"
cp LICENSE web/OFL-BricolageGrotesque.txt "$bundle/"
cp docs/START-HERE.txt "$bundle/"
cp "$(rustc --print sysroot)/share/doc/rust/COPYRIGHT-library.html" "$bundle/Rust-Licenses.html"

source="$name-source"
git archive --prefix="$source/" HEAD | tar -xf - -C "$stage"
(
    cd "$stage/$source"
    mkdir -p .cargo
    cargo vendor --locked --versioned-dirs vendor > .cargo/config.toml
    cargo metadata --format-version=1 --locked --offline --filter-platform aarch64-apple-darwin > "$stage/metadata.json"
    python3 scripts/notices.py "$stage/metadata.json" > "$bundle/Third-Party-Licenses.txt"
)
cd "$stage"
export COPYFILE_DISABLE=1
/usr/bin/zip -Xqr "$name-macos-universal.zip" "$name"
tar -czf "$source.tar.gz" "$source"
shasum -a 256 "$name-macos-universal.zip" "$source.tar.gz" > SHA256SUMS
cp "$name-macos-universal.zip" "$source.tar.gz" SHA256SUMS "$dest/"
cat SHA256SUMS
