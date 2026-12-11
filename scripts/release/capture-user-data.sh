#!/bin/sh
# Captures the app data folder a PUBLISHED macOS build creates on its first start, for the upgrade
# fixtures of the release tests (src-tauri/src/user/fixtures/, docs/RELEASE.md "Release tests").
#
#   sh scripts/release/capture-user-data.sh <Socinus-Studio-<v>-macOS-<arch>.dmg> <out dir> [timeout s]
#
# Starts the app of the .dmg once with a throw-away HOME (never the real user data) and
# SOZZINI_BUDGET_EXIT=1, so it quits by itself as soon as the first chapter is readable, then copies
# its app data folder (user.db at that version's schema, sessions.json, windows.json, …) to <out dir>.
# Takes the machine-wide app lock (at most one Socinus Studio instance; SOZZINI_APP_LOCK, default
# ~/Projekte/sozzini-studio-targets/app.lock) and refuses to run while a release build
# runs (the single-instance plugin would hand the launch over to it).
#
# The fixture (src-tauri/src/user/fixtures/user-<version>.sql) is then `sqlite3 <out>/user.db .dump`
# after inserting test rows in that version's schema (its header names the steps).
set -eu
dmg=$1
out=$2
limit=${3:-120}
lock=${SOZZINI_APP_LOCK:-$HOME/Projekte/sozzini-studio-targets/app.lock}
[ -d "$(dirname "$lock")" ] || { echo "capture: no folder for the app lock $lock" >&2; exit 1; }
work=$(cd "$(mktemp -d "${TMPDIR:-/tmp}/capture-user.XXXXXX")" && pwd -P)
mnt="$work/mnt"
pid=""
locked=""
cleanup() {
  [ -n "$pid" ] && kill "$pid" 2>/dev/null || true
  hdiutil detach -quiet "$mnt" 2>/dev/null || true
  rm -rf "$work"
  [ -n "$locked" ] && rmdir "$lock" 2>/dev/null || true
}
trap cleanup EXIT INT TERM

pgrep -f "Socinus Studio.app/Contents/MacOS/" >/dev/null && { echo "capture: a Socinus Studio is running – quit it first" >&2; exit 1; }
until mkdir "$lock" 2>/dev/null; do echo "capture: waiting for $lock"; sleep 20; done
locked=1

mkdir -p "$mnt" "$work/home"
hdiutil attach -quiet -readonly -nobrowse -mountpoint "$mnt" "$dmg"
app="$mnt/Socinus Studio.app"
bin="$app/Contents/MacOS/$(ls "$app/Contents/MacOS/" | head -1)"
HOME="$work/home" SOZZINI_BUDGET=1 SOZZINI_BUDGET_EXIT=1 "$bin" > "$work/out.log" 2>&1 &
pid=$!
t=0
while kill -0 "$pid" 2>/dev/null && [ "$t" -lt "$limit" ]; do
  sleep 1
  t=$((t + 1))
done
if kill -0 "$pid" 2>/dev/null; then
  kill "$pid"
fi
wait "$pid" 2>/dev/null || true
pid=""
grep -q '^STARTUP|chapter-ready|' "$work/out.log" || { echo "capture: the app never showed a chapter" >&2; tail -30 "$work/out.log" >&2; exit 1; }
data="$work/home/Library/Application Support/de.mapodev.socinusstudio"
[ -f "$data/user.db" ] || { echo "capture: no user.db in $data" >&2; exit 1; }
mkdir -p "$out"
cp -R "$data"/. "$out"/
echo "capture: $(ls "$out" | tr '\n' ' ')"
echo "capture: schema version $(sqlite3 "$out/user.db" 'SELECT max(version) FROM schema_version')"
