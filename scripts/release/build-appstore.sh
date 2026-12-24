#!/bin/sh
# Mac App Store edition (docs/STORES.md): the Store build of the same code, sandboxed, without the
# program updater (Cargo feature `store` through src-tauri/tauri.appstore.conf.json), as a universal
# .app (Apple silicon + Intel) and the installer package App Store Connect takes.
#
#   SOZZINI_APPSTORE_PHASE=compile sh scripts/release/build-appstore.sh
#   SOZZINI_APPSTORE_PHASE=sign    sh scripts/release/build-appstore.sh
#   SOZZINI_APPSTORE_PHASE=adhoc   sh scripts/release/build-appstore.sh [--debug] [--identifier <id>]
#
# compile – `tauri build --no-bundle --target universal-apple-darwin` with the App Store config;
#           then (no Apple credential needed) the same as `adhoc` on that binary: an ad-hoc signed
#           .app with the App Sandbox entitlements, package check, and a start in the sandbox up to
#           the first readable chapter (smoke-appstore.sh). GitHub Actions: job appstore-compile.
# sign    – bundles the compiled universal binary (`tauri bundle`, runs no build code), embeds the
#           provisioning profile, signs with the Apple Distribution identity and the entitlements
#           of Entitlements.appstore.plist plus the application and team identifier from the
#           profile, checks the result, and builds the .pkg signed with the Mac Installer
#           Distribution identity. Never starts the app (an App Store signature does not run outside
#           the Store). GitHub Actions: job appstore-sign, which then validates and uploads it.
# adhoc   – local proof (docs/STORES.md "Local sandbox test"): bundles the host binary (or the
#           debug build with --debug) ad hoc ("-") with the sandbox entitlements. With
#           --identifier the bundle gets another identifier, so its container and keychain items
#           never touch an installed copy.
#
# Env (sign): APPSTORE_APP_IDENTITY ("Apple Distribution: <name> (<team>)"),
#   APPSTORE_INSTALLER_IDENTITY ("3rd Party Mac Developer Installer: …" or "Mac Installer
#   Distribution: …"), APPSTORE_PROFILE (path of the Mac App Store provisioning profile),
#   APPSTORE_BUILD_NUMBER (CFBundleVersion; must grow with every upload), SOZZINI_APPSTORE_DIR
#   (where the .pkg goes; default $OUT_DIR/appstore).
. "$(dirname "$0")/common.sh"

phase=${SOZZINI_APPSTORE_PHASE:-}
case "$phase" in
  compile|sign|adhoc) ;;
  *) die "SOZZINI_APPSTORE_PHASE must be compile, sign or adhoc" ;;
esac
debug=false
identifier=""
while [ $# -gt 0 ]; do
  case "$1" in
    --debug) debug=true ;;
    --identifier) identifier=$2; shift ;;
    *) die "unknown argument $1" ;;
  esac
  shift
done

preflight_light() {
  cd "$ROOT"
  [ -f src-tauri/src/keys/material.generated.rs ] || die "src-tauri/src/keys/material.generated.rs missing"
  [ -f content/bible.szdb ] || die "content/ is empty"
  [ -f src-tauri/icons/Assets.car ] || die "src-tauri/icons/Assets.car missing – run scripts/build-macos-icon.sh"
}

target_dir=${CARGO_TARGET_DIR:-"$ROOT/src-tauri/target"}
conf="$ROOT/src-tauri/tauri.appstore.conf.json"
# App Store Connect takes only numeric versions: a test version X.Y.Z-ci.N is bundled as X.Y.Z.
short=${VERSION%%-*}
entitlements="$ROOT/src-tauri/Entitlements.appstore.plist"
# Tauri notarises whenever API credentials are in its environment; Store builds are never notarised.
unset APPLE_ID APPLE_PASSWORD APPLE_TEAM_ID APPLE_API_KEY APPLE_API_ISSUER APPLE_API_KEY_PATH APPLE_SIGNING_IDENTITY

