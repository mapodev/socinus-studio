#!/bin/sh
# Compiles design/icon/AppIcon.icon (Icon Composer format) into src-tauri/icons/Assets.car.
# macOS 26 shows apps without an asset-catalog icon inside a light "jail" frame; with
# CFBundleIconName = AppIcon (src-tauri/Info.plist) the system masks our full-bleed art itself.
# Older macOS versions keep using icons/icon.icns. Requires Xcode 26+ (actool).
set -eu
root=$(cd "$(dirname "$0")/.." && pwd)
out=$(mktemp -d)
xcrun actool --compile "$out" --platform macosx --minimum-deployment-target 11.0 \
  --app-icon AppIcon --output-partial-info-plist "$out/partial.plist" \
  "$root/design/icon/AppIcon.icon" >/dev/null
cp "$out/Assets.car" "$root/src-tauri/icons/Assets.car"
rm -rf "$out"
echo "src-tauri/icons/Assets.car updated"
