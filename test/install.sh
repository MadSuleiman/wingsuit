#!/bin/sh
# The real account's access list and service remain untouched.
set -eu
cd "$(dirname "$0")/.."
binary=${1:-${CARGO_TARGET_DIR:-target}/release/wingsuit}
sandbox=$(mktemp -d "${TMPDIR:-/tmp}/wingsuit-install.XXXXXXXX")
trap 'rm -rf "$sandbox"' EXIT
export HOME="$sandbox/Test & Spaces" PATH=/usr/bin:/bin:/usr/sbin:/sbin
mkdir -p "$HOME/.local/bin"
app="$HOME/.local/bin/wingsuit"
dir="$HOME/Library/Application Support/Wingsuit"
agent="$HOME/Library/LaunchAgents/local.wingsuit.receiver.plist"
touch "$app"
if "$binary" install 2>/dev/null; then exit 1; fi
test -f "$app"
rm "$app"
"$binary" install
test -x "$app"
# No arguments in a Terminal should show help from the installed link,
# while the unpacked executable offers first-run setup.
expect -f - <<'CHECK'
log_user 0
set timeout 5
spawn -noecho $env(HOME)/.local/bin/wingsuit
expect {
    -exact "Install Wingsuit for your Mac account?" {send "n\r"; exit 1}
    -exact "wingsuit doctor" {}
    timeout {exit 2}
    eof {exit 3}
}
expect eof
CHECK
test ! -d "$dir/app"
test ! -e "$agent"
"$app" --version
"$app" self-test
"$app" login on
plutil -lint "$agent"
test "$(plutil -extract ProgramArguments.0 raw "$agent")" = "$dir/wingsuit"
printf '[{"id":"nExampleSender"}]\n' > "$dir/access.json"
printf '[{"id":"nExampleReceiver"}]\n' > "$dir/links.json"
"$binary" install
grep -q nExampleSender "$dir/access.json"
grep -q nExampleReceiver "$dir/links.json"
test -f "$agent"
"$app" login off
test ! -e "$agent"
"$app" login on
helper="$dir/Wingsuit Controls.app"
test ! -e "$helper"
if sw_vers -productVersion | awk -F. '{exit !(($1 > 27) || ($1 == 27 && $2 >= 3))}' && \
    xcrun --show-sdk-version | awk -F. '{exit !(($1 > 27) || ($1 == 27 && $2 >= 3))}'; then
  "$app" controls install
  codesign --verify --strict --all-architectures "$helper"
  "$app" controls install
  "$app" controls remove
  test ! -e "$helper"
  "$app" controls install
fi
touch "$dir/other"
"$app" uninstall
test -f "$dir/other"
test ! -e "$helper"
test ! -L "$app"
test ! -e "$agent"
test ! -f "$dir/wingsuit"
test ! -f "$dir/access.json"
test ! -f "$dir/links.json"
echo "Standalone install, repeat install, login, ownership checks and uninstall passed."
