import { spawnSync } from 'node:child_process';
import { createHash, generateKeyPairSync, randomBytes, sign } from 'node:crypto';
import { mkdtempSync, readFileSync, readdirSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { PLATFORMS, assetUrl, buildManifest, signedVersion } from './make-latest-json.mjs';
import { checkPubkeys, parsePublicKey, parseSignature, previousTag, verifyMinisign, verifyRelease, localSource } from './verify-updater.mjs';

const VERSION = '0.4.0';
const base = mkdtempSync(join(tmpdir(), 'verify-updater-'));
afterAll(() => rmSync(base, { recursive: true, force: true }));

// A minisign key pair as `tauri signer generate` writes it; `pubkey` is the tauri.conf.json form.
function keyPair(keyId = randomBytes(8)) {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const pk = Buffer.from(publicKey.export({ format: 'jwk' }).x, 'base64url');
  const id = Buffer.from(keyId).reverse().toString('hex').toUpperCase();
  const file = `untrusted comment: minisign public key: ${id}\n${Buffer.concat([Buffer.from('Ed'), keyId, pk]).toString('base64')}\n`;
  return { privateKey, keyId, id, pubkey: Buffer.from(file).toString('base64') };
}

// A `.sig` exactly as `tauri signer sign` writes it: prehashed 'ED', base64 of the whole file.
function minisign(kp, data, trustedComment, { keyId = kp.keyId } = {}) {
  const sig = sign(null, createHash('blake2b512').update(data).digest(), kp.privateKey);
  const global = sign(null, Buffer.concat([sig, Buffer.from(trustedComment)]), kp.privateKey);
  const text = `untrusted comment: signature from tauri secret key\n${Buffer.concat([Buffer.from('ED'), keyId, sig]).toString('base64')}\ntrusted comment: ${trustedComment}\n${global.toString('base64')}\n`;
  return Buffer.from(text).toString('base64');
}
const comment = (file, version = VERSION) => `timestamp:1765400000\tfile:${file}\tversion:${version}`;

const KEY = keyPair();
const OTHER = keyPair();
const platform = (key) => PLATFORMS.find((p) => p.key === key);
const fileOf = (key) => platform(key).file(VERSION);

function writeSums(dir) {
  const names = readdirSync(dir).filter((n) => n !== 'SHA256SUMS' && n !== 'latest.json').sort();
  const lines = names.map((n) => `${createHash('sha256').update(readFileSync(join(dir, n))).digest('hex')}  ${n}`);
  writeFileSync(join(dir, 'SHA256SUMS'), `${lines.join('\n')}\n`);
}

/** A complete valid release dir: every platform (incl. optional linux-x86_64), installers, SHA256SUMS, latest.json. */
function makeRelease() {
  const dir = mkdtempSync(join(base, 'rel-'));
  for (const p of PLATFORMS) {
    const file = p.file(VERSION);
    const data = randomBytes(4096);
    writeFileSync(join(dir, file), data);
    writeFileSync(join(dir, `${file}.sig`), minisign(KEY, data, comment(file)));
  }
  for (const n of ['macOS-aarch64.dmg', 'macOS-x86_64.dmg', 'Linux-amd64.deb', 'Linux-arm64.deb']) writeFileSync(join(dir, `Socinus-Studio-${VERSION}-${n}`), randomBytes(1024));
  writeSums(dir);
  const { manifest, missing } = buildManifest({
    version: VERSION,
    notes: '### Added\n- Things',
    pubDate: '2026-12-11T01:00:53Z',
    signature: (f) => readFileSync(join(dir, `${f}.sig`), 'utf8'),
  });
  expect(missing).toEqual([]);
  writeFileSync(join(dir, 'latest.json'), JSON.stringify(manifest, null, 2));
  return dir;
}

const readManifest = (dir) => JSON.parse(readFileSync(join(dir, 'latest.json'), 'utf8'));
const writeManifest = (dir, m) => writeFileSync(join(dir, 'latest.json'), JSON.stringify(m, null, 2));

/** Replaces a platform's signature in its .sig, latest.json and SHA256SUMS, so only the signature itself is wrong. */
function setSig(dir, key, sig) {
  writeFileSync(join(dir, `${fileOf(key)}.sig`), sig);
  const m = readManifest(dir);
  m.platforms[key].signature = sig;
  writeManifest(dir, m);
  writeSums(dir);
}

async function run(dir, opts = {}) {
  return verifyRelease({ version: VERSION, source: localSource(dir), previousPubkey: KEY.pubkey, currentPubkey: KEY.pubkey, previousLabel: 'v0.3.1', ...opts });
}
const failures = (results) => results.filter((r) => r.status === 'fail').map((r) => `${r.check} ${r.subject}`);

describe('verifyRelease on a generated release dir', () => {
  it('passes a valid release, the optional linux-x86_64 included', async () => {
    const results = await run(makeRelease());
    expect(failures(results)).toEqual([]);
    expect(results.filter((r) => r.check === 'payload-signature' && r.status === 'pass').map((r) => r.subject)).toEqual(PLATFORMS.map((p) => p.key));
    expect(results.find((r) => r.check === 'key-id').detail).toBe(KEY.id);
    expect(results.filter((r) => r.check === 'sha256' && r.status === 'pass')).toHaveLength(14);
  });

  it('fails a tampered artifact byte in its payload signature and SHA-256', async () => {
    const dir = makeRelease();
    const file = join(dir, fileOf('darwin-aarch64'));
    const data = readFileSync(file);
    data[100] ^= 1;
    writeFileSync(file, data);
    expect(failures(await run(dir))).toEqual(['payload-signature darwin-aarch64', `sha256 ${fileOf('darwin-aarch64')}`]);
  });

  it('--skip-payload skips only the payload hashes and says so', async () => {
    const dir = makeRelease();
    const file = join(dir, fileOf('darwin-aarch64'));
    writeFileSync(file, Buffer.concat([readFileSync(file), Buffer.from('x')]));
    const results = await run(dir, { skipPayload: true });
    expect(failures(results)).toEqual([]);
    expect(results.filter((r) => r.check === 'payload-signature').every((r) => r.status === 'skip' && r.detail === '--skip-payload')).toBe(true);
    expect(results.filter((r) => r.check === 'global-signature').every((r) => r.status === 'pass')).toBe(true);
  });

  it('fails a signature by a different key on the key id', async () => {
    const dir = makeRelease();
    const data = readFileSync(join(dir, fileOf('windows-x86_64')));
    setSig(dir, 'windows-x86_64', minisign(OTHER, data, comment(fileOf('windows-x86_64'))));
    const results = await run(dir);
    expect(failures(results)).toEqual(['key-id windows-x86_64', 'global-signature windows-x86_64', 'payload-signature windows-x86_64']);
    expect(results.find((r) => r.check === 'key-id' && r.status === 'fail').detail).toBe(`signed by ${OTHER.id}, installed copies trust ${KEY.id}`);
  });

  it('fails a signature with the right key id but the wrong key on both signatures', async () => {
    const dir = makeRelease();
    const data = readFileSync(join(dir, fileOf('linux-aarch64')));
    setSig(dir, 'linux-aarch64', minisign(OTHER, data, comment(fileOf('linux-aarch64')), { keyId: KEY.keyId }));
    expect(failures(await run(dir))).toEqual(['global-signature linux-aarch64', 'payload-signature linux-aarch64']);
  });

  it('fails a validly signed trusted comment that names another version only on signed-version', async () => {
    const dir = makeRelease();
    const data = readFileSync(join(dir, fileOf('darwin-x86_64')));
    const sig = minisign(KEY, data, comment(fileOf('darwin-x86_64'), '0.3.9'));
    expect(signedVersion(sig)).toBe('0.3.9');
    setSig(dir, 'darwin-x86_64', sig);
    expect(failures(await run(dir))).toEqual(['signed-version darwin-x86_64']);
  });

  it('fails a tampered trusted comment on the global signature', async () => {
    const dir = makeRelease();
    const sig = readFileSync(join(dir, `${fileOf('darwin-aarch64')}.sig`), 'utf8');
    const text = Buffer.from(sig, 'base64').toString('utf8').replace('timestamp:1765400000', 'timestamp:1765400001');
    setSig(dir, 'darwin-aarch64', Buffer.from(text).toString('base64'));
    expect(failures(await run(dir))).toEqual(['global-signature darwin-aarch64']);
  });

  it('fails a manifest without the required darwin-x86_64', async () => {
    const dir = makeRelease();
    const m = readManifest(dir);
    delete m.platforms['darwin-x86_64'];
    writeManifest(dir, m);
    const results = await run(dir);
    expect(failures(results)).toEqual(['platforms latest.json']);
    expect(results.find((r) => r.check === 'platforms').detail).toBe('required platform missing: darwin-x86_64');
  });

  it('fails a url that points at another version or file', async () => {
    const dir = makeRelease();
    const m = readManifest(dir);
    m.platforms['windows-x86_64'].url = assetUrl('0.3.9', platform('windows-x86_64').file('0.3.9'));
    m.platforms['linux-aarch64'].url = assetUrl(VERSION, fileOf('linux-x86_64'));
    writeManifest(dir, m);
    expect(failures(await run(dir))).toEqual(['url windows-x86_64', 'url linux-aarch64']);
  });

  it('fails a signature in latest.json that differs from the .sig file', async () => {
    const dir = makeRelease();
    const m = readManifest(dir);
    m.platforms['darwin-aarch64'].signature = m.platforms['darwin-x86_64'].signature;
    writeManifest(dir, m);
    expect(failures(await run(dir))).toContain('signature darwin-aarch64');
  });

  it('fails SHA256SUMS without a .sig or with a wrong hash', async () => {
    const dir = makeRelease();
    const sums = readFileSync(join(dir, 'SHA256SUMS'), 'utf8');
    const sig = `${fileOf('linux-aarch64')}.sig`;
    const dmg = `Socinus-Studio-${VERSION}-macOS-aarch64.dmg`;
    const lines = sums
      .split('\n')
      .filter((l) => !l.endsWith(`  ${sig}`))
      .map((l) => (l.endsWith(`  ${dmg}`) ? `${'0'.repeat(64)}  ${dmg}` : l));
    writeFileSync(join(dir, 'SHA256SUMS'), lines.join('\n'));
    const results = await run(dir);
    expect(failures(results)).toEqual(['sha256sums-complete SHA256SUMS', `sha256 ${dmg}`]);
    expect(results.find((r) => r.check === 'sha256sums-complete' && r.status === 'fail').detail).toBe(`not listed: ${sig}`);
  });

  it('fails without latest.json but still checks SHA256SUMS', async () => {
    const dir = makeRelease();
    unlinkSync(join(dir, 'latest.json'));
    const results = await run(dir);
    expect(failures(results)).toEqual(['latest.json latest.json']);
    expect(results.filter((r) => r.check === 'sha256' && r.status === 'pass')).toHaveLength(14);
  });

  it('fails loudly when the public key changed since the previous release, still verifying with the old key', async () => {
    const results = await run(makeRelease(), { currentPubkey: OTHER.pubkey });
    expect(failures(results)).toEqual(['pubkey tauri.conf.json']);
    expect(results[0].detail).toMatch(/^PUBLIC KEY CHANGED: v0\.3\.1 ships .* every installed copy would refuse this update/);
    expect(checkPubkeys(KEY.pubkey, KEY.pubkey, 'v0.3.1').status).toBe('pass');
  });

  it('the CLI exits 1 and prints named failures when the release is signed by an untrusted key', () => {
    // The trusted key from HEAD, not from a release tag: the release runners check out one commit
    // without tags (a shallow clone), where `git show v0.4.0:…` fails before any check runs.
    const r = spawnSync(process.execPath, [join(import.meta.dirname, 'verify-updater.mjs'), '--dir', makeRelease(), '--version', VERSION, '--pubkey-from', 'HEAD'], { encoding: 'utf8' });
    expect(r.status).toBe(1);
    expect(r.stdout).toMatch(/^FAIL {2}key-id +darwin-aarch64 +signed by [0-9A-F]{16}, installed copies trust 77FAB38024C94BC6$/m);
    expect(r.stdout).toMatch(/^PASS {2}pubkey /m);
    expect(r.stdout).toMatch(/^verify-updater: FAILED \(\d+\)/m);
  });
});

describe('previousTag', () => {
  it('picks the highest full release below the version', () => {
    expect(previousTag('0.4.0', ['v0.2.0', 'v0.3.1', 'v0.4.0', 'v0.3.0', 'v0.4.0-rc.1', 'v0.10.0', ''])).toBe('v0.3.1');
    expect(previousTag('0.4.1-ci.1', ['v0.3.1', 'v0.4.0', 'v0.4.1'])).toBe('v0.4.0');
    expect(previousTag('0.10.0', ['v0.9.0', 'v0.10.0', 'v0.2.0'])).toBe('v0.9.0');
    expect(previousTag('0.1.0', ['v0.1.0'])).toBeNull();
  });
});

describe('real key material', () => {
  const realPubkey = JSON.parse(readFileSync(join(import.meta.dirname, '../../src-tauri/tauri.conf.json'), 'utf8')).plugins.updater.pubkey;
  // Socinus-Studio-0.3.1-macOS-aarch64.app.tar.gz.sig as published on the v0.3.1 GitHub release.
  const REAL_SIG_031 =
    'dW50cnVzdGVkIGNvbW1lbnQ6IHNpZ25hdHVyZSBmcm9tIHRhdXJpIHNlY3JldCBrZXkKUlVUR1M4a2tnTFA2ZDIra3dyZzdPdFZybENpd1JYNFRpVmF2YitId01QUE5SRGFaUnFFY1hxTHdiakl5R2NsekFuSmk3K0M0VXc3R2VPc0lYRGRGQVQyQzRCRjhWWDRNOHc4PQp0cnVzdGVkIGNvbW1lbnQ6IHRpbWVzdGFtcDoxNzk2ODQxOTYwCWZpbGU6U29jaW51cyBTdHVkaW8uYXBwLnRhci5negl2ZXJzaW9uOjAuMy4xCnMyaFNDTzhxVmd4Vk9RZ1cxN0JBdythUmFiT25iMHlZSzlVSTBYNlNNb0pBck4zcU1BNGxveFgxcGpkMFphdFZGcEJaZ1Z3d2tTUUlFTTNZSkFBU0JRPT0K';

  it('parses the pubkey of src-tauri/tauri.conf.json with key id 77FAB38024C94BC6', () => {
    const pk = parsePublicKey(realPubkey);
    expect(pk.keyId).toBe('77FAB38024C94BC6');
    expect(pk.key).toHaveLength(32);
  });

  it('verifies the trusted comment of the published 0.3.1 macOS signature against that key', () => {
    const sig = parseSignature(REAL_SIG_031);
    expect(sig.algorithm).toBe('ED');
    expect(sig.keyId).toBe('77FAB38024C94BC6');
    expect(sig.trustedComment).toBe('timestamp:1796841960\tfile:Socinus Studio.app.tar.gz\tversion:0.3.1');
    expect(signedVersion(REAL_SIG_031)).toBe('0.3.1');
    expect(verifyMinisign(realPubkey, REAL_SIG_031, null)).toEqual({ keyId: true, globalSignature: true, payloadSignature: null });
    // Another version in the trusted comment breaks the global signature.
    expect(verifyMinisign(realPubkey, { ...sig, trustedComment: sig.trustedComment.replace('0.3.1', '0.4.0') }, null).globalSignature).toBe(false);
    // A payload that is not the package fails.
    expect(verifyMinisign(realPubkey, sig, { blake2b512: createHash('blake2b512').update('not the package').digest() }).payloadSignature).toBe(false);
  });
});
