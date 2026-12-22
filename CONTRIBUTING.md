# Contributing to Wingsuit

Start with the [design notes](docs/design.md). Keep the receiver independent of browser microphone permissions, preserve local device approval and test network changes against multiple receivers.

## Local development

On macOS, install Apple’s command line tools and current stable Rust with Cargo. The optional Skydive helper builds when the SDK is 27.3 or newer. Run the following from the checkout.

```sh
cargo fmt --check
cargo clippy --locked --all-targets -- -D warnings
cargo test --locked
./build.sh
./test/install.sh
```

The install test uses a disposable home and a restricted PATH. For a real installation from source, run `./install.sh` followed by `~/.local/bin/wingsuit setup`. You can also run the source bundle from a release with `cargo build --release --locked --offline`. The release source archive includes the Rust dependency sources and Cargo configuration for offline builds.

### Skydive pause detection

With the macOS 27.3 SDK or later, test the helper’s English usage notices and unrelated prompts without opening Skydive or requesting control permissions.

```sh
(
  set -e
  work=$(mktemp -d)
  trap 'rm -f "$work/pause" && rmdir "$work"' EXIT
  clang -fobjc-arc -Wall -Werror -mmacosx-version-min=27.3 -framework Security -framework AppKit -framework ApplicationServices test/pause.m -o "$work/pause"
  "$work/pause"
)
```

### Browser and protocol tests

Only the development tests below use Node.js 22 or later, npm and OpenSSL. Run them from the checkout with Cargo available.

```sh
npm --prefix test ci --ignore-scripts
npm --prefix test test
./test/node_modules/.bin/playwright-core install chromium webkit
npm --prefix test run browser
```

Set `USE_CHROME=1` to use installed Chrome. The tests forward local TLS connections to the Rust receiver in `examples/fixture.rs`. This executable uses the production HTTP and WebSocket implementations with simulated peers, audio sinks and Skydive actions. It never starts a Tailscale route or requests a real microphone. Set `SHOTS` to an existing private folder for test screenshots. Review screenshots before publishing.

### Build a Mac release

Use a clean checkout with Python 3, Xcode command line tools and the two Mac Rust targets.

```sh
rustup target add aarch64-apple-darwin x86_64-apple-darwin
./scripts/package.sh
cd dist
shasum -a 256 -c SHA256SUMS
```

The packaging script combines both slices, applies an ad hoc signature, tests installation and writes the universal ZIP, corresponding source with vendored dependencies, and checksums. It does not notarize or publish. Test the extracted files before uploading them.

## Pull requests

- Describe the user-facing change, the tests run and any hardware or browser limitations.
- Include light and dark screenshots for UI changes with fake device names. Check narrow screens, keyboard access, muted sessions and denied permission.
- Test access changes with an unapproved sender and an unlinked dashboard. Never include local credentials, logs, DNS names or device IDs.
- Keep the GPL-3.0-only license and third-party notices intact. Submit only work you are entitled to contribute under those terms. See [SECURITY.md](SECURITY.md) for sensitive reports.
