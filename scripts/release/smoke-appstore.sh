#!/bin/sh
# Start test of an ad-hoc signed Mac App Store .app in the App Sandbox (docs/STORES.md), without any
# synthetic input.
#
#   sh scripts/release/smoke-appstore.sh <Socinus Studio.app> [timeout seconds, default 120]
#
# The app runs with the sandbox entitlements of Entitlements.appstore.plist, so its data lives in
# its container (~/Library/Containers/<bundle id>/Data), not under a throw-away HOME: the test needs
# a machine where that container does not exist yet (a fresh CI runner) and stops if it does, so it
# never touches data of an installed copy. With SOZZINI_BUDGET=1 and SOZZINI_BUDGET_EXIT=1 the app
# prints its startup stages and quits once the reader shows the first chapter (`chapter-ready`:
# content package found in the bundle and decrypted, user.db created in the container). The
# container is removed afterwards.
set -eu
unset SOZZINI_CONTENT_DIR SOZZINI_DATA_DIR SOZZINI_SHOTS SOZZINI_QA_DIR
app=$1
limit=${2:-120}
id=$(/usr/libexec/PlistBuddy -c 'Print :CFBundleIdentifier' "$app/Contents/Info.plist")
container="$HOME/Library/Containers/$id"
[ -e "$container" ] && { echo "smoke-appstore: $container exists – run this on a machine without that app's data" >&2; exit 1; }
codesign -d --entitlements :- "$app" 2>/dev/null | grep -q '<key>com.apple.security.app-sandbox</key>' \
  || { echo "smoke-appstore: the .app is not signed with the App Sandbox entitlement" >&2; exit 1; }
work=$(mktemp -d "${TMPDIR:-/tmp}/smoke-appstore.XXXXXX")
pid=""
cleanup() {
  [ -n "$pid" ] && kill "$pid" 2>/dev/null || true
  rm -rf "$work" "$container"
}
trap cleanup EXIT INT TERM

bin="$app/Contents/MacOS/$(ls "$app/Contents/MacOS/" | head -1)"
SOZZINI_BUDGET=1 SOZZINI_BUDGET_EXIT=1 "$bin" > "$work/out.log" 2>&1 &
pid=$!
t=0
while kill -0 "$pid" 2>/dev/null && [ "$t" -lt "$limit" ]; do
  sleep 1
  t=$((t + 1))
done
if kill -0 "$pid" 2>/dev/null; then
  echo "smoke-appstore: still running after ${limit}s – stopping it"
  kill "$pid"
fi
wait "$pid" 2>/dev/null || true
pid=""
grep '^STARTUP|' "$work/out.log" || true
if ! grep -q '^STARTUP|chapter-ready|' "$work/out.log"; then
  echo "smoke-appstore: FAILED – no chapter-ready stage in the App Sandbox; app output:" >&2
  tail -40 "$work/out.log" >&2
  exit 1
fi
[ -d "$container" ] || { echo "smoke-appstore: FAILED – the app ran without a sandbox container" >&2; exit 1; }
data="$container/Data/Library/Application Support/$id"
if [ -f "$data/user.db" ]; then
  echo "smoke-appstore: user.db created in the container"
else
  echo "smoke-appstore: FAILED – no user.db in $data" >&2
  exit 1
fi
logs="$container/Data/Library/Logs/$id"
if grep -rqs 'App Sandbox' "$logs"; then
  echo "smoke-appstore: the app log names the App Sandbox"
else
  echo "smoke-appstore: FAILED – the app log does not report the App Sandbox" >&2
  exit 1
fi
echo "smoke-appstore: OK – first chapter readable in the App Sandbox"
