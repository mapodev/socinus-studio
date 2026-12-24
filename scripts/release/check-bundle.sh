#!/bin/sh
# Unpacks one built artifact and runs scripts/check-package.mjs on its contents, plus two checks of
# its own: no key-material source file and no plaintext SQLite file next to the encrypted *.szdb
# (except the open data package open.sqlite, ADR 0006, whose schema check-package.mjs checks).
#
#   sh scripts/release/check-bundle.sh <.app | .dmg | .deb | .AppImage | .exe | .msix | directory>
#
# .AppImage, .exe and .msix (a zip) are unpacked in a throw-away Docker container (squashfs-tools, 7-Zip), so this
# also works on macOS; without Docker (Windows runners) or with SOZZINI_EXTRACT=local the local
# `7z` / `unsquashfs` + python3 do it. Text samples come from the plaintext library.db
# (SOZZINI_LIBRARY_DB) or, on CI runners, from the encrypted needles file SOZZINI_CHECK_NEEDLES.
# Exit code 1 on any finding.
. "$(dirname "$0")/common.sh"
. "$ROOT/scripts/release/unmount.sh"
cd "$ROOT"
if [ -n "$CHECK_NEEDLES" ]; then
  [ -f "$CHECK_NEEDLES" ] || die "needles file not found: $CHECK_NEEDLES"
else
  [ -f "$LIBRARY_DB" ] || die "plaintext library.db not found: $LIBRARY_DB (set SOZZINI_LIBRARY_DB)"
fi
extract=${SOZZINI_EXTRACT:-}
if [ -z "$extract" ]; then
  # Docker with Linux containers (Windows runners have Docker for Windows containers only).
  if [ "$(docker info --format '{{.OSType}}' 2>/dev/null)" = linux ]; then extract=docker; else extract=local; fi
fi
target=$1
[ -e "$target" ] || die "not found: $target"
work=$(mktemp -d "${TMPDIR:-/tmp}/check-bundle.XXXXXX")
# Git Bash: a mixed path (C:/…) that both its tools and native programs (node, 7z) understand.
if command -v cygpath >/dev/null 2>&1; then work=$(cygpath -m "$work"); fi
mnt=""
cleanup() {
  status=$?
  remove_work "$work" "$mnt"
  require_finished "$status"
}
trap cleanup EXIT INT TERM

extract_image() {
  docker image inspect sozzini-extract >/dev/null 2>&1 || docker build -q -t sozzini-extract - <<'EOF'
FROM debian:bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends squashfs-tools p7zip-full python3 && rm -rf /var/lib/apt/lists/*
EOF
}

case "$target" in
  *.dmg)
    mnt="$work/mnt"
    mkdir -p "$mnt"
    hdiutil attach -quiet -readonly -nobrowse -mountpoint "$mnt" "$target"
    dir="$mnt"
    ;;
  *.deb)
    mkdir -p "$work/deb" "$work/root"
    (cd "$work/deb" && ar x "$target")
    tar -xf "$work"/deb/data.tar.* -C "$work/root"
    dir="$work/root"
    ;;
  *.AppImage)
    # The squashfs image starts right after the ELF runtime (end of its section header table).
    if [ "$extract" = local ]; then
      off=$(python3 -I -c "
import struct,sys
d=open(sys.argv[1],'rb').read(64)
shoff,=struct.unpack_from('<Q',d,0x28); shentsize,shnum=struct.unpack_from('<HH',d,0x3A)
print(shoff+shentsize*shnum)" "$target")
      unsquashfs -q -n -o "$off" -d "$work/root" "$target" >/dev/null
      chmod -R u+rwX "$work/root"
    else
      extract_image
      # Extracted as root in the container: hand the files back to this user (Linux hosts), or the
      # cleanup cannot remove them.
      docker run --rm -e HOST_IDS="$(id -u):$(id -g)" -v "$(cd "$(dirname "$target")" && pwd)":/in:ro -v "$work":/out sozzini-extract sh -c '
        f="/in/$1"
        off=$(python3 -c "
import struct,sys
d=open(sys.argv[1],\"rb\").read(64)
shoff,=struct.unpack_from(\"<Q\",d,0x28); shentsize,shnum=struct.unpack_from(\"<HH\",d,0x3A)
print(shoff+shentsize*shnum)" "$f")
        unsquashfs -q -n -o "$off" -d /out/root "$f" && chmod -R u+rwX /out/root && chown -R "$HOST_IDS" /out/root' _ "$(basename "$target")"
    fi
    dir="$work/root"
    ;;
  *.exe | *.msix)
    if [ "$extract" = local ]; then
      7z x -y -bd "-o$work/root" "$target" >/dev/null
    else
      extract_image
      docker run --rm -e HOST_IDS="$(id -u):$(id -g)" -v "$(cd "$(dirname "$target")" && pwd)":/in:ro -v "$work":/out sozzini-extract \
        sh -c '7z x -y -bd -o/out/root "/in/$1" >/dev/null && chown -R "$HOST_IDS" /out/root' _ "$(basename "$target")"
    fi
    dir="$work/root"
    ;;
  *)
    dir="$target"
    ;;
esac

log "check-bundle: $target"
n_szdb=$(find "$dir" -name '*.szdb' | wc -l | tr -d ' ')
[ "$n_szdb" -gt 0 ] || die "no *.szdb in $target (content package missing)"
if find "$dir" -name 'material.generated.rs' -o -name '*.rs' -o -name 'library.db' -o -name 'bible.db' | grep .; then
  die "source or plaintext database file inside $target"
fi
# Build tools must never ship: key-probe prints the content keys (Cargo feature "tools").
if find "$dir" -name 'key-probe*' -o -name 'studio-pack*' | grep .; then
  die "build tool binary inside $target"
fi
if [ -n "$CHECK_NEEDLES" ]; then
  node scripts/check-package.mjs "$dir" --needles "$CHECK_NEEDLES"
else
  node scripts/check-package.mjs "$dir" --library "$LIBRARY_DB" --samples "${SOZZINI_CHECK_SAMPLES:-300}"
fi
echo "check-bundle: $target clean ($n_szdb encrypted content files)"
finished=1
