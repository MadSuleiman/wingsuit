#!/bin/sh
# Exercise migration from an idle marked installation, with a private fake CLI.
set -eu
cd "$(dirname "$0")/.."
scratch=$(mktemp -d "${TMPDIR:-/tmp}/wingsuit-migration.XXXXXXXX")
trap 'rm -rf "$scratch"' EXIT
export npm_config_cache="${npm_config_cache:-$HOME/.npm}"
export HOME="$scratch"
legacy="$HOME/Library/Application Support/MicRelay"
next="$HOME/Library/Application Support/Wingsuit"
mkdir -p "$legacy" "$HOME/Library/LaunchAgents"
chmod 700 "$legacy"
touch "$HOME/Library/LaunchAgents/local.micrelay.receiver.plist"
printf 'local.micrelay.receiver\n' > "$legacy/.micrelay-install-v1"
printf '[{"id":"nFakeDevice","session":"old"}]\n' > "$legacy/access.json"
cat > "$legacy/micrelay" <<'SH'
#!/bin/sh
case "$1" in
  status) echo Stopped ;;
  uninstall) touch "$HOME/retired" ;;
  *) exit 1 ;;
esac
SH
chmod +x "$legacy/micrelay"
./install.sh
test -f "$HOME/retired"
test -f "$HOME/Library/LaunchAgents/local.wingsuit.receiver.plist"
test -x "$next/app/skydive-control"
test ! -e "$next/app/Wingsuit Controls.app"
grep -q nFakeDevice "$next/access.json"
if grep -q session "$next/access.json"; then exit 1; fi
echo 'MicRelay migration passed.'
