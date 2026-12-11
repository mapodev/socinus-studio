#!/bin/sh
# Smoke test of the Windows setup on Windows itself (GitHub Actions runner, Git Bash), without any
# synthetic input. Unlike smoke-windows-wine.sh it installs the real setup and starts the GUI.
#
#   sh scripts/release/smoke-windows.sh <Socinus-Studio-…-Windows-x64-setup.exe> [timeout seconds, default 120]
#
#  1. installs the NSIS setup silently (`/S`, per-user install as the setup defines it);
#  2. runs the installed `sozzini-studio.exe --mcp`: John 3:16 and a search in the works, then every
#     MCP tool with expected results on a user.db of 0.3.1 (mcp_probe.py, own data folders);
#  3. starts the installed app with SOZZINI_BUDGET=1 SOZZINI_BUDGET_EXIT=1 and waits for the startup
#     stage `chapter-ready` (content opened, WebView2 shows verses), then the app quits by itself.
# Meant for a throw-away machine: the install and the app data folder of the account stay behind.
set -eu
unset SOZZINI_CONTENT_DIR SOZZINI_DATA_DIR SOZZINI_SHOTS SOZZINI_QA_DIR
setup=$(cygpath -u "$1")
limit=${2:-120}
here=$(cd "$(dirname "$0")" && { pwd -W 2>/dev/null || pwd; })
fixture="$here/../../src-tauri/src/user/fixtures/user-0.3.1.sql"
work=$(mktemp -d "${TMPDIR:-/tmp}/smoke-windows.XXXXXX")
command -v cygpath >/dev/null 2>&1 && work=$(cygpath -m "$work")
pid=""
cleanup() {
  [ -n "$pid" ] && kill "$pid" 2>/dev/null || true
  rm -rf "$work"
}
trap cleanup EXIT INT TERM
# The python3 name may be the Microsoft Store stub on Windows.
py=python3
python3 -c 'import sys' >/dev/null 2>&1 || py=python

echo "smoke-windows: silent install of $(basename "$setup")"
# No MSYS path conversion: "/S" is an NSIS switch, not a path.
MSYS2_ARG_CONV_EXCL='*' "$setup" /S
local_appdata=$(cygpath -u "$LOCALAPPDATA")
exe=$(find "$local_appdata/Socinus Studio" "/c/Program Files/Socinus Studio" -maxdepth 1 -iname '*.exe' ! -iname 'uninstall*' 2>/dev/null | head -1)
[ -n "$exe" ] || { echo "smoke-windows: FAILED – no program found after the install" >&2; exit 1; }
exe=$(cygpath -m "$exe")
appdir=$(dirname "$exe")
[ -f "$appdir/content/bible.szdb" ] || { echo "smoke-windows: FAILED – content/ missing next to $exe" >&2; exit 1; }
echo "smoke-windows: installed $exe ($(ls "$appdir/content" | wc -l | tr -d ' ') content files)"

mkdir -p "$work/data"
echo '{"enabled":true}' > "$work/data/mcp.json"
echo "smoke-windows: MCP (--mcp) – bible_passage + search_works"
SOZZINI_DATA_DIR="$work/data" "$py" -I "$here/mcp_probe.py" "$exe"
echo "smoke-windows: MCP (--mcp) – every tool, user.db of 0.3.1"
"$py" -I "$here/mcp_probe.py" --data-dir "$work/mcp-data" --seed "$fixture" "$exe"

echo "smoke-windows: GUI – startup stages up to the first readable chapter"
SOZZINI_BUDGET=1 SOZZINI_BUDGET_EXIT=1 "$exe" > "$work/gui.log" 2>&1 &
pid=$!
t=0
while kill -0 "$pid" 2>/dev/null && [ "$t" -lt "$limit" ]; do
  sleep 1
  t=$((t + 1))
done
if kill -0 "$pid" 2>/dev/null; then
  echo "smoke-windows: still running after ${limit}s – stopping it"
  kill "$pid" 2>/dev/null || true
  taskkill //F //IM "$(basename "$exe")" >/dev/null 2>&1 || true
fi
wait "$pid" 2>/dev/null || true
pid=""
grep '^STARTUP|' "$work/gui.log" || true
if grep -q '^STARTUP|chapter-ready|' "$work/gui.log"; then
  start=$(grep '^STARTUP|setup-start|' "$work/gui.log" | cut -d'|' -f3)
  ready=$(grep '^STARTUP|chapter-ready|' "$work/gui.log" | cut -d'|' -f3)
  echo "smoke-windows: OK – content opened, first chapter readable $((ready - start)) ms after setup start"
else
  echo "smoke-windows: FAILED – no chapter-ready stage" >&2
  # App output only outside GitHub Actions (public logs).
  [ "${GITHUB_ACTIONS:-}" = true ] || tail -40 "$work/gui.log" >&2
  exit 1
fi
