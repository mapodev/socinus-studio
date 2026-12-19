#!/bin/sh
# macOS installer (.app + .dmg) for Apple silicon or Intel Macs.
#
#   sh scripts/release/build-macos.sh [aarch64|x86_64]     (default: host architecture)
#
# x86_64 is cross-compiled on Apple silicon and needs the x86_64-apple-darwin standard library,
# which Homebrew's Rust lacks: `brew install rustup`, put /opt/homebrew/opt/rustup/bin first in
# PATH, `rustup target add x86_64-apple-darwin`. Rosetta runs the result for the smoke test.
#
# Signing (notarize-macos.sh): with APPLE_SIGNING_IDENTITY ("Developer ID Application: …") and the
# App Store Connect API key in APPLE_API_KEY, APPLE_API_ISSUER, APPLE_API_KEY_PATH, Tauri signs with
# the hardened runtime, notarises and staples the .app; this script then notarises and staples the
# .dmg and checks both with stapler and spctl. Any failure stops the build. Without
# APPLE_SIGNING_IDENTITY the bundle is ad-hoc signed ("-") and NOT notarised – Gatekeeper then blocks
# a downloaded copy until the user allows it (docs/BUILD-INSTALLERS.md).
# Updater: with the updater key (common.sh `updater_signing`) the checked .app is packed into
# `Socinus Studio.app.tar.gz` and signed after the build (the build itself never sees the key),
# published as Socinus-Studio-<version>-macOS-<arch>.app.tar.gz + .sig.
# Env: CARGO_TARGET_DIR (default src-tauri/target), SOZZINI_RELEASE_DIR, SOZZINI_LIBRARY_DB.
# SOZZINI_MACOS_PHASE (GitHub Actions, one job each, .github/workflows/release.yml):
#   compile – only builds the binary (`tauri build --no-bundle`); no Apple credential exists in this
#             job: every build script, proc macro and the frontend build run here.
#   sign    – bundles the compiled binary (`tauri bundle`, runs no build code), signs, notarises and
#             staples .app and .dmg, writes the updater tarball; does not start the app.
#   verify  – takes the .dmg and tarball of `sign` from SOZZINI_MACOS_SIGNED_DIR, checks signature,
#             stapled tickets and Gatekeeper, then the package check and the release tests (which
#             start the app) – in a job without Apple credentials.
#   unset   – all in one run, as on the Mac.
. "$(dirname "$0")/common.sh"
. "$(dirname "$0")/notarize-macos.sh"
preflight
updater_signing

host=$(uname -m)
[ "$host" = arm64 ] && host=aarch64
arch=${1:-$host}
case "$arch" in
  aarch64|x86_64) ;;
  *) die "arch must be aarch64 or x86_64" ;;
esac
mode=$(apple_signing_mode)
# Only the API key route: Tauri would prefer an Apple ID login if one were in the environment.
unset APPLE_ID APPLE_PASSWORD APPLE_TEAM_ID
if [ "$mode" = notarize ]; then
  identity=$APPLE_SIGNING_IDENTITY
else
  identity=-
  # Tauri notarises whenever API credentials are present, even for an ad-hoc signature.
  unset APPLE_SIGNING_IDENTITY APPLE_API_KEY APPLE_API_ISSUER APPLE_API_KEY_PATH
fi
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

phase=${SOZZINI_MACOS_PHASE:-all}
case "$phase" in
  compile|sign|verify|all) ;;
  *) die "SOZZINI_MACOS_PHASE must be compile, sign, verify or unset" ;;
esac
signed_name="Socinus-Studio-$VERSION-macOS-$arch"

if [ "$phase" = verify ]; then
  in=${SOZZINI_MACOS_SIGNED_DIR:-}
  [ -d "$in" ] || die "SOZZINI_MACOS_SIGNED_DIR is not a directory: $in"
  dmg="$in/$signed_name.dmg"
  tarball="$in/$signed_name.app.tar.gz"
  [ -f "$dmg" ] && [ -f "$tarball" ] || die "$in holds no $signed_name.dmg and .app.tar.gz"
  (cd "$in" && sha256_list -c SHA256SUMS) || die "signed files do not match their SHA256SUMS"
  unpacked=$(mktemp -d "${TMPDIR:-/tmp}/macos-verify.XXXXXX")
  tar -xzf "$tarball" -C "$unpacked"
  app="$unpacked/Socinus Studio.app"
  # Checked as notarised whenever the sign job ran with a Developer ID (GitHub Actions always does).
  [ "${SOZZINI_EXPECT_NOTARIZED:-}" = true ] && mode=notarize || mode=adhoc
