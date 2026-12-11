#!/bin/sh
# Smoke test of the Linux bundles in Docker (no desktop needed, nothing touches the host session).
#
#   sh scripts/release/smoke-linux.sh <.deb> <.AppImage | -> [arm64|amd64]     ("-": no AppImage)
#
# In a plain Debian 12 container (runtime libraries only, no build tools):
#  1. installs the .deb with apt (pulls exactly the declared dependencies) and runs
#     `/usr/bin/sozzini-studio --mcp`: John 3:16 and a search in the works (mcp_probe.py);
#  2. starts the installed app under Xvfb with SOZZINI_BUDGET=1 SOZZINI_BUDGET_EXIT=1 and waits for
#     the startup stage `chapter-ready` (content opened, reader shows verses);
#  3. runs the same MCP probe through the AppImage (extract-and-run, no FUSE in containers).
# Release tests (docs/RELEASE.md): after step 1 the probe calls every MCP tool with expected results
# on a user.db of 0.3.1 (src-tauri/src/user/fixtures, mounted read-only).
set -eu
deb=$1
appimage=${2:--}
arch=${3:-arm64}
here=$(cd "$(dirname "$0")" && pwd)
fixtures=$(cd "$here/../../src-tauri/src/user/fixtures" && pwd)
dir=$(cd "$(dirname "$deb")" && pwd)
imgdir=$dir
if [ "$appimage" != - ]; then
  imgdir=$(cd "$(dirname "$appimage")" && pwd)
  appimage=$(basename "$appimage")
fi

docker run --rm --platform "linux/$arch" \
  -v "$dir":/in:ro -v "$here":/scripts:ro -v "$fixtures":/fixtures:ro -v "$imgdir":/img:ro \
  -e DEB="$(basename "$deb")" -e APPIMAGE="$appimage" -e GITHUB_ACTIONS="${GITHUB_ACTIONS:-}" \
  debian:bookworm-slim sh -euc '
    export DEBIAN_FRONTEND=noninteractive
    apt-get update -qq
    apt-get install -y -qq --no-install-recommends "/in/$DEB" python3 xvfb xauth >/dev/null
    export HOME=/tmp/home
    data="$HOME/.local/share/de.mapodev.socinusstudio"
    mkdir -p "$data" && echo "{\"enabled\":true}" > "$data/mcp.json"
    echo "smoke-linux: deb – MCP"
    python3 -I /scripts/mcp_probe.py /usr/bin/sozzini-studio
    echo "smoke-linux: deb – MCP, every tool, user.db of 0.3.1"
    python3 -I /scripts/mcp_probe.py --data-dir /tmp/mcp-data --seed /fixtures/user-0.3.1.sql /usr/bin/sozzini-studio
    echo "smoke-linux: deb – GUI under Xvfb"
    SOZZINI_BUDGET=1 SOZZINI_BUDGET_EXIT=1 WEBKIT_DISABLE_COMPOSITING_MODE=1 \
      timeout 120 xvfb-run -a /usr/bin/sozzini-studio > /tmp/gui.log 2>&1 || true
    grep "^STARTUP|" /tmp/gui.log || true
    grep -q "^STARTUP|chapter-ready|" /tmp/gui.log || { echo "smoke-linux: GUI FAILED"; tail -30 /tmp/gui.log; exit 1; }
    echo "smoke-linux: GUI OK – first chapter readable"
    [ "$APPIMAGE" = - ] && exit 0
    echo "smoke-linux: AppImage – MCP"
    cp "/img/$APPIMAGE" /tmp/app.AppImage && chmod +x /tmp/app.AppImage
    APPIMAGE_EXTRACT_AND_RUN=1 python3 -I /scripts/mcp_probe.py /tmp/app.AppImage
  '
