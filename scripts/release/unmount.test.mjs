import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { publicLines } from '../release-tests.mjs';

// The cleanup of unmount.sh in a real `sh` with `set -eu` and an EXIT trap, as the scripts use it.
// mount, hdiutil and sleep are shell functions here, so this runs on every system.
const dir = import.meta.dirname;
const base = mkdtempSync(join(tmpdir(), 'unmount-'));
afterAll(() => rmSync(base, { recursive: true, force: true }));
const posix = (p) => p.replaceAll('\\', '/');

/**
 * A script that mounts an image, runs `body` and cleans up. The fake image detaches at the
 * `freeAt`-th call, or at the first one with -force if `force` is set.
 */
function run({ body = 'true', freeAt = 1, force = false }) {
  const work = mkdtempSync(join(base, 'work-'));
  const log = join(mkdtempSync(join(base, 'log-')), 'calls');
  mkdirSync(join(work, 'mnt'));
  writeFileSync(join(work, 'mnt', 'app'), 'x');
  writeFileSync(log, '');
  const script = `
set -eu
. "$1"
log=$3
busy=1
mount() { if [ "$busy" = 1 ]; then echo "/dev/disk9s1 on $(cd "$work/mnt" && pwd -P) (apfs, read-only)"; fi; }
hdiutil() {
  echo "$*" >> "$log"
  calls=$(grep -c . "$log")
  case "$*" in *-force*) [ ${force ? 1 : 0} = 1 ] && busy=0 ;; esac
  [ "$calls" -ge ${freeAt} ] && busy=0
  [ "$busy" = 0 ]
}
sleep() { :; }
work=$2
cleanup() { status=$?; remove_work "$work" "$work/mnt"; require_finished "$status"; }
trap cleanup EXIT
${body}
finished=1
`;
  const r = spawnSync('sh', ['-c', script, 'sh', posix(join(dir, 'unmount.sh')), posix(work), posix(log)], { encoding: 'utf8' });
  return { code: r.status, err: r.stderr, kept: existsSync(join(work, 'mnt', 'app')), calls: readFileSync(log, 'utf8').trim().split('\n') };
}

describe('cleanup after a mounted disk image', () => {
  it('detaches once and deletes the work folder', () => {
    const r = run({});
    expect(r).toMatchObject({ code: 0, err: '', kept: false });
    expect(r.calls).toHaveLength(1);
  });
  it('waits for a busy image without forcing it', () => {
    const r = run({ freeAt: 4 });
    expect(r).toMatchObject({ code: 0, err: '', kept: false });
    expect(r.calls).toHaveLength(4);
    expect(r.calls.join()).not.toContain('-force');
  });
  it('forces an image that stays busy', () => {
    const r = run({ freeAt: 99, force: true });
    expect(r).toMatchObject({ code: 0, err: '', kept: false });
    expect(r.calls.at(-1)).toContain('-force');
  });
  it('keeps the result of a passed check when the image cannot be detached, and does not delete into it', () => {
    const r = run({ freeAt: 99 });
    expect(r).toMatchObject({ code: 0, kept: true });
    expect(r.err).toContain('still in use');
    // The public log of a failed step shows it (publicLines filters everything it does not know).
    expect(publicLines(r.err)).toHaveLength(1);
  });
  it('keeps the exit code of a failed check, image busy or not', () => {
    expect(run({ body: 'exit 3' }).code).toBe(3);
    expect(run({ body: 'false' }).code).toBe(1);
    expect(run({ body: 'exit 3', freeAt: 99 }).code).toBe(3);
  });
  it('fails a check that ended early: an unset variable (status 0 in bash 3.2) or a stray exit 0', () => {
    const unset = run({ body: 'echo "$not_set"' });
    expect(unset.code).not.toBe(0);
    expect(unset.kept).toBe(false);
    const early = run({ body: 'exit 0' });
    expect(early.code).toBe(1);
    expect(early.err).toContain('ended before its last line');
  });
});

it('every script that mounts an image cleans up with remove_work', () => {
  const mounting = readdirSync(dir)
    .filter((f) => f.endsWith('.sh'))
    .map((f) => [f, readFileSync(join(dir, f), 'utf8')])
    .filter(([, text]) => /^\s*hdiutil attach\b/m.test(text));
  expect(mounting.map(([f]) => f).sort()).toEqual(['capture-user-data.sh', 'check-bundle.sh', 'smoke-macos.sh']);
  for (const [f, text] of mounting) {
    expect(text, f).toMatch(/\/unmount\.sh"$/m);
    expect(text, f).toMatch(/^\s*remove_work "\$work" "\$mnt"$/m);
    expect(text, f).not.toMatch(/hdiutil detach|rm -rf "\$work"$/m);
  }
  for (const f of ['check-bundle.sh', 'smoke-macos.sh']) {
    const text = readFileSync(join(dir, f), 'utf8');
    expect(text, f).toMatch(/^cleanup\(\) \{\n {2}status=\$\?\n[\s\S]*?\n {2}require_finished "\$status"\n\}$/m);
    expect(text.trimEnd().endsWith('\nfinished=1'), f).toBe(true);
  }
});
