#!/bin/sh
# macOS installer (.app + .dmg) for Apple silicon or Intel Macs.
#
#   sh scripts/release/build-macos.sh [aarch64|x86_64]     (default: host architecture)
#
# x86_64 is cross-compiled on Apple silicon and needs the x86_64-apple-darwin standard library,
# which Homebrew's Rust lacks: `brew install rustup`, put /opt/homebrew/opt/rustup/bin first in
# PATH, `rustup target add x86_64-apple-darwin`. Rosetta runs the result for the smoke test.
#
# Signing: with APPLE_SIGNING_IDENTITY set (a "Developer ID Application" certificate) Tauri signs
# with it; otherwise the bundle is ad-hoc signed ("-") and NOT notarised – Gatekeeper then blocks a
# downloaded copy until the user allows it (docs/BUILD-INSTALLERS.md). Notarisation stays in
# scripts/release.mjs mac.
# Updater: with the updater key (common.sh `updater_signing`) the checked .app is packed into
# `Socinus Studio.app.tar.gz` and signed after the build (the build itself never sees the key),
# published as Socinus-Studio-<version>-macOS-<arch>.app.tar.gz + .sig.
# Env: CARGO_TARGET_DIR (default src-tauri/target), SOZZINI_RELEASE_DIR, SOZZINI_LIBRARY_DB.
. "$(dirname "$0")/common.sh"
preflight
updater_signing

host=$(uname -m)
[ "$host" = arm64 ] && host=aarch64
arch=${1:-$host}
case "$arch" in
  aarch64|x86_64) ;;
  *) die "arch must be aarch64 or x86_64" ;;
esac
identity=${APPLE_SIGNING_IDENTITY:--}
target_dir=${CARGO_TARGET_DIR:-"$ROOT/src-tauri/target"}
if [ "$arch" = "$host" ]; then
  target_args=""
  bundle="$target_dir/release/bundle"
else
  rustc --print target-libdir --target "$arch-apple-darwin" >/dev/null 2>&1 \
    && [ -d "$(rustc --print target-libdir --target "$arch-apple-darwin")" ] \
    || die "no Rust standard library for $arch-apple-darwin (rustup target add $arch-apple-darwin)"
  target_args="--target $arch-apple-darwin"
  bundle="$target_dir/$arch-apple-darwin/release/bundle"
fi

log "tauri build (app, dmg) – macOS $arch, signing identity '$identity'"
rm -rf "$bundle/macos" "$bundle/dmg"
# Stale tool binaries from `--features tools` runs must not be picked up by the bundler.
rm -f "$target_dir/release/key-probe" "$target_dir/release/studio-pack" \
  "$target_dir/$arch-apple-darwin/release/key-probe" "$target_dir/$arch-apple-darwin/release/studio-pack"
# CI=true makes Tauri's bundle_dmg.sh skip the Finder AppleScript that lays out the DMG window.
# shellcheck disable=SC2086
CI=true npx tauri build $target_args --bundles app,dmg \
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
exe="$app/Contents/MacOS/$(ls "$app/Contents/MacOS/" | head -1)"
lipo_arch=$arch
[ "$arch" = aarch64 ] && lipo_arch=arm64   # lipo names Apple silicon "arm64"
lipo -archs "$exe" | grep -qw "$lipo_arch" || die "binary is $(lipo -archs "$exe"), expected $lipo_arch"

log "package check (.app and .dmg)"
sh "$ROOT/scripts/release/check-bundle.sh" "$app"
sh "$ROOT/scripts/release/check-bundle.sh" "$dmg"

publish "$dmg" "Socinus-Studio-$VERSION-macOS-$arch.dmg"
if [ "$UPDATER_ARTIFACTS" = true ]; then
  # The updater package: the same .app (checked above) as tarball with the bundle as its one top
  # folder, the layout the updater unpacks; no AppleDouble files or macOS metadata.
  tarball="$bundle/macos/Socinus Studio.app.tar.gz"
  rm -f "$tarball"
  COPYFILE_DISABLE=1 tar --no-mac-metadata -czf "$tarball" -C "$bundle/macos" "Socinus Studio.app"
  sign_update "$tarball" "Socinus-Studio-$VERSION-macOS-$arch.app.tar.gz"
  publish "$tarball" "Socinus-Studio-$VERSION-macOS-$arch.app.tar.gz"
fi
