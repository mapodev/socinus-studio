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
set -eu
target=$1
limit=${2:-90}
# Physical path: Tauri refuses an executable path containing a symlink (/var -> /private/var) and
# then finds no resource dir, i.e. no content.
work=$(cd "$(mktemp -d "${TMPDIR:-/tmp}/smoke-macos.XXXXXX")" && pwd -P)
mnt=""
cleanup() {
  [ -n "${pid:-}" ] && kill "$pid" 2>/dev/null || true
  [ -n "$mnt" ] && hdiutil detach -quiet "$mnt" 2>/dev/null || true
  rm -rf "$work"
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

mkdir -p "$work/home"

# 1. Headless: the same binary as MCP server (`--mcp`, docs/MCP.md) reads John 3:16 and searches the
#    works. Needs no window, so it also works while the screen is locked.
data="$work/home/Library/Application Support/de.mapodev.socinusstudio"
mkdir -p "$data"
echo '{"enabled":true}' > "$data/mcp.json"
echo "smoke: MCP (--mcp) – bible_passage + search_works"
HOME="$work/home" python3 -I "$(dirname "$0")/mcp_probe.py" "$app/Contents/MacOS/$bin"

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
