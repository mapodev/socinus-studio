#!/bin/sh
# macOS installer for the host architecture (Apple silicon: aarch64-apple-darwin): .app + .dmg.
#
#   sh scripts/release/build-macos.sh
#
# Signing: with APPLE_SIGNING_IDENTITY set (a "Developer ID Application" certificate) Tauri signs
# with it; otherwise the bundle is ad-hoc signed ("-") and NOT notarised – Gatekeeper then blocks a
# downloaded copy until the user allows it (docs/BUILD-INSTALLERS.md). Notarisation stays in
# scripts/release.mjs mac.
# Env: CARGO_TARGET_DIR (default src-tauri/target), SOZZINI_RELEASE_DIR, SOZZINI_LIBRARY_DB.
. "$(dirname "$0")/common.sh"
preflight

arch=$(uname -m)
[ "$arch" = arm64 ] && arch=aarch64
identity=${APPLE_SIGNING_IDENTITY:--}
target_dir=${CARGO_TARGET_DIR:-"$ROOT/src-tauri/target"}
bundle="$target_dir/release/bundle"

log "tauri build (app, dmg) – macOS $arch, signing identity '$identity'"
rm -rf "$bundle/macos" "$bundle/dmg"
# Stale tool binaries from `--features tools` runs must not be picked up by the bundler.
rm -f "$target_dir/release/key-probe" "$target_dir/release/studio-pack"
# CI=true makes Tauri's bundle_dmg.sh skip the Finder AppleScript that lays out the DMG window.
CI=true npx tauri build --bundles app,dmg \
  --config "{\"bundle\":{\"macOS\":{\"signingIdentity\":\"$identity\"}}}"

app="$bundle/macos/Socinus Studio.app"
dmg=$(ls "$bundle"/dmg/*.dmg | head -1)
[ -d "$app" ] || die "no .app built"
[ -f "$dmg" ] || die "no .dmg built"

log "signature and icon"
codesign --verify --deep --strict --verbose=2 "$app"
codesign -dv "$app" 2>&1 | grep -E '^(Identifier|Signature|TeamIdentifier)' || true
[ "$(/usr/libexec/PlistBuddy -c 'Print :CFBundleIconName' "$app/Contents/Info.plist")" = AppIcon ] || die "CFBundleIconName missing"
[ -f "$app/Contents/Resources/Assets.car" ] || die "Assets.car missing in the bundle"
[ -f "$app/Contents/Resources/content/bible.szdb" ] || die "content package missing in the bundle"
hdiutil verify "$dmg" >/dev/null

log "package check (.app and .dmg)"
sh "$ROOT/scripts/release/check-bundle.sh" "$app"
sh "$ROOT/scripts/release/check-bundle.sh" "$dmg"

publish "$dmg" "Socinus-Studio-$VERSION-macOS-$arch.dmg"
