#!/bin/sh
set -eu
cd "$(dirname "$0")"
clang -Wall -Wextra -O2 audio.c -framework AudioToolbox -framework CoreAudio -framework CoreFoundation -o receiver
clang -Wall -Wextra -O2 -fobjc-arc skydive.m -framework AppKit -framework CoreAudio -o skydive-control
