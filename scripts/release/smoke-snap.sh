#!/bin/sh
# Smoke test of the snap on an Ubuntu machine with snapd (GitHub runner, VM): installs the local file,
# starts the app under Xvfb in its strict confinement up to the first readable chapter, runs the MCP
# probe and lists what AppArmor or seccomp denied. Changes the machine: only for throwaway systems.
#
#   sh scripts/release/smoke-snap.sh <file.snap>
set -eu
snap=$1
here=$(cd "$(dirname "$0")" && pwd)
out=${SNAP_TEST_DIR:-snap-test}
mkdir -p "$out"

sudo apt-get update -qq
sudo apt-get install -y -qq --no-install-recommends xvfb xauth imagemagick x11-apps >/dev/null
sudo snap install --dangerous "$snap"
sudo snap connect socinus-studio:gnome-46-2404 gnome-46-2404:gnome-46-2404 || true
sudo snap connect socinus-studio:gpu-2404 mesa-2404:gpu-2404 || true
snap connections socinus-studio | tee "$out/connections.txt"
snap info --verbose "$snap" | tee "$out/info.txt"

# snapd wants a real user session (cgroup, session bus).
sudo loginctl enable-linger "$(id -un)"
uid=$(id -u)
export XDG_RUNTIME_DIR="/run/user/$uid"
export DBUS_SESSION_BUS_ADDRESS="unix:path=$XDG_RUNTIME_DIR/bus"
for _ in 1 2 3 4 5 6 7 8 9 10; do [ -S "$XDG_RUNTIME_DIR/bus" ] && break; sleep 1; done

echo "smoke-snap: GUI under Xvfb"
Xvfb :99 -screen 0 1440x900x24 >/dev/null 2>&1 &
xvfb=$!
trap 'kill $xvfb 2>/dev/null || true' EXIT
export DISPLAY=:99
sleep 2
SOZZINI_BUDGET=1 systemd-run --user --scope --quiet --setenv=DISPLAY=:99 --setenv=SOZZINI_BUDGET=1 \
  snap run socinus-studio > "$out/gui.log" 2>&1 &
i=0
while [ $i -lt 90 ]; do
  grep -q "^STARTUP|chapter-ready|" "$out/gui.log" && break
  i=$((i + 1)); sleep 1
done
sleep 5
import -window root "$out/screen.png" || true
grep "^STARTUP|" "$out/gui.log" || true
ok=1
grep -q "^STARTUP|chapter-ready|" "$out/gui.log" || ok=0

echo "smoke-snap: a second launch reaches the running window"
if timeout 30 systemd-run --user --scope --quiet --setenv=DISPLAY=:99 snap run socinus-studio > "$out/second.log" 2>&1; then
  echo "smoke-snap: second launch ended by itself"
else
  echo "smoke-snap: second launch did not end by itself"; ok=0
fi
pkill -f sozzini-studio || true
sleep 2

echo "smoke-snap: audio through the confinement (ALSA default device, as the audiobook player opens it)"
sudo apt-get install -y -qq --no-install-recommends pulseaudio pulseaudio-utils >/dev/null
pulseaudio --start --exit-idle-time=-1 || true
pactl load-module module-null-sink sink_name=smoke >/dev/null && pactl set-default-sink smoke
cp "$here/smoke_snap_audio.py" "$HOME/snap/socinus-studio/common/"
if timeout 60 systemd-run --user --scope --quiet snap run --shell socinus-studio \
  -c 'python3 -I "$SNAP_USER_COMMON/smoke_snap_audio.py"' > "$out/audio.log" 2>&1; then :; else ok=0; fi
tail -5 "$out/audio.log"

echo "smoke-snap: MCP probe"
data="$HOME/snap/socinus-studio/current/.local/share/de.mapodev.socinusstudio"
ls -la "$data" || true
echo '{"enabled":true}' > "$data/mcp.json"
timeout 120 python3 -I "$here/mcp_probe.py" /snap/bin/socinus-studio > "$out/mcp.log" 2>&1 || { ok=0; }
tail -5 "$out/mcp.log"

sudo journalctl -k --since "-15 min" --no-pager | grep -E "apparmor=\"DENIED\"|type=1326" | grep socinus > "$out/denied.txt" || true
echo "smoke-snap: denials"; sed 's/.*apparmor/apparmor/' "$out/denied.txt" | sed 's/pid=[0-9]*//' | sort | uniq -c | sort -rn | head -30
echo "smoke-snap: checks of the Snap Store (findings here mean a manual review, not a failed build)"
sudo snap install review-tools >/dev/null
mkdir -p "$HOME/snap/review-tools/common"
cp "$snap" "$HOME/snap/review-tools/common/check.snap"
timeout 600 review-tools.snap-review "$HOME/snap/review-tools/common/check.snap" > "$out/review.txt" 2>&1 || true
rm -f "$HOME/snap/review-tools/common/check.snap"
cat "$out/review.txt"
grep -h "g_module_open() failed" "$out/gui.log" && { echo "smoke-snap: a loader of the platform does not load"; ok=0; }

[ $ok = 1 ] || { echo "smoke-snap: FAILED"; tail -40 "$out/gui.log"; exit 1; }
echo "smoke-snap: OK – first chapter readable in the strict confinement"
