#!/bin/sh
# Partial smoke test of the Windows installer without Windows: unpacks the NSIS setup with 7-Zip
# and runs `sozzini-studio.exe --mcp` under Wine (linux/amd64 container, emulated on Apple silicon).
# Proves that the exe starts, finds `content/` next to itself and decrypts it (SQLCipher/OpenSSL of
# the mingw build). The GUI is NOT tested: WebView2 does not run under Wine. Debian 13 (Wine 10):
# Wine 8 lacks bcryptprimitives.dll, which the Rust standard library imports (ProcessPrng).
#
#   sh scripts/release/smoke-windows-wine.sh <Socinus-Studio-…-Windows-x64-setup.exe>
set -eu
exe=$1
here=$(cd "$(dirname "$0")" && pwd)
fixtures=$(cd "$here/../../src-tauri/src/user/fixtures" && pwd)
dir=$(cd "$(dirname "$exe")" && pwd)

docker run --rm --platform linux/amd64 \
  -v "$dir":/in:ro -v "$here":/scripts:ro -v "$fixtures":/fixtures:ro -e SETUP="$(basename "$exe")" \
  debian:trixie-slim sh -euc '
    export DEBIAN_FRONTEND=noninteractive
    apt-get update -qq
    apt-get install -y -qq --no-install-recommends wine wine64 p7zip-full python3 >/dev/null
    7z x -y -bd -o/app "/in/$SETUP" >/dev/null
    ls /app; ls /app/content | head -20
    export WINEDEBUG=-all HOME=/tmp/home; mkdir -p "$HOME"
    mkdir -p /tmp/data && echo "{\"enabled\":true}" > /tmp/data/mcp.json
    wineboot -i >/dev/null 2>&1 || true
    # SOZZINI_DATA_DIR: app data dir of the MCP server (mcp.json), here a Unix path seen as Z:\…
    SOZZINI_DATA_DIR="Z:\\tmp\\data" python3 -I /scripts/mcp_probe.py wine /app/sozzini-studio.exe
    # Release tests (docs/RELEASE.md): every MCP tool with expected results on a user.db of 0.3.1.
    python3 -I /scripts/mcp_probe.py --data-dir /tmp/mcp-data --data-dir-as "Z:\\tmp\\mcp-data" --seed /fixtures/user-0.3.1.sql wine /app/sozzini-studio.exe
  '
