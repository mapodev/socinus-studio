#!/bin/sh
# Launch smoke test of a built macOS bundle (.app or .dmg), without any synthetic input.
#
#   sh scripts/release/smoke-macos.sh <Socinus Studio.app | .dmg> [timeout seconds, default 90]
#
# Starts the app binary with a throw-away HOME (own user.db, session and settings, the real user data
# stays untouched) and SOZZINI_BUDGET=1, so it prints its startup stages (src-tauri/src/commands/perf.rs).
# `chapter-ready` is only reached when the content package opened and the reader shows verses;
# with SOZZINI_BUDGET_EXIT=1 the app then quits by itself. Fails if a Socinus Studio with the
# release identifier already runs (the single-instance plugin would hand the launch over to it).
# Before the GUI start the binary runs once as MCP server and must return John 3:16 and hits from
# the works (content found and decrypted; protected text goes through the guard).
# Release tests (docs/RELEASE.md): the MCP probe calls every tool with expected results on a user.db
# of 0.3.1 (mcp_probe.py --data-dir/--seed), and a second GUI start runs on the data folder of
# 0.3.1 with the shelf request that broke every import in 0.3.1 (old_data_probe.py).
set -eu
. "$(dirname "$0")/unmount.sh"
# What the bundle finds must be its own: no content, data folder or screenshot mode from the shell.
unset SOZZINI_CONTENT_DIR SOZZINI_DATA_DIR SOZZINI_SHOTS SOZZINI_QA_DIR
target=$1
limit=${2:-90}
# Physical path: Tauri refuses an executable path containing a symlink (/var -> /private/var) and
# then finds no resource dir, i.e. no content.
work=$(cd "$(mktemp -d "${TMPDIR:-/tmp}/smoke-macos.XXXXXX")" && pwd -P)
mnt=""
cleanup() {
  status=$?
  [ -n "${pid:-}" ] && kill "$pid" 2>/dev/null || true
  remove_work "$work" "$mnt"
  require_finished "$status"
}
trap cleanup EXIT INT TERM

case "$target" in
  *.dmg)
    mnt="$work/mnt"
    mkdir -p "$mnt"
    hdiutil attach -quiet -readonly -nobrowse -mountpoint "$mnt" "$target"
    app="$mnt/Socinus Studio.app"
    ;;
  *) app=$target ;;
esac
bin=$(ls "$app/Contents/MacOS/" | head -1)
pgrep -f "Socinus Studio.app/Contents/MacOS/$bin\$" >/dev/null && { echo "smoke: a release Socinus Studio is already running" >&2; exit 1; }

echo "smoke: codesign"
codesign --verify --deep --strict "$app"
echo "smoke: Gatekeeper (expected to reject ad-hoc signed builds): $(spctl --assess --type execute "$app" 2>&1 || true)"

# The runners are newer than the oldest macOS the app supports, so a start proves nothing about it:
# functions of CoreAudio from macOS 14.2 (`cpal`) must be weak imports (src-tauri/build.rs).
if nm -arch all -mu "$app/Contents/MacOS/$bin" 2>/dev/null | grep 'ProcessTap' | grep -v ' weak external '; then
  echo "smoke: FAILED – the app needs functions that macOS 12 to 14.1 do not have" >&2
  exit 1
fi

mkdir -p "$work/home"

# 1. Headless: the same binary as MCP server (`--mcp`, docs/MCP.md) reads John 3:16 and searches the
#    works. Needs no window, so it also works while the screen is locked.
data="$work/home/Library/Application Support/de.mapodev.socinusstudio"
mkdir -p "$data"
echo '{"enabled":true}' > "$data/mcp.json"
here=$(cd "$(dirname "$0")" && pwd)
fixture="$here/../../src-tauri/src/user/fixtures/user-0.3.1.sql"
echo "smoke: MCP (--mcp) – bible_passage + search_works"
HOME="$work/home" python3 -I "$here/mcp_probe.py" "$app/Contents/MacOS/$bin"
echo "smoke: MCP (--mcp) – every tool, user.db of 0.3.1"
HOME="$work/home" python3 -I "$here/mcp_probe.py" --data-dir "$work/mcp-data" --seed "$fixture" "$app/Contents/MacOS/$bin"

# 2. GUI: startup stages up to the first readable chapter.
HOME="$work/home" SOZZINI_BUDGET=1 SOZZINI_BUDGET_EXIT=1 "$app/Contents/MacOS/$bin" > "$work/out.log" 2>&1 &
pid=$!
t=0
while kill -0 "$pid" 2>/dev/null && [ "$t" -lt "$limit" ]; do
  sleep 1
  t=$((t + 1))
done
if kill -0 "$pid" 2>/dev/null; then
  echo "smoke: still running after ${limit}s – stopping it"
  kill "$pid"
fi
wait "$pid" 2>/dev/null || true
pid=""
grep '^STARTUP|' "$work/out.log" || true
if grep -q '^STARTUP|chapter-ready|' "$work/out.log"; then
  start=$(grep '^STARTUP|setup-start|' "$work/out.log" | cut -d'|' -f3)
  ready=$(grep '^STARTUP|chapter-ready|' "$work/out.log" | cut -d'|' -f3)
  echo "smoke: OK – content opened, first chapter readable $((ready - start)) ms after setup start"
  [ -f "$work/home/Library/Application Support/de.mapodev.socinusstudio/user.db" ] && echo "smoke: user.db created in the temporary HOME"
else
  # Seen when the content package was not found: content-ready then follows content-start at once
  # and the reader stays empty (e.g. launched through a path containing a symlink).
  echo "smoke: FAILED – no chapter-ready stage; app output:" >&2
  tail -40 "$work/out.log" >&2
  exit 1
fi

# 3. GUI on the data folder of 0.3.1 (own HOME): upgrade with every row kept, and no replay of the
#    saved shelf request (issue #16). The window stays open some seconds after the first chapter so
#    the shelf mounts and the workspace is saved again, then the app is asked to quit.
old="$work/old"
odata="$old/Library/Application Support/de.mapodev.socinusstudio"
mkdir -p "$old/Documents/Trinität"
shelf_file="$old/Documents/Trinität/NT Die Formen des Gestzes.docx"
python3 -I "$here/old_data_probe.py" prepare "$odata" "$fixture" "$shelf_file"
HOME="$old" SOZZINI_BUDGET=1 "$app/Contents/MacOS/$bin" > "$work/old.log" 2>&1 &
pid=$!
t=0
while kill -0 "$pid" 2>/dev/null && [ "$t" -lt "$limit" ] && ! grep -q '^STARTUP|chapter-ready|' "$work/old.log"; do
  sleep 1
  t=$((t + 1))
done
grep -q '^STARTUP|chapter-ready|' "$work/old.log" || { echo "smoke: FAILED – no chapter-ready on the data of 0.3.1" >&2; tail -40 "$work/old.log" >&2; exit 1; }
sleep "${SMOKE_SETTLE:-12}"
kill -TERM "$pid" 2>/dev/null || true
t=0
while kill -0 "$pid" 2>/dev/null && [ "$t" -lt 15 ]; do sleep 1; t=$((t + 1)); done
kill -KILL "$pid" 2>/dev/null || true
wait "$pid" 2>/dev/null || true
pid=""
version=$(/usr/libexec/PlistBuddy -c 'Print :CFBundleShortVersionString' "$app/Contents/Info.plist")
python3 -I "$here/old_data_probe.py" check "$odata" "$old/Library/Logs/de.mapodev.socinusstudio" "$version"
finished=1
