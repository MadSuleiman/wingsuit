#!/bin/sh
# Exercise the installed launcher in a throwaway home. Never start a service.
set -eu
cd "$(dirname "$0")/.."
scratch=$(mktemp -d "${TMPDIR:-/tmp}/wingsuit-home.XXXXXXXX")
trap 'rm -rf "$scratch"' EXIT
export npm_config_cache="${npm_config_cache:-$HOME/.npm}"
export HOME="$scratch"
root="$HOME/Library/Application Support/Wingsuit"
app="$HOME/.local/bin/wingsuit"
./install.sh
"$app" help >/dev/null
test -x "$root/app/receiver"
test -x "$root/app/skydive-control"
test ! -e "$root/app/Wingsuit Controls.app"
if "$app" help | grep -q "wingsuit permissions"; then exit 1; fi
test ! -d "$root/app/node_modules/playwright-core"
test ! -f "$root/access.json"
"$app" login on
plist="$HOME/Library/LaunchAgents/local.wingsuit.receiver.plist"
/usr/bin/plutil -lint "$plist"
"$app" login off
test ! -e "$plist"
touch "$root/unrelated" "$HOME/.local/bin/unrelated"
printf '[]\n' > "$root/access.json"
./install.sh
test -e "$root/access.json"
"$app" login on
./uninstall.sh
./uninstall.sh
test ! -L "$app"
test ! -e "$plist"
test ! -e "$root/app"
test ! -e "$root/access.json"
test -f "$root/unrelated"
test -f "$HOME/.local/bin/unrelated"
echo "Install, upgrade, login and two removals passed."