# The common checks of every Store .app ($1), signed by either path.
check_app() {
  app=$1
  [ -d "$app" ] || die "no .app at $app"
  codesign --verify --deep --strict --verbose=2 "$app"
  ents=$(codesign -d --entitlements :- "$app" 2>/dev/null)
  for key in com.apple.security.app-sandbox com.apple.security.network.client com.apple.security.files.user-selected.read-write com.apple.security.files.bookmarks.app-scope; do
    printf '%s' "$ents" | grep -q "<key>$key</key>" || die "entitlement $key missing in the signature"
  done
  printf '%s' "$ents" | grep -q 'com.apple.security.cs.disable-library-validation\|com.apple.security.get-task-allow' \
    && die "debugging or library-validation exceptions in the signature"
  plist="$app/Contents/Info.plist"
  [ "$(/usr/libexec/PlistBuddy -c 'Print :LSApplicationCategoryType' "$plist")" = public.app-category.education ] || die "LSApplicationCategoryType missing"
  [ "$(/usr/libexec/PlistBuddy -c 'Print :CFBundleIconName' "$plist")" = AppIcon ] || die "CFBundleIconName missing"
  [ -f "$app/Contents/Resources/content/bible.szdb" ] || die "content package missing in the bundle"
  exe="$app/Contents/MacOS/sozzini-studio"
  log "binary: $(lipo -archs "$exe")"
  # Built with the Cargo feature `store` (no updater plugin), which names itself in the start log.
  LC_ALL=C grep -a -q 'Mac App Store edition' "$exe" || die "the binary is not the Store edition (Cargo feature store)"
  # One executable only: anything else would need its own sandbox signature.
  extra=$(find "$app/Contents" -type f -perm +111 ! -path "$exe" | head -3)
  [ -z "$extra" ] || die "executables besides the app binary: $extra"
}

bundle_adhoc() {
  bin_target=$1   # target triple directory under the target dir, or "" for the host build
  profile_dir=$2  # release or debug
  args=""
  [ -n "$bin_target" ] && args="--target $bin_target"
  [ "$profile_dir" = debug ] && args="$args --debug"
  id_conf=""
  [ -n "$identifier" ] && id_conf=",\"identifier\":\"$identifier\""
  log "tauri bundle (app) – ad hoc with the App Sandbox entitlements${identifier:+, identifier $identifier}"
  # shellcheck disable=SC2086
  CI=true npx tauri bundle $args --bundles app --config "$conf" \
    --config "{\"bundle\":{\"macOS\":{\"signingIdentity\":\"-\"}}$id_conf}"
}

