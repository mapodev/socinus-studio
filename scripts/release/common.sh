# Shared helpers for the installer build scripts in scripts/release/ (sourced, not executed).
# See docs/BUILD-INSTALLERS.md.
set -eu

ROOT=$(cd "$(dirname "$0")/../.." && pwd)
VERSION=$(node -p "require('$ROOT/package.json').version")
# Artifacts live outside the repo (they contain the encrypted content package, ~1 GB each).
OUT_DIR=${SOZZINI_RELEASE_DIR:-"$HOME/Projekte/sozzini-studio-release/$VERSION"}
# Pipeline output with the plaintext library.db; only read by check-package for text samples.
PIPELINE_OUT=${SOZZINI_PIPELINE_OUT:-$HOME/Projekte/socinus-bible/.claude/worktrees/release-1.0.8/pipeline/out}
LIBRARY_DB=${SOZZINI_LIBRARY_DB:-"$PIPELINE_OUT/library.db"}
export CARGO_INCREMENTAL=0

log() { printf '\n==> %s\n' "$*"; }
die() { printf 'release: %s\n' "$*" >&2; exit 1; }

# Versions agree, key material and content package exist and belong to the same pack run.
preflight() {
  cd "$ROOT"
  conf_v=$(node -p "require('./src-tauri/tauri.conf.json').version")
  cargo_v=$(sed -n 's/^version = "\(.*\)"$/\1/p' src-tauri/Cargo.toml | head -1)
  [ "$conf_v" = "$VERSION" ] && [ "$cargo_v" = "$VERSION" ] \
    || die "version mismatch: package.json $VERSION, tauri.conf.json $conf_v, Cargo.toml $cargo_v"
  [ -f src-tauri/src/keys/material.generated.rs ] || die "src-tauri/src/keys/material.generated.rs missing (copy it from the checkout that packed content/)"
  [ -f content/bible.szdb ] && [ -f content/manifest.json ] || die "content/ is empty – run npm run pack or clone the package into content/"
  key_id=$(sed -n 's/.*BUILD_ID: &str = "\(.*\)";/\1/p' src-tauri/src/keys/material.generated.rs)
  pack_id=$(node -p "require('./content/manifest.json').buildId")
  [ "$key_id" = "$pack_id" ] || die "key material ($key_id) does not belong to content/ ($pack_id)"
  if [ "$(node -p "require('./content/manifest.json').materialReused")" = "true" ]; then
    echo "note: content/ was packed with reused key material (fine for previews, not for releases)"
  fi
  [ -f src-tauri/icons/Assets.car ] || die "src-tauri/icons/Assets.car missing – run scripts/build-macos-icon.sh"
  [ -f "$LIBRARY_DB" ] || die "plaintext library.db for check-package not found: $LIBRARY_DB (set SOZZINI_LIBRARY_DB)"
  git diff --quiet HEAD -- src src-tauri/src || echo "warning: uncommitted changes in src/ or src-tauri/src are part of this build"
  mkdir -p "$OUT_DIR"
}

# Copies an artifact into OUT_DIR under its release name and refreshes SHA256SUMS.
publish() {
  cp "$1" "$OUT_DIR/$2"
  (cd "$OUT_DIR" && shasum -a 256 $(ls | grep -v '^SHA256SUMS$' | grep -v '\.log$' | grep -v '^README') > SHA256SUMS)
  log "published $OUT_DIR/$2 ($(du -h "$OUT_DIR/$2" | cut -f1))"
}
