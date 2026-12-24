#!/bin/sh
# Release job of .github/workflows/release.yml: collects the artifacts of the build jobs, signs the
# updater packages with the minisign key (the only place the key is used in CI), writes SHA256SUMS and
# latest.json and verifies the result against the updater key of the previous published version.
#
#   SOZZINI_RELEASE_DIR=<release dir> TAURI_SIGNING_PRIVATE_KEY=… TAURI_SIGNING_PRIVATE_KEY_PASSWORD=… \
#     sh scripts/release/ci-assemble.sh <artifacts dir>
#
# <artifacts dir> holds one folder per build job (actions/download-artifact), each with its files and
# the SHA256SUMS the job wrote; every folder is checked against its SHA256SUMS first. Files are moved,
# not copied (each is ~1 GB). Notes for latest.json: the CHANGELOG.md section of the version, or for a
# test version (pre-release suffix) a fixed line.
. "$(dirname "$0")/common.sh"
# Byte order for every sort and comparison below.
export LC_ALL=C
[ -d "${1:-}" ] || die "no artifacts dir: ${1:-}"
in_dir=$(cd "$1" && pwd)
cd "$ROOT"
[ -n "${TAURI_SIGNING_PRIVATE_KEY:-}" ] || die "TAURI_SIGNING_PRIVATE_KEY is empty (secret TAURI_UPDATER_KEY)"
unset SOZZINI_UPDATER_SIGN
updater_signing
mkdir -p "$OUT_DIR"
[ -z "$(ls -A "$OUT_DIR")" ] || die "$OUT_DIR is not empty"

# Exactly these files from exactly these build jobs: nothing else is signed or published.
expected_files() {
  case "$1" in
    build-macOS-aarch64) echo "Socinus-Studio-$VERSION-macOS-aarch64.dmg Socinus-Studio-$VERSION-macOS-aarch64.app.tar.gz" ;;
    build-macOS-x86_64) echo "Socinus-Studio-$VERSION-macOS-x86_64.dmg Socinus-Studio-$VERSION-macOS-x86_64.app.tar.gz" ;;
    build-Windows-x64) echo "Socinus-Studio-$VERSION-Windows-x64-setup.exe Socinus-Studio-$VERSION-Windows-x64.msix" ;;
    build-Linux-amd64) echo "Socinus-Studio-$VERSION-Linux-amd64.deb Socinus-Studio-$VERSION-Linux-x86_64.AppImage" ;;
    build-Linux-arm64) echo "Socinus-Studio-$VERSION-Linux-arm64.deb Socinus-Studio-$VERSION-Linux-aarch64.AppImage" ;;
    *) return 1 ;;
  esac
}
jobs=$(ls "$in_dir" | sort | tr '\n' ' ')
[ "$jobs" = "build-Linux-amd64 build-Linux-arm64 build-Windows-x64 build-macOS-aarch64 build-macOS-x86_64 " ] \
  || die "expected the artifacts of the five build jobs, got: $jobs"

for job in "$in_dir"/*/; do
  name_job=$(basename "$job")
  log "artifact $name_job"
  want=$(expected_files "$name_job" | tr ' ' '\n' | sort | tr '\n' ' ')
  have=$(ls "$job" | grep -v '^SHA256SUMS$' | sort | tr '\n' ' ')
  listed=$(awk '{ sub(/^\*/, "", $2); print $2 }' "$job/SHA256SUMS" | sort | tr '\n' ' ')
  [ "$have" = "$want" ] || die "$name_job: files are '$have', expected '$want'"
  [ "$listed" = "$want" ] || die "$name_job: SHA256SUMS lists '$listed', expected '$want'"
  (cd "$job" && sha256_list -c SHA256SUMS) || die "$name_job: files do not match the SHA256SUMS of the build job"
  for name in $want; do
    f="$job$name"
    [ -f "$f" ] && [ ! -L "$f" ] || die "$name in $name_job is not a regular file"
    case "$name" in
      *.app.tar.gz | *-setup.exe | *.AppImage)
        sign_update "$f" "$name"
        rm -f "$f.sig" ;;
    esac
    [ ! -e "$OUT_DIR/$name" ] || die "$name comes from two build jobs"
    mv "$f" "$OUT_DIR/$name"
  done
done

(cd "$OUT_DIR" && sha256_list $(ls | grep -v '^SHA256SUMS$' | grep -v '^latest\.json$') > SHA256SUMS)
log "SHA256SUMS: $(wc -l < "$OUT_DIR/SHA256SUMS" | tr -d ' ') files"

notes=$(node -e 'import("./scripts/release/make-latest-json.mjs").then((m) => process.stdout.write(m.changelogNotes(require("fs").readFileSync("CHANGELOG.md", "utf8"), process.argv[1])))' "$VERSION")
notes_file=${RUNNER_TEMP:-${TMPDIR:-/tmp}}/latest-notes.md
if [ -n "$notes" ]; then
  printf '%s\n' "$notes" > "$notes_file"
else
  case "$VERSION" in
    *-*) printf 'Test build %s (GitHub Actions). Not for distribution.\n' "$VERSION" > "$notes_file" ;;
    *) die "CHANGELOG.md has no section for $VERSION" ;;
  esac
fi
node scripts/release/make-latest-json.mjs --dir "$OUT_DIR" --notes-file "$notes_file"
log "verify updater release (signatures against the previous version's key, SHA256SUMS)"
node scripts/release/verify-updater.mjs --dir "$OUT_DIR" --version "$VERSION"