case "$phase" in
  compile)
    preflight
    for t in aarch64-apple-darwin x86_64-apple-darwin; do
      rustc --print target-libdir --target "$t" >/dev/null 2>&1 || die "no Rust standard library for $t (rustup target add $t)"
    done
    rm -f "$target_dir"/*/release/key-probe "$target_dir"/*/release/studio-pack
    log "tauri build --no-bundle – Mac App Store edition, universal (Apple silicon + Intel)"
    CI=true npx tauri build --no-bundle --target universal-apple-darwin --config "$conf"
    bin="$target_dir/universal-apple-darwin/release/sozzini-studio"
    [ -f "$bin" ] || die "no universal binary at $bin"
    lipo -archs "$bin" | grep -qw arm64 && lipo -archs "$bin" | grep -qw x86_64 || die "binary is $(lipo -archs "$bin"), expected arm64 and x86_64"
    rm -rf "$target_dir/universal-apple-darwin/release/bundle/macos"
    bundle_adhoc universal-apple-darwin release
    app="$target_dir/universal-apple-darwin/release/bundle/macos/Socinus Studio.app"
    check_app "$app"
    log "package check (.app)"
    sh "$ROOT/scripts/release/check-bundle.sh" "$app"
    log "start in the App Sandbox"
    sh "$ROOT/scripts/release/smoke-appstore.sh" "$app"
    ;;

  adhoc)
    preflight_light
    if [ "$debug" = true ]; then
      bundle_adhoc "" debug
      app="$target_dir/debug/bundle/macos/Socinus Studio.app"
    else
      bundle_adhoc "" release
      app="$target_dir/release/bundle/macos/Socinus Studio.app"
    fi
    check_app "$app"
    log "ad-hoc sandboxed app: $app"
    codesign -d --entitlements :- "$app" 2>/dev/null | plutil -p - || true
    ;;

  sign)
    preflight
    : "${APPSTORE_APP_IDENTITY:?Apple Distribution identity}" "${APPSTORE_INSTALLER_IDENTITY:?Mac Installer Distribution identity}"
    : "${APPSTORE_PROFILE:?provisioning profile}" "${APPSTORE_BUILD_NUMBER:?build number}"
    case "$APPSTORE_BUILD_NUMBER" in *[!0-9]*|"") die "APPSTORE_BUILD_NUMBER must be a number" ;; esac
    bin="$target_dir/universal-apple-darwin/release/sozzini-studio"
    [ -f "$bin" ] || die "no compiled universal binary at $bin (job appstore-compile)"
    chmod 755 "$bin"
    work=$(mktemp -d "${TMPDIR:-/tmp}/appstore-sign.XXXXXX")
    trap 'rm -rf "$work"' EXIT

    log "provisioning profile"
    security cms -D -i "$APPSTORE_PROFILE" > "$work/profile.plist" || die "the provisioning profile cannot be decoded"
    pb() { /usr/libexec/PlistBuddy -c "Print :$1" "$work/profile.plist" 2>/dev/null; }
    app_id=$(pb 'Entitlements:com.apple.application-identifier')
    team=$(pb 'TeamIdentifier:0')
    bundle_id=$(node -p "require('$ROOT/src-tauri/tauri.conf.json').identifier")
    [ -n "$team" ] && [ "$app_id" = "$team.$bundle_id" ] || die "the profile is for '$app_id', expected '$team.$bundle_id'"
    pb 'ProvisionedDevices' >/dev/null && die "the profile lists devices: a development profile, not Mac App Store"
    pb 'ProvisionsAllDevices' >/dev/null && die "the profile is a Developer ID profile, not Mac App Store"
    expires=$(pb 'ExpirationDate')
    log "profile '$(pb Name)' for $app_id, expires $expires"

    # The checked-in entitlements plus the two identifiers App Store Connect requires.
    cp "$entitlements" "$work/entitlements.plist"
    /usr/libexec/PlistBuddy -c "Add :com.apple.application-identifier string $app_id" "$work/entitlements.plist"
    /usr/libexec/PlistBuddy -c "Add :com.apple.developer.team-identifier string $team" "$work/entitlements.plist"
    plutil -lint "$work/entitlements.plist" >/dev/null

    # Readable by everyone inside the bundle: App Store Connect rejects a 0600 profile (error 90255).
    cp "$APPSTORE_PROFILE" "$work/embedded.provisionprofile"
    chmod 644 "$work/embedded.provisionprofile"

    log "tauri bundle (app) – Mac App Store $short ($APPSTORE_BUILD_NUMBER), signing identity '$APPSTORE_APP_IDENTITY'"
    rm -rf "$target_dir/universal-apple-darwin/release/bundle/macos"
    override=$(node -e '
      const [ver, build, id, ent, prof] = process.argv.slice(1);
      process.stdout.write(JSON.stringify({ version: ver, bundle: { macOS: { signingIdentity: id, entitlements: ent, bundleVersion: build, files: { "embedded.provisionprofile": prof } } } }));
    ' "$short" "$APPSTORE_BUILD_NUMBER" "$APPSTORE_APP_IDENTITY" "$work/entitlements.plist" "$work/embedded.provisionprofile")
    CI=true npx tauri bundle --target universal-apple-darwin --bundles app --config "$conf" --config "$override"
    app="$target_dir/universal-apple-darwin/release/bundle/macos/Socinus Studio.app"
    check_app "$app"
    [ -f "$app/Contents/embedded.provisionprofile" ] || die "embedded.provisionprofile missing"
    codesign -d --entitlements :- "$app" 2>/dev/null | grep -q "<string>$app_id</string>" || die "application identifier missing in the signature"
    codesign -dvv "$app" 2>&1 | grep -q "^Authority=Apple Distribution\|^Authority=3rd Party Mac Developer Application" || die "not signed with an App Store distribution identity"
    plist="$app/Contents/Info.plist"
    [ "$(/usr/libexec/PlistBuddy -c 'Print :CFBundleShortVersionString' "$plist")" = "$short" ] || die "CFBundleShortVersionString is not $short"
    [ "$(/usr/libexec/PlistBuddy -c 'Print :CFBundleVersion' "$plist")" = "$APPSTORE_BUILD_NUMBER" ] || die "CFBundleVersion is not $APPSTORE_BUILD_NUMBER"
    lipo -archs "$app/Contents/MacOS/sozzini-studio" | grep -qw x86_64 || die "the .app is not universal"

    out=${SOZZINI_APPSTORE_DIR:-"$OUT_DIR/appstore"}
    mkdir -p "$out"
    pkg="$out/Socinus-Studio-$short-$APPSTORE_BUILD_NUMBER-MacAppStore.pkg"
    log "productbuild – $(basename "$pkg")"
    rm -f "$pkg"
    productbuild --component "$app" /Applications --sign "$APPSTORE_INSTALLER_IDENTITY" "$pkg"
    pkgutil --check-signature "$pkg" | tee /dev/stderr | grep -q 'Status: signed by a certificate trusted\|Status: signed by a developer certificate' \
      || die "the .pkg is not signed"
    log "package check (.pkg)"
    pkgutil --expand-full "$pkg" "$work/pkg"
    sh "$ROOT/scripts/release/check-bundle.sh" "$(find "$work/pkg" -maxdepth 3 -name 'Socinus Studio.app' -type d | head -1)"
    (cd "$out" && shasum -a 256 "$(basename "$pkg")" > "$(basename "$pkg").sha256")
    log "Mac App Store package: $pkg"
    ;;
esac
