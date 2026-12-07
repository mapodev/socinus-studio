#!/bin/sh
# Linux installers (AppImage + .deb) built in Docker.
#
#   sh scripts/release/build-linux.sh [arm64|amd64]     (default: arm64)
#
# arm64 runs natively on Apple silicon; amd64 runs emulated (Rosetta/QEMU in Docker Desktop) and
# takes several times longer. The frontend (dist/) is built on the host so the container needs no
# node_modules; the repo is mounted at /src, the Cargo target dir is a host folder so it can be
# deleted afterwards (LINUX_TARGET_DIR, default <CARGO_TARGET_DIR or src-tauri/target>/linux-<arch>).
. "$(dirname "$0")/common.sh"
preflight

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
docker run --rm --platform "linux/$arch" \
  -v "$ROOT":/src -v "$target_dir":/target -v "sozzini-cargo-registry-$arch":/usr/local/cargo/registry \
  -e CARGO_TARGET_DIR=/target -w /src "sozzini-studio-linux:$arch" \
  tauri build --bundles "$bundles" --config '{"build":{"beforeBuildCommand":""}}'

bundle="$target_dir/release/bundle"
log "package check"
for kind in deb appimage; do
  case ",$bundles," in *",$kind,"*) ;; *) continue ;; esac
  file=$(ls "$bundle/$kind"/*.* 2>/dev/null | grep -E '\.(deb|AppImage)$' | head -1)
  [ -f "$file" ] || die "$kind bundle missing in $bundle"
  sh "$ROOT/scripts/release/check-bundle.sh" "$file"
  case "$kind" in
    deb) publish "$file" "Socinus-Studio-$VERSION-Linux-$arch.deb" ;;
    appimage) publish "$file" "Socinus-Studio-$VERSION-Linux-$rust_arch.AppImage" ;;
  esac
done
