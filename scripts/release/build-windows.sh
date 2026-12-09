#!/bin/sh
# Windows x64 installer (NSIS setup .exe), cross-built in Docker on macOS or Linux.
#
#   sh scripts/release/build-windows.sh [msvc|gnu]     (default: msvc)
#
# msvc: cargo-xwin, the toolchain Tauri documents for cross builds.
# gnu:  mingw-w64; fallback if a C dependency cannot be built for msvc outside Windows.
# The installer is unsigned (no Authenticode certificate): SmartScreen warns on first start.
# Cargo target dir: WINDOWS_TARGET_DIR, default <CARGO_TARGET_DIR or src-tauri/target>/windows-<abi>.
# Updater: with the updater key (common.sh `updater_signing`) the setup .exe is signed on the host
# after the build (`.exe.sig`) and doubles as the update package; the key never enters the container.
. "$(dirname "$0")/common.sh"
preflight
updater_signing

abi=${1:-msvc}
case "$abi" in
  msvc) triple=x86_64-pc-windows-msvc; runner="--runner cargo-xwin" ;;
  gnu) triple=x86_64-pc-windows-gnu; runner="" ;;
  *) die "abi must be msvc or gnu" ;;
esac
docker info >/dev/null 2>&1 || die "Docker is not running"
target_dir=${WINDOWS_TARGET_DIR:-"${CARGO_TARGET_DIR:-$ROOT/src-tauri/target}/windows-$abi"}
mkdir -p "$target_dir"

if [ "${SKIP_FRONTEND:-0}" != 1 ]; then
  log "frontend (host)"
  (cd "$ROOT" && npm run build)
fi

log "image sozzini-studio-windows"
docker build -t sozzini-studio-windows -f "$ROOT/scripts/release/windows.Dockerfile" "$ROOT/scripts/release"

log "tauri build (nsis) – $triple"
rm -rf "$target_dir/$triple/release/bundle"
# tauri-cli on a Linux host looks for an appindicator library (tray-icon feature) even when the
# target is Windows, and panics without one; TAURI_LINUX_AYATANA_APPINDICATOR answers it.
# shellcheck disable=SC2086
# Fat LTO of the app binary needs more memory than the default 8 GB Docker VM has (SIGKILL in
# the final link since 0.3.0); thin LTO fits. CONTAINER_LTO=fat restores the host profile.
docker run --rm \
  -v "$ROOT":/src -v "$target_dir":/target \
  -v sozzini-cargo-registry-win:/usr/local/cargo/registry -v sozzini-xwin-cache:/root/.cache/cargo-xwin \
  -e CARGO_TARGET_DIR=/target -e CARGO_PROFILE_RELEASE_LTO="${CONTAINER_LTO:-thin}" -e XWIN_ACCEPT_LICENSE=1 -e TAURI_LINUX_AYATANA_APPINDICATOR=1 \
  -w /src sozzini-studio-windows \
  tauri build $runner --target "$triple" --bundles nsis \
  --config "{\"build\":{\"beforeBuildCommand\":\"\"}}"

exe=$(ls "$target_dir/$triple/release/bundle/nsis/"*.exe | head -1)
[ -f "$exe" ] || die "no NSIS installer built"

log "package check"
sh "$ROOT/scripts/release/check-bundle.sh" "$exe"

sign_update "$exe" "Socinus-Studio-$VERSION-Windows-x64-setup.exe"
publish "$exe" "Socinus-Studio-$VERSION-Windows-x64-setup.exe"
