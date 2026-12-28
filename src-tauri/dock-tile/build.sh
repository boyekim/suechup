#!/bin/sh
set -eu
cd "$(dirname "$0")"

# The Dock host runs natively even when the main app is running under Rosetta.
plugin=../target/SuechupDockTile.docktileplugin
mkdir -p "$plugin/Contents/MacOS" "$plugin/Contents/Resources"
cp Info.plist "$plugin/Contents/Info.plist"
cp ../icons/icon.png "$plugin/Contents/Resources/icon.png"
xcrun clang -arch arm64 -arch x86_64 -mmacosx-version-min=10.13 \
    -fobjc-arc -Os -bundle -framework AppKit -framework Foundation \
    SuechupDockTile.m -o "$plugin/Contents/MacOS/SuechupDockTile"
codesign --force --sign - "$plugin"
