# Shared helpers for the installer build scripts in scripts/release/ (sourced, not executed).
# See docs/BUILD-INSTALLERS.md.
set -eu

# Git Bash on Windows: `pwd -W` gives D:/a/… (Node cannot read /d/a/… paths); elsewhere plain pwd.
ROOT=$(cd "$(dirname "$0")/../.." && { pwd -W 2>/dev/null || pwd; })
VERSION=$(node -p "require('$ROOT/package.json').version")
# Artifacts live outside the repo (they contain the encrypted content package, ~1 GB each).
OUT_DIR=${SOZZINI_RELEASE_DIR:-"$HOME/Projekte/sozzini-studio-release/$VERSION"}
# Pipeline output with the plaintext library.db; only read by check-package for text samples.
PIPELINE_OUT=${SOZZINI_PIPELINE_OUT:-$HOME/Projekte/socinus-bible/.claude/worktrees/release-1.0.8/pipeline/out}
LIBRARY_DB=${SOZZINI_LIBRARY_DB:-"$PIPELINE_OUT/library.db"}
# CI builds (docs/BUILD-INSTALLERS.md "GitHub Actions") have no library.db: the package check takes
# its text samples and keys from this encrypted needles file instead (scripts/release/ci-needles.mjs).
CHECK_NEEDLES=${SOZZINI_CHECK_NEEDLES:-}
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
  [ "$(node -p "!!require('./content/manifest.json').idsFrom")" = "true" ] \
    || die "content/ was packed without --previous: notes and highlights of the users would move (docs/adr/0014)"
  if [ "$(node -p "require('./content/manifest.json').materialReused")" = "true" ]; then
    echo "note: content/ was packed with reused key material (fine for previews, not for releases)"
  fi
  [ -f src-tauri/icons/Assets.car ] || die "src-tauri/icons/Assets.car missing – run scripts/build-macos-icon.sh"
  if [ -n "$CHECK_NEEDLES" ]; then
    [ -f "$CHECK_NEEDLES" ] || die "SOZZINI_CHECK_NEEDLES is not a file: $CHECK_NEEDLES"
  else
    [ -f "$LIBRARY_DB" ] || die "plaintext library.db for check-package not found: $LIBRARY_DB (set SOZZINI_LIBRARY_DB)"
  fi
  git diff --quiet HEAD -- src src-tauri/src || echo "warning: uncommitted changes in src/ or src-tauri/src are part of this build"
  mkdir -p "$OUT_DIR"
}

# Updater signing (docs/UPDATER.md). The build never sees the private key: this removes every
# TAURI_SIGNING_* variable from the environment of the build (Tauri CLI, build.rs, Docker) and only
# remembers where the key is; `sign_update` signs the finished artifacts afterwards, on this Mac.
# Key: TAURI_SIGNING_PRIVATE_KEY (content), TAURI_SIGNING_PRIVATE_KEY_PATH or
# ~/.config/socinus-studio/updater.key; password: TAURI_SIGNING_PRIVATE_KEY_PASSWORD or the file
# <key>.password. Key and password files must be readable by their owner only (chmod 600).
# Sets UPDATER_ARTIFACTS (true/false); without a key the installers are built but cannot be offered
# as an update. SOZZINI_UPDATER_SIGN=later (GitHub Actions): the build jobs never get the key; they
# publish the unsigned updater packages and the release job signs them (scripts/release/ci-assemble.sh).
updater_signing() {
  if [ "${SOZZINI_UPDATER_SIGN:-}" = later ]; then
    unset TAURI_SIGNING_PRIVATE_KEY TAURI_SIGNING_PRIVATE_KEY_PATH TAURI_SIGNING_PRIVATE_KEY_PASSWORD
    UPDATER_ARTIFACTS=true
    UPDATER_SIGN_LATER=true
    log "updater artifacts: published unsigned, signed by the release job"
    return 0
  fi
  UPDATER_KEY_CONTENT=${TAURI_SIGNING_PRIVATE_KEY:-}
  UPDATER_KEY=${TAURI_SIGNING_PRIVATE_KEY_PATH:-"$HOME/.config/socinus-studio/updater.key"}
  UPDATER_PASSWORD=${TAURI_SIGNING_PRIVATE_KEY_PASSWORD:-}
  unset TAURI_SIGNING_PRIVATE_KEY TAURI_SIGNING_PRIVATE_KEY_PATH TAURI_SIGNING_PRIVATE_KEY_PASSWORD
  if [ -z "$UPDATER_KEY_CONTENT" ] && [ -f "$UPDATER_KEY" ]; then
    owner_only "$UPDATER_KEY"
    if [ -z "$UPDATER_PASSWORD" ] && [ -f "$UPDATER_KEY.password" ]; then
      owner_only "$UPDATER_KEY.password"
      UPDATER_PASSWORD=$(cat "$UPDATER_KEY.password")
    fi
  elif [ -z "$UPDATER_KEY_CONTENT" ]; then
    UPDATER_ARTIFACTS=false
    echo "warning: no updater key (~/.config/socinus-studio/updater.key) – this build cannot be offered as an update"
    return 0
  fi
  UPDATER_ARTIFACTS=true
  log "updater artifacts: signed after the build"
}

