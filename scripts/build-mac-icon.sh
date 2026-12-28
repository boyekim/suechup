#!/bin/sh
# Regenerate the macOS bundle icon without replacing the transparent Dock or Windows icons.
set -eu
cd "$(dirname "$0")/.."
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
setdir="$tmp/Suechup.iconset"
mkdir "$setdir"
node node_modules/@tauri-apps/cli/tauri.js icon src-tauri/icons/SuechupMac.svg \
    -o "$tmp" -p 64 -p 128 -p 256 -p 512 -p 1024

# macOS 26 puts the 16px and 32px rasters back on a grey plate. Let it downsample.
cp "$tmp/64x64.png" "$setdir/icon_32x32@2x.png"
for size in 128 256 512; do
    double=$((size * 2))
    cp "$tmp/${size}x${size}.png" "$setdir/icon_${size}x${size}.png"
    cp "$tmp/${double}x${double}.png" "$setdir/icon_${size}x${size}@2x.png"
done
iconutil -c icns "$setdir" -o src-tauri/icons/icon.icns
