# Cleanup of the scripts that mount a .dmg in their work folder (sourced, not executed):
# smoke-macos.sh, check-bundle.sh, capture-user-data.sh.
#
# macOS keeps a disk image busy for a moment after the app on it ended or its files were read
# (Spotlight, XProtect). `hdiutil detach` then fails, `rm -rf` of the work folder fails on the
# read-only image, and under `set -e` that turned a passed check into exit code 1 (run 51519284270:
# every check OK, the job red). So: wait, then force, and never let the cleanup decide the result.
#
# The other way round, bash 3.2 (/bin/sh of macOS) forgets the error in an EXIT trap when `set -u`
# ended the script at an unset variable: $? is 0 and an aborted check would pass. A check script
# therefore sets `finished=1` as its last line, and its cleanup ends with `require_finished $status`.

# unmount_image <mount point>: 0 = not mounted (any more), 1 = still mounted after about 30 s.
unmount_image() {
  # `mount` prints the physical path (/private/var/…, not /var/…).
  mounted_at=$(cd "$1" 2>/dev/null && pwd -P) || return 0
  tries=0
  while mount | grep -qF " on $mounted_at ("; do
    [ "$tries" -ge 15 ] && return 1
    force=""
    [ "$tries" -ge 10 ] && force=-force
    # shellcheck disable=SC2086
    hdiutil detach -quiet $force "$mounted_at" >/dev/null 2>&1 || sleep 2
    tries=$((tries + 1))
  done
  return 0
}

# remove_work <work folder> [mount point in it]: always 0. A folder with a mounted image stays.
remove_work() {
  if [ -n "${2:-}" ] && ! unmount_image "$2"; then
    echo "check-cleanup: warning: the disk image at $2 is still in use; $1 was not deleted" >&2
    return 0
  fi
  rm -rf "$1" || echo "check-cleanup: warning: could not delete $1" >&2
  return 0
}

# require_finished <exit status>: exits with 1 when the script ended early without an error status.
require_finished() {
  [ "$1" != 0 ] || [ -n "${finished:-}" ] || { echo "check-cleanup: the check ended before its last line" >&2; exit 1; }
}
