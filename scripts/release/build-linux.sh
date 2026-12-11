#!/bin/sh
# Linux installers (AppImage + .deb) built in Docker.
#
#   sh scripts/release/build-linux.sh [arm64|amd64]     (default: arm64)
#
# arm64 runs natively on Apple silicon; amd64 runs emulated (Rosetta/QEMU in Docker Desktop) and
# takes several times longer. The frontend (dist/) is built on the host so the container needs no
# node_modules; the repo is mounted at /src, the Cargo target dir is a host folder so it can be
# deleted afterwards (LINUX_TARGET_DIR, default <CARGO_TARGET_DIR or src-tauri/target>/linux-<arch>).
# The cargo registry is a Docker volume, or the host folder LINUX_CARGO_REGISTRY (GitHub Actions
# caches it between runs).
# Updater: with the updater key (common.sh `updater_signing`) the AppImage is signed on the host
# after the build (`.AppImage.sig`) and doubles as the update package; the key never enters the
# container. `.deb` installs are not replaced in place: the app shows a notice with the download page.
. "$(dirname "$0")/common.sh"
preflight
updater_signing

arch=${1:-arm64}
case "$arch" in
  arm64) rust_arch=aarch64 ;;
  amd64) rust_arch=x86_64 ;;
  *) die "arch must be arm64 or amd64" ;;
esac
docker info >/dev/null 2>&1 || die "Docker is not running"
target_dir=${LINUX_TARGET_DIR:-"${CARGO_TARGET_DIR:-$ROOT/src-tauri/target}/linux-$arch"}
mkdir -p "$target_dir"

if [ "${SKIP_FRONTEND:-0}" != 1 ]; then
  log "frontend (host)"
  (cd "$ROOT" && npm run build)
fi

log "image sozzini-studio-linux:$arch"
docker build --platform "linux/$arch" -t "sozzini-studio-linux:$arch" -f "$ROOT/scripts/release/linux.Dockerfile" "$ROOT/scripts/release"

# BUNDLES=deb skips the AppImage: under amd64 emulation on Apple silicon linuxdeploy's
# appimage plugin fails with "Exec format error" (AppImage magic bytes in the ELF header).
bundles=${BUNDLES:-appimage,deb}
log "tauri build ($bundles) – linux/$arch"
rm -rf "$target_dir/release/bundle"
# Fat LTO of the app binary needs more memory than the default 8 GB Docker VM has (SIGKILL in
# the final link since 0.3.0); thin LTO fits. CONTAINER_LTO=fat restores the host profile.
docker run --rm --platform "linux/$arch" \
  -v "$ROOT":/src -v "$target_dir":/target -v "${LINUX_CARGO_REGISTRY:-sozzini-cargo-registry-$arch}":/usr/local/cargo/registry \
  -e CARGO_TARGET_DIR=/target -e CARGO_PROFILE_RELEASE_LTO="${CONTAINER_LTO:-thin}" \
  -w /src "sozzini-studio-linux:$arch" \
  tauri build --bundles "$bundles" \
  --config "{\"build\":{\"beforeBuildCommand\":\"\"}}"

bundle="$target_dir/release/bundle"
# Release tests, stage bundle (docs/RELEASE.md), before anything is published: the .deb (MCP tools,
# GUI under Xvfb) and the AppImage (MCP tools) in Docker. The GUI test needs the .deb.
deb=$(ls "$bundle/deb"/*.deb 2>/dev/null | head -1)
[ -f "$deb" ] || die "release tests need the .deb bundle (BUNDLES must contain deb)"
image=$(ls "$bundle/appimage"/*.AppImage 2>/dev/null | head -1)
log "release tests (bundle)"
if [ -f "$image" ]; then
  node "$ROOT/scripts/release-tests.mjs" bundle "$deb" "$image"
else
  node "$ROOT/scripts/release-tests.mjs" bundle "$deb"
fi

log "package check"
for kind in deb appimage; do
  case ",$bundles," in *",$kind,"*) ;; *) continue ;; esac
  file=$(ls "$bundle/$kind"/*.* 2>/dev/null | grep -E '\.(deb|AppImage)$' | head -1)
  [ -f "$file" ] || die "$kind bundle missing in $bundle"
  sh "$ROOT/scripts/release/check-bundle.sh" "$file"
  case "$kind" in
    deb) publish "$file" "Socinus-Studio-$VERSION-Linux-$arch.deb" ;;
    appimage)
      sign_update "$file" "Socinus-Studio-$VERSION-Linux-$rust_arch.AppImage"
      publish "$file" "Socinus-Studio-$VERSION-Linux-$rust_arch.AppImage" ;;
  esac
done

