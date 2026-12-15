#!/bin/sh
set -eu
cd "$(dirname "$0")"
clang -Wall -Wextra -O2 audio.c -framework AudioToolbox -framework CoreAudio -framework CoreFoundation -o receiver
bundle="Wingsuit Controls.app"
mkdir -p "$bundle/Contents/MacOS"
cp Controls.plist "$bundle/Contents/Info.plist"
clang -Wall -Wextra -O2 -fobjc-arc skydive.m -framework AppKit -framework ApplicationServices -o "$bundle/Contents/MacOS/wingsuit-controls"
codesign --force --sign - "$bundle"