# Dies unless only the owner may read and write the file (mode 600).
owner_only() {
  [ "$(ls -ln "$1" | cut -c2-10)" = "rw-------" ] || die "$1 must be readable by its owner only: chmod 600 '$1'"
}

# With updater signing on, signs an artifact for this version (`<file>.sig`, the version bound into
# the signed trusted comment for `requireSignedVersion`) and copies the signature into OUT_DIR as
# `<name>.sig` (call before `publish <file> <name>`, so SHA256SUMS lists it). The key and password
# reach only the signer process. The stable names are the ones make-latest-json.mjs expects.
# The password stays in the signer's environment: `tauri signer sign` (2.x) reads it only from
# `-p` (visible in the process list) or TAURI_SIGNING_PRIVATE_KEY_PASSWORD, not from a file or stdin.
sign_update() {
  [ "$UPDATER_ARTIFACTS" = true ] || return 0
  [ "${UPDATER_SIGN_LATER:-}" = true ] && return 0
  rm -f "$1.sig"
  if [ -n "$UPDATER_KEY_CONTENT" ]; then
    (cd "$ROOT" && TAURI_SIGNING_PRIVATE_KEY=$UPDATER_KEY_CONTENT TAURI_SIGNING_PRIVATE_KEY_PASSWORD=$UPDATER_PASSWORD \
      npx tauri signer sign --app-version "$VERSION" "$1" >/dev/null)
  else
    (cd "$ROOT" && TAURI_SIGNING_PRIVATE_KEY_PASSWORD=$UPDATER_PASSWORD \
      npx tauri signer sign -f "$UPDATER_KEY" --app-version "$VERSION" "$1" >/dev/null)
  fi
  [ -s "$1.sig" ] || die "updater signature missing: $1.sig"
  node -e 'const [f, v] = process.argv.slice(1); const c = Buffer.from(require("fs").readFileSync(f, "utf8"), "base64").toString().split("\n").find((l) => l.startsWith("trusted comment:")) ?? ""; if (!c.split("\t").includes(`version:${v}`)) { console.error(`no version:${v} in ${f}`); process.exit(1); }' "$1.sig" "$VERSION" \
    || die "signature of $1 is not bound to version $VERSION"
  cp "$1.sig" "$OUT_DIR/$2.sig"
}

# SHA-256 list in `shasum -a 256` format (Git Bash on Windows has sha256sum only).
sha256_list() {
  if command -v shasum >/dev/null 2>&1; then shasum -a 256 "$@"; else sha256sum "$@"; fi
}

# Copies an artifact into OUT_DIR under its release name and refreshes SHA256SUMS.
publish() {
  cp "$1" "$OUT_DIR/$2"
  (cd "$OUT_DIR" && sha256_list $(ls | grep -v '^SHA256SUMS$' | grep -v '\.log$' | grep -v '^README' | grep -v '^latest\.json$') > SHA256SUMS)
  log "published $OUT_DIR/$2 ($(du -h "$OUT_DIR/$2" | cut -f1))"
}
