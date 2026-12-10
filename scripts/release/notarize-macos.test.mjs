import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';

// Runs a function of notarize-macos.sh in a clean `sh` with only the given variables set.
const helper = join(import.meta.dirname, 'notarize-macos.sh');
const base = mkdtempSync(join(tmpdir(), 'notarize-'));
afterAll(() => rmSync(base, { recursive: true, force: true }));
const keyFile = join(base, 'AuthKey_TEST.p8');
writeFileSync(keyFile, 'not a key');

function run(call, env, path = process.env.PATH) {
  const script = `die() { printf '%s\\n' "$*" >&2; exit 1; }; . "$1"; ${call}`;
  const r = spawnSync('sh', ['-c', script, 'sh', helper], { env: { PATH: path, ...env }, encoding: 'utf8' });
  return { code: r.status, out: r.stdout.trim(), err: r.stderr };
}

const api = { APPLE_API_KEY: 'TEST', APPLE_API_ISSUER: 'issuer', APPLE_API_KEY_PATH: keyFile };
const identity = { APPLE_SIGNING_IDENTITY: 'Developer ID Application: Test (TEAM)' };

describe('apple_signing_mode', () => {
  it('stays ad-hoc without an identity, with an empty one or "-", API credentials or not', () => {
    expect(run('apple_signing_mode', {})).toMatchObject({ code: 0, out: 'adhoc' });
    expect(run('apple_signing_mode', { ...api, APPLE_SIGNING_IDENTITY: '' })).toMatchObject({ code: 0, out: 'adhoc' });
    expect(run('apple_signing_mode', { ...api, APPLE_SIGNING_IDENTITY: '-' })).toMatchObject({ code: 0, out: 'adhoc' });
  });
  it('notarises with an identity and all three API variables', () => {
    expect(run('apple_signing_mode', { ...identity, ...api })).toMatchObject({ code: 0, out: 'notarize' });
  });
  it('refuses an identity with missing API variables and names them', () => {
    const r = run('apple_signing_mode', { ...identity, APPLE_API_KEY: 'TEST' });
    expect(r.code).toBe(1);
    expect(r.out).toBe('');
    expect(r.err).toContain('APPLE_API_ISSUER APPLE_API_KEY_PATH');
  });
  it('refuses a key path that is not a readable file', () => {
    const r = run('apple_signing_mode', { ...identity, ...api, APPLE_API_KEY_PATH: join(base, 'missing.p8') });
    expect(r.code).toBe(1);
    expect(r.err).toContain('not a readable file');
  });
});

describe('notarize_and_staple', () => {
  // A fake xcrun on PATH answers notarytool with the given status and logs every call.
  function fakeXcrun(status) {
    const dir = mkdtempSync(join(base, 'bin-'));
    const log = join(dir, 'calls');
    writeFileSync(
      join(dir, 'xcrun'),
      `#!/bin/sh\necho "$*" >> '${log}'\n[ "$2" = submit ] && echo '{"id":"abc-123","status":"${status}","message":"done"}'\nexit 0\n`,
    );
    chmodSync(join(dir, 'xcrun'), 0o755);
    return { path: `${dir}:${process.env.PATH}`, calls: () => readFileSync(log, 'utf8') };
  }

  it('staples after an Accepted submission with the API key', () => {
    const x = fakeXcrun('Accepted');
    expect(run('notarize_and_staple app.dmg', api, x.path).code).toBe(0);
    const calls = x.calls();
    expect(calls).toContain(`notarytool submit app.dmg --key ${keyFile} --key-id TEST --issuer issuer --wait --output-format json`);
    expect(calls).toContain('stapler staple app.dmg');
  });
  it('fails on Invalid, prints the notary log and never staples', () => {
    const x = fakeXcrun('Invalid');
    const r = run('notarize_and_staple app.dmg', api, x.path);
    expect(r.code).toBe(1);
    expect(r.err).toContain("status 'Invalid'");
    expect(x.calls()).toContain('notarytool log abc-123');
    expect(x.calls()).not.toContain('stapler');
  });
});