else
  rm -rf "$bundle/macos" "$bundle/dmg"
  # Stale tool binaries from `--features tools` runs must not be picked up by the bundler.
  rm -f "$target_dir/release/key-probe" "$target_dir/release/studio-pack" \
    "$target_dir/$arch-apple-darwin/release/key-probe" "$target_dir/$arch-apple-darwin/release/studio-pack"
  case "$phase" in
    compile)
      log "tauri build --no-bundle – macOS $arch"
      # shellcheck disable=SC2086
      CI=true npx tauri build $target_args --no-bundle
      exit 0 ;;
    sign)
      log "tauri bundle (app, dmg) – macOS $arch, signing identity '$identity' ($mode)"
      # CI=true makes Tauri's bundle_dmg.sh skip the Finder AppleScript that lays out the DMG window.
      # On GitHub's macOS runners bundle_dmg.sh now and then fails with `hdiutil: couldn't eject
      # "diskN" - Resource busy` (run 50404840101); a second attempt after detaching the leftover
      # image succeeds. Up to three attempts; a failure for any other reason fails each one alike.
      attempt=1
      while :; do
        # shellcheck disable=SC2086
        CI=true npx tauri bundle $target_args --bundles app,dmg \
          --config "{\"bundle\":{\"macOS\":{\"signingIdentity\":\"$identity\"}}}" && break
        [ "$attempt" -ge 3 ] && die "tauri bundle failed $attempt times"
        log "tauri bundle failed (attempt $attempt); detaching leftover disk images and retrying"
        # Only images bundle_dmg.sh made from this bundle directory; the runner's own images
        # (simulator runtimes and the like) stay mounted.
        hdiutil info | awk -v dir="$bundle/" '
          /^image-path/ { sub(/^image-path[ \t]*:[ \t]*/, ""); ours = (index($0, dir) == 1) }
          ours && /^\/dev\/disk[0-9]+[ \t]/ { print $1; ours = 0 }' | while read -r dev; do
          hdiutil detach -force "$dev" >/dev/null 2>&1 || true
        done
        rm -rf "$bundle/dmg"
        sleep 20
        attempt=$((attempt + 1))
      done ;;
    all)
      log "tauri build (app, dmg) – macOS $arch, signing identity '$identity' ($mode)"
      # shellcheck disable=SC2086
      CI=true npx tauri build $target_args --bundles app,dmg \
        --config "{\"bundle\":{\"macOS\":{\"signingIdentity\":\"$identity\"}}}" ;;
  esac
  app="$bundle/macos/Socinus Studio.app"
  dmg=$(ls "$bundle"/dmg/*.dmg | head -1)
  [ -d "$app" ] || die "no .app built"
  [ -f "$dmg" ] || die "no .dmg built"
fi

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

if [ "$mode" = notarize ]; then
  # Tauri signed the .app with the hardened runtime, notarised and stapled it before it built the
  # .dmg; check that, so the updater tarball below carries the ticket too.
  log "notarisation (.app by Tauri, .dmg here)"
  codesign -dv --verbose=2 "$app" 2>&1 | grep -q '^CodeDirectory .*flags=.*runtime' \
    || die "the .app is not signed with the hardened runtime"
  xcrun stapler validate "$app" || die "no stapled notarisation ticket on the .app"
  spctl -a -vv "$app" 2>&1 | tee /dev/stderr | grep -q 'source=Notarized Developer ID' \
    || die "Gatekeeper does not accept the .app as notarised"
  [ "$phase" = verify ] || notarize_and_staple "$dmg"
  xcrun stapler validate "$dmg" || die "no stapled notarisation ticket on the .dmg"
  spctl -a -t open --context context:primary-signature -vv "$dmg" 2>&1 | tee /dev/stderr \
    | grep -q 'source=Notarized Developer ID' || die "Gatekeeper does not accept the .dmg as notarised"
fi

if [ "$phase" != sign ]; then
  log "package check (.app and .dmg)"
  sh "$ROOT/scripts/release/check-bundle.sh" "$app"
  sh "$ROOT/scripts/release/check-bundle.sh" "$dmg"
  # Release tests, stage bundle (docs/RELEASE.md): MCP tools, GUI start, start on the data of 0.3.1.
  log "release tests (bundle)"
  node "$ROOT/scripts/release-tests.mjs" bundle "$dmg"
fi

if [ "$phase" = verify ]; then
  # The files exactly as the sign job produced them.
  publish "$dmg" "$signed_name.dmg"
  publish "$tarball" "$signed_name.app.tar.gz"
  rm -rf "$unpacked"
  exit 0
fi
publish "$dmg" "$signed_name.dmg"
if [ "$UPDATER_ARTIFACTS" = true ]; then
  # The updater package: the same .app (checked above) as tarball with the bundle as its one top
  # folder, the layout the updater unpacks; no AppleDouble files or macOS metadata.
  tarball="$bundle/macos/Socinus Studio.app.tar.gz"
  rm -f "$tarball"
  COPYFILE_DISABLE=1 tar --no-mac-metadata -czf "$tarball" -C "$bundle/macos" "Socinus Studio.app"
  sign_update "$tarball" "$signed_name.app.tar.gz"
  publish "$tarball" "$signed_name.app.tar.gz"
fi
