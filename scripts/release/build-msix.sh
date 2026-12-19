#!/bin/sh
# Microsoft Store package (MSIX) of the Store edition, on Windows itself (GitHub Actions runner, Git
# Bash, Windows SDK), after build-windows.sh native built the NSIS setup.
#
#   sh scripts/release/build-msix.sh
#
# 1. `tauri build --no-bundle --features store`: the same program without the updater (the Store
#    updates it; Settings and Help say so);
# 2. the files the NSIS setup installs (sozzini-studio.exe, WebView2Loader.dll if built, content\)
#    plus AppxManifest.xml (msix.mjs) in a layout folder; build-msix.ps1 draws the visual assets
#    from src-tauri/icons/icon.png, indexes them (makepri) and packs (makeappx);
# 3. package check (check-bundle.sh) and release tests stage bundle (smoke-msix.ps1: test-signed
#    install, MCP, GUI, AppData virtualisation);
# 4. publish as Socinus-Studio-<version>-Windows-x64.msix: unsigned, for Partner Center, which signs
#    it (docs/RELEASING.md "Microsoft Store").
. "$(dirname "$0")/common.sh"
preflight
command -v cygpath >/dev/null 2>&1 || die "build-msix.sh runs on Windows (Git Bash)"

target_dir=${CARGO_TARGET_DIR:-"$ROOT/src-tauri/target"}
name="Socinus-Studio-$VERSION-Windows-x64.msix"
log "tauri build --features store (Microsoft Store edition, no updater)"
(cd "$ROOT" && CI=true npx tauri build --no-bundle --features store)
exe="$target_dir/release/sozzini-studio.exe"
[ -f "$exe" ] || die "no $exe after the build"
# Only the Store edition has this text (its start log line, src-tauri/src/lib.rs).
grep -a -q 'Microsoft Store edition' "$exe" || die "$exe is not the Store edition"

work=$(mktemp -d "${TMPDIR:-/tmp}/build-msix.XXXXXX")
work=$(cygpath -m "$work")
trap 'rm -rf "$work"' EXIT INT TERM
layout="$work/layout"
mkdir -p "$layout"
cp "$exe" "$layout/"
[ ! -f "$target_dir/release/WebView2Loader.dll" ] || cp "$target_dir/release/WebView2Loader.dll" "$layout/"
cp -R "$ROOT/content" "$layout/content"
node "$ROOT/scripts/release/msix.mjs" manifest "$VERSION" "$layout/AppxManifest.xml"

log "MSIX (makepri, makeappx)"
powershell -NoProfile -ExecutionPolicy Bypass -File "$(cygpath -w "$ROOT/scripts/release/build-msix.ps1")" \
  -Layout "$(cygpath -w "$layout")" -Icon "$(cygpath -w "$ROOT/src-tauri/icons/icon.png")" -Out "$(cygpath -w "$work/$name")"
[ -f "$work/$name" ] || die "no MSIX package built"
rm -rf "$layout"

log "package check"
sh "$ROOT/scripts/release/check-bundle.sh" "$work/$name"
log "release tests (bundle)"
node "$ROOT/scripts/release-tests.mjs" bundle "$work/$name"
publish "$work/$name" "$name"
