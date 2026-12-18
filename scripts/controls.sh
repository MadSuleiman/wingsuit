#!/bin/bash
# The helper has its own identity. Only the local CLI can install it.
set -eu
app="$1/Wingsuit Controls.app"
mkdir -p "$app/Contents/MacOS"
cp controls/Info.plist "$app/Contents/"
unset MACOSX_DEPLOYMENT_TARGET
/usr/bin/clang -Os -fobjc-arc -arch arm64 -arch x86_64 -mmacosx-version-min=27.3 \
  -Wall -Werror -framework Security -framework AppKit -framework ApplicationServices \
  controls/controls.m -o "$app/Contents/MacOS/WingsuitControls"
/usr/bin/codesign --force --sign - --options runtime "$app"
/usr/bin/codesign --verify --strict --all-architectures "$app"
