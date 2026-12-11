#!/usr/bin/env node
/**
 * Verifies an updater release the way the installed apps will see it (docs/UPDATER.md §2, §3).
 *
 *   node scripts/release/verify-updater.mjs --dir <release dir> [--version <v>] [--previous <v> | --pubkey-from <tag>] [--remote] [--skip-payload]
 *   node scripts/release/verify-updater.mjs --release v<version> [--previous <v> | --pubkey-from <tag>] [--skip-payload]
 *
 * Checks latest.json (version, pub_date, notes, every required platform, exact asset URLs), that
 * each signature equals its `.sig` and is bound to the version, and verifies every minisign
 * signature against the public key of the PREVIOUS published version (the key the installed copies
 * hold; `git show v<previous>:src-tauri/tauri.conf.json`), which must equal the current one. Then
 * checks SHA256SUMS against the files. Payloads (~1 GB each) are hashed streaming, never written.
 *
 * --dir      release dir (default: $SOZZINI_RELEASE_DIR or ~/Projekte/sozzini-studio-release/<version>)
 * --remote   assets are the ones on the GitHub release v<version> (listed via `gh`, payloads streamed
 *            over HTTPS); latest.json, SHA256SUMS and .sig files still come from --dir
 * --release  everything from the GitHub release (implies --remote), plus release state and endpoint
 * --skip-payload  skip hashing the payloads (key id, trusted comment and its signature stay checked)
 * Exit code 1 on any failed check.
 */
import { execFileSync } from 'node:child_process';
import { createHash, createPublicKey, verify } from 'node:crypto';
import { createReadStream, existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { get } from 'node:https';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { PLATFORMS, REPO, assetUrl, signedVersion } from './make-latest-json.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const ED25519_SPKI_PREFIX = Buffer.from('302a300506032b6570032100', 'hex');

/** Minisign key id as minisign prints it: the 8 little-endian bytes as one hex number. */
const keyIdHex = (bytes) => Buffer.from(bytes).reverse().toString('hex').toUpperCase();

/** The text of a minisign file given as text or as base64 of the file (Tauri's form), else null. */
function minisignText(value) {
  const s = value.trim();
  if (s.startsWith('untrusted comment:')) return s;
  const decoded = Buffer.from(s, 'base64').toString('utf8');
  return decoded.startsWith('untrusted comment:') ? decoded : null;
}

/** A minisign public key (file text, base64 of the file as in tauri.conf.json, or the bare key line). */
export function parsePublicKey(value) {
  const text = minisignText(value);
  const raw = Buffer.from((text ? text.split('\n')[1] : value.trim()) ?? '', 'base64');
  if (raw.length !== 42 || raw.toString('latin1', 0, 2) !== 'Ed') throw new Error('not a minisign Ed25519 public key');
  return { keyId: keyIdHex(raw.subarray(2, 10)), key: raw.subarray(10) };
}

/** A minisign signature file (text or base64 of it, as in `.sig` files and latest.json). */
export function parseSignature(value) {
  const text = minisignText(value);
  if (!text) throw new Error('not a minisign signature (no "untrusted comment:" line)');
  const lines = text.split('\n');
  const raw = Buffer.from(lines[1] ?? '', 'base64');
  const algorithm = raw.toString('latin1', 0, 2);
  if (raw.length !== 74 || (algorithm !== 'ED' && algorithm !== 'Ed')) throw new Error('second line is not a minisign Ed25519 signature');
  if (!lines[2]?.startsWith('trusted comment: ')) throw new Error('no "trusted comment:" line');
  const globalSignature = Buffer.from(lines[3] ?? '', 'base64');
  if (globalSignature.length !== 64) throw new Error('global signature is not 64 bytes');
  return {
    algorithm, // 'ED' = signs BLAKE2b-512 of the file (what minisign and Tauri write), 'Ed' = legacy, signs the file
    keyId: keyIdHex(raw.subarray(2, 10)),
    signature: raw.subarray(10),
    trustedComment: lines[2].slice('trusted comment: '.length),
    globalSignature,
  };
}

/**
 * Verifies a minisign signature. `payload` is the file's digests from digestStream
 * (`{ blake2b512 }`, plus `{ data }` for legacy 'Ed' signatures) or null to skip the file.
 * Returns the three verdicts; `payloadSignature` is null when skipped.
 */
export function verifyMinisign(publicKey, signature, payload) {
  const pk = typeof publicKey === 'string' ? parsePublicKey(publicKey) : publicKey;
  const sig = typeof signature === 'string' ? parseSignature(signature) : signature;
  const key = createPublicKey({ key: Buffer.concat([ED25519_SPKI_PREFIX, pk.key]), format: 'der', type: 'spki' });
  const globalSignature = verify(null, Buffer.concat([sig.signature, Buffer.from(sig.trustedComment, 'utf8')]), key, sig.globalSignature);
  let payloadSignature = null;
  if (payload) {
    const message = sig.algorithm === 'ED' ? (payload.blake2b512 ?? createHash('blake2b512').update(payload.data).digest()) : payload.data;
    payloadSignature = message ? verify(null, message, key, sig.signature) : false;
  }
  return { keyId: sig.keyId === pk.keyId, globalSignature, payloadSignature };
}

/** SHA-256 and BLAKE2b-512 of a stream in one pass. `keepData` also returns the bytes (legacy 'Ed' only). */
export function digestStream(stream, { keepData = false, onProgress } = {}) {
  return new Promise((done, fail) => {
    const sha256 = createHash('sha256');
    const blake = createHash('blake2b512');
    const chunks = [];
    let size = 0;
    stream.on('data', (chunk) => {
      sha256.update(chunk);
      blake.update(chunk);
      if (keepData) chunks.push(chunk);
      size += chunk.length;
      onProgress?.(size);
    });
    stream.on('error', fail);
    stream.on('end', () => done({ size, sha256: sha256.digest('hex'), blake2b512: blake.digest(), data: keepData ? Buffer.concat(chunks) : undefined }));
  });
}

/** `shasum -a 256` output → Map(name → hex hash) plus the lines that are not in that format. */
export function parseSha256Sums(text) {
  const entries = new Map();
  const bad = [];
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    const m = /^([0-9a-fA-F]{64}) [ *](.+)$/.exec(line);
    if (m) entries.set(m[2], m[1].toLowerCase());
    else bad.push(line);
  }
  return { entries, bad };
}

// A pre-release (0.4.1-ci.1) counts as its release: its previous tag is v0.4.0.
const versionParts = (v) => v.replace(/[-+].*$/, '').split('.').map(Number);
function compareVersions(a, b) {
  const x = versionParts(a);
  const y = versionParts(b);
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] - y[i];
  return 0;
}

/** The highest `v<major>.<minor>.<patch>` tag below `version` (pre-release tags never shipped), or null. */
export function previousTag(version, tags) {
  return (
    tags
      .filter((t) => /^v\d+\.\d+\.\d+$/.test(t) && compareVersions(t.slice(1), version) < 0)
      .sort((a, b) => compareVersions(b.slice(1), a.slice(1)))[0] ?? null
  );
}

const result = (check, subject, ok, detail = '') => ({ check, subject, status: ok === null ? 'skip' : ok ? 'pass' : 'fail', detail });

/** Checks of latest.json itself. Returns the parsed manifest (null if it does not parse) and the results. */
export function checkManifest(text, version) {
  if (text == null) return { manifest: null, results: [result('latest.json', 'latest.json', false, 'missing')] };
  let manifest;
  try {
    manifest = JSON.parse(text);
  } catch (e) {
    return { manifest: null, results: [result('latest.json', 'latest.json', false, `does not parse: ${e.message}`)] };
  }
  const results = [result('latest.json', 'latest.json', true, 'parses')];
  results.push(result('version', 'latest.json', manifest.version === version, manifest.version === version ? version : `is ${manifest.version}, expected ${version}`));
  const iso = typeof manifest.pub_date === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/.test(manifest.pub_date) && !Number.isNaN(Date.parse(manifest.pub_date));
  results.push(result('pub_date', 'latest.json', iso, iso ? manifest.pub_date : `not an ISO 8601 / RFC 3339 date: ${manifest.pub_date}`));
  const notes = typeof manifest.notes === 'string' && manifest.notes.trim() !== '';
  results.push(result('notes', 'latest.json', notes, notes ? `${manifest.notes.length} chars` : 'empty'));
  const platforms = manifest.platforms ?? {};
  const missing = PLATFORMS.filter((p) => p.required && !platforms[p.key]).map((p) => p.key);
  const present = PLATFORMS.filter((p) => platforms[p.key]).map((p) => p.key);
  results.push(result('platforms', 'latest.json', missing.length === 0, missing.length ? `required platform missing: ${missing.join(', ')}` : present.join(', ')));
  return { manifest, results };
}

/** Compares the key the installed copies hold (previous release) with the one in the current config. */
export function checkPubkeys(previousPubkey, currentPubkey, previousLabel) {
  const prev = parsePublicKey(previousPubkey);
  const cur = parsePublicKey(currentPubkey);
  const same = prev.keyId === cur.keyId && prev.key.equals(cur.key);
  return result(
    'pubkey',
    'tauri.conf.json',
    same,
    same
      ? `${prev.keyId} (${previousLabel} = current config)`
      : `PUBLIC KEY CHANGED: ${previousLabel} ships ${prev.keyId}, src-tauri/tauri.conf.json has ${cur.keyId} – every installed copy would refuse this update and its users must reinstall by hand (docs/UPDATER.md §2)`,
  );
}

/**
 * Runs every check against `source` ({ assets(), readText(name), digest(name, opts), remote?, release? }).
 * `previousPubkey` is the key the installed copies hold (null for a first updater release: the
 * current key is used and the comparison skipped). Returns the results in print order.
 */
export async function verifyRelease({ version, source, previousPubkey, currentPubkey, previousLabel = 'previous release', skipPayload = false }) {
  const results = [];
  if (source.release) {
    const r = source.release;
    const ok = !r.isDraft && !r.isPrerelease;
    results.push(result('release-state', r.tagName, ok, ok ? 'published, not a pre-release' : `${r.isDraft ? 'draft' : 'pre-release'}: invisible to releases/latest (docs/UPDATER.md §3.4)`));
  }
  if (previousPubkey) results.push(checkPubkeys(previousPubkey, currentPubkey, previousLabel));
  else results.push(result('pubkey', 'tauri.conf.json', null, `${previousLabel} has no updater key – verifying with the current one`));
  const trusted = parsePublicKey(previousPubkey ?? currentPubkey);

  const { manifest, results: manifestResults } = checkManifest(source.readText('latest.json'), version);
  results.push(...manifestResults);

  const assets = new Map(source.assets().map((a) => [a.name, a]));
  const digests = new Map();
  const digestOf = (name, opts) => {
    if (!digests.has(name)) digests.set(name, source.digest(name, opts));
    return digests.get(name);
  };

  const checkPlatform = async (p) => {
    const out = [];
    const add = (check, ok, detail) => out.push(result(check, p.key, ok, detail));
    const entry = manifest.platforms[p.key];
    const file = p.file(version);
    const url = assetUrl(version, file);
    add('url', entry.url === url, entry.url === url ? file : `is ${entry.url}, expected ${url}`);
    const asset = assets.get(file);
    add('asset', !!asset && asset.size > 0, !asset ? `${file} not in the release` : asset.size > 0 ? `${asset.size} bytes` : `${file} is empty`);
    const sigFile = source.readText(`${file}.sig`);
    const signature = String(entry.signature ?? '').trim();
    add('signature', sigFile != null && sigFile.trim() === signature, sigFile == null ? `${file}.sig missing` : sigFile.trim() === signature ? `= ${file}.sig` : `differs from ${file}.sig`);
    const signed = signature ? signedVersion(signature) : null;
    add('signed-version', signed === version, signed === version ? `version:${version}` : `trusted comment names ${signed ?? 'no version'}, expected ${version}`);
    let sig;
    try {
      sig = parseSignature(signature);
    } catch (e) {
      add('key-id', false, `signature does not parse: ${e.message}`);
      return out;
    }
    const head = verifyMinisign(trusted, sig, null);
    add('key-id', head.keyId, head.keyId ? sig.keyId : `signed by ${sig.keyId}, installed copies trust ${trusted.keyId}`);
    add('global-signature', head.globalSignature, head.globalSignature ? 'trusted comment verified' : `trusted comment not signed by ${trusted.keyId}: "${sig.trustedComment}"`);
    if (skipPayload) {
      add('payload-signature', null, '--skip-payload');
    } else if (!asset) {
      add('payload-signature', false, 'asset missing');
    } else {
      try {
        const d = await digestOf(file, { keepData: sig.algorithm === 'Ed' });
        const ok = verifyMinisign(trusted, sig, d).payloadSignature;
        const sizeOk = d.size === asset.size;
        add('payload-signature', ok && sizeOk, !sizeOk ? `read ${d.size} bytes, release lists ${asset.size}` : ok ? `${sig.algorithm === 'ED' ? 'BLAKE2b-512 of ' : ''}${d.size} bytes verified` : 'file does not match its signature');
      } catch (e) {
        add('payload-signature', false, e.message);
      }
    }
    return out;
  };
  if (manifest?.platforms) {
    for (const p of PLATFORMS) if (!p.required && !manifest.platforms[p.key]) results.push(result('platform', p.key, null, 'optional, not in latest.json'));
    results.push(...(await Promise.all(PLATFORMS.filter((p) => manifest.platforms[p.key]).map(checkPlatform))).flat());
  }

  const sums = source.readText('SHA256SUMS');
  if (sums == null) {
    results.push(result('sha256sums', 'SHA256SUMS', false, 'missing'));
    return results;
  }
  const { entries, bad } = parseSha256Sums(sums);
  if (bad.length) results.push(result('sha256sums', 'SHA256SUMS', false, `unreadable lines: ${bad.join(' | ')}`));
  const unknown = [...entries.keys()].filter((n) => !assets.has(n));
  results.push(result('sha256sums-listed', 'SHA256SUMS', unknown.length === 0, unknown.length ? `listed but not in the release: ${unknown.join(', ')}` : `${entries.size} files, all present`));
  const mustList = new Set(
    [...assets.keys()].filter((n) => (source.remote ? n !== 'SHA256SUMS' && n !== 'latest.json' : n.startsWith(`Socinus-Studio-${version}-`))),
  );
  for (const p of PLATFORMS) if (manifest?.platforms?.[p.key]) for (const n of [p.file(version), `${p.file(version)}.sig`]) mustList.add(n);
  const unlisted = [...mustList].filter((n) => !entries.has(n));
  results.push(result('sha256sums-complete', 'SHA256SUMS', unlisted.length === 0, unlisted.length ? `not listed: ${unlisted.join(', ')}` : `lists every artifact, .sig and installer`));
  if (!entries.has('latest.json')) results.push(result('sha256sums-complete', 'latest.json', true, 'not listed – fine, it is uploaded last'));

  const notRead = [];
  for (const [name, hash] of entries) {
    if (!assets.has(name)) continue;
    let actual;
    try {
      if (name.endsWith('.sig') || name === 'latest.json') {
        const text = source.readText(name);
        actual = text == null ? null : createHash('sha256').update(text, 'utf8').digest('hex');
      } else if (skipPayload || (source.remote && !digests.has(name))) {
        notRead.push(name);
        continue;
      } else {
        actual = (await digestOf(name)).sha256;
      }
    } catch (e) {
      results.push(result('sha256', name, false, e.message));
      continue;
    }
    results.push(result('sha256', name, actual === hash, actual === hash ? hash.slice(0, 16) : `is ${actual ?? 'unreadable'}, SHA256SUMS says ${hash}`));
  }
  if (notRead.length) results.push(result('sha256', `${notRead.length} files`, null, `${skipPayload ? '--skip-payload' : 'not downloaded (only updater packages are streamed)'}: ${notRead.join(', ')}`));
  return results;
}

/** Release files in a local directory. */
export function localSource(dir) {
  return {
    label: dir,
    remote: false,
    assets: () =>
      readdirSync(dir, { withFileTypes: true })
        .filter((e) => e.isFile())
        .map((e) => ({ name: e.name, size: statSync(join(dir, e.name)).size })),
    readText: (name) => (existsSync(join(dir, name)) ? readFileSync(join(dir, name), 'utf8') : null),
    digest: (name, opts) => digestStream(createReadStream(join(dir, name)), opts),
  };
}

/** HTTPS GET following redirects (GitHub sends release downloads to its asset host). */
export function httpsGet(url, redirects = 0) {
  return new Promise((done, fail) => {
    const req = get(url, { headers: { 'user-agent': 'socinus-studio-verify-updater' } }, (res) => {
      if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location) {
        res.resume();
        if (redirects >= 5) fail(new Error(`GET ${url}: too many redirects`));
        else done(httpsGet(new URL(res.headers.location, url).href, redirects + 1));
      } else if (res.statusCode !== 200) {
        res.resume();
        fail(new Error(`GET ${url}: HTTP ${res.statusCode}`));
      } else done(res);
    });
    req.on('error', fail);
    req.setTimeout(60_000, () => req.destroy(new Error(`GET ${url}: no data for 60 s`)));
  });
}

/** Files of the GitHub release `tag`: listing and small files via `gh`, payloads streamed over HTTPS. */
export function githubSource(tag) {
  const gh = (args) => execFileSync('gh', args, { encoding: 'utf8', maxBuffer: 64 << 20, stdio: ['ignore', 'pipe', 'pipe'] });
  const release = JSON.parse(gh(['release', 'view', tag, '-R', REPO, '--json', 'tagName,isDraft,isPrerelease,assets']));
  const assets = release.assets.map((a) => ({ name: a.name, size: a.size }));
  const texts = new Map();
  return {
    label: `https://github.com/${REPO}/releases/tag/${tag}`,
    remote: true,
    release,
    assets: () => assets,
    readText: (name) => {
      if (!assets.some((a) => a.name === name)) return null;
      if (!texts.has(name)) texts.set(name, gh(['release', 'download', tag, '-R', REPO, '-p', name, '-O', '-']));
      return texts.get(name);
    },
    digest: async (name, opts) => {
      const total = assets.find((a) => a.name === name)?.size ?? 0;
      const started = Date.now();
      let shown = 0;
      const onProgress = (size) => {
        const tenth = total ? Math.floor((size / total) * 10) : 0;
        if (tenth <= shown) return;
        shown = tenth;
        const mib = size / 2 ** 20;
        process.stderr.write(`  ${name}: ${tenth * 10}% of ${Math.round(total / 2 ** 20)} MiB (${(mib / ((Date.now() - started) / 1000)).toFixed(1)} MiB/s)\n`);
      };
      return digestStream(await httpsGet(`https://github.com/${REPO}/releases/download/${tag}/${encodeURIComponent(name)}`), { ...opts, onProgress });
    },
  };
}

/** The live endpoint (`plugins.updater.endpoints[0]`) must serve this release's latest.json once it is the newest. */
async function checkEndpoint(endpoint, version, releaseManifest) {
  try {
    const res = await httpsGet(endpoint);
    const chunks = [];
    for await (const c of res) chunks.push(c);
    const live = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (compareVersions(String(live.version), version) > 0) return result('endpoint', 'releases/latest', null, `${endpoint} serves the newer ${live.version}`);
    const same = live.version === version && JSON.stringify(live) === JSON.stringify(JSON.parse(releaseManifest ?? 'null'));
    return result('endpoint', 'releases/latest', same, same ? `${endpoint} serves this release's latest.json` : `${endpoint} serves ${live.version}${live.version === version ? ' with different content' : ''}`);
  } catch (e) {
    return result('endpoint', 'releases/latest', false, e.message);
  }
}

const configPubkey = (text) => JSON.parse(text).plugins?.updater?.pubkey ?? null;

async function main() {
  const { values: o } = parseArgs({
    options: {
      dir: { type: 'string' },
      version: { type: 'string' },
      previous: { type: 'string' },
      'pubkey-from': { type: 'string' },
      remote: { type: 'boolean', default: false },
      release: { type: 'string' },
      'skip-payload': { type: 'boolean', default: false },
      help: { type: 'boolean', default: false },
    },
  });
  if (o.help) {
    console.log(readFileSync(fileURLToPath(import.meta.url), 'utf8').split('*/')[0].replace(/^#!.*\n\/\*\*\n/, '').replace(/^ \* ?/gm, ''));
    return 0;
  }
  const started = Date.now();
  const version = o.version ?? (o.release ? o.release.replace(/^v/, '') : JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')).version);
  const remote = o.remote || !!o.release;
  const dir = o.dir ? resolve(o.dir) : o.release ? null : resolve(process.env.SOZZINI_RELEASE_DIR ?? join(homedir(), 'Projekte/sozzini-studio-release', version));
  let source;
  if (remote) {
    const gh = githubSource(o.release ?? `v${version}`);
    source = dir ? { ...gh, label: `${dir} against ${gh.label}`, readText: localSource(dir).readText, release: undefined } : gh;
  } else source = localSource(dir);

  const config = readFileSync(join(ROOT, 'src-tauri/tauri.conf.json'), 'utf8');
  const currentPubkey = configPubkey(config);
  const git = (args) => execFileSync('git', ['-C', ROOT, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  const tag = o['pubkey-from'] ?? (o.previous ? `v${o.previous.replace(/^v/, '')}` : previousTag(version, git(['tag', '-l', 'v*']).split('\n')));
  if (!tag) throw new Error(`no v* tag below ${version}; pass --pubkey-from <tag>`);
  const previousPubkey = configPubkey(git(['show', `${tag}:src-tauri/tauri.conf.json`]));

  console.log(`verify-updater ${version}: ${source.label}; trusted key from ${tag}${o['skip-payload'] ? '; --skip-payload' : ''}`);
  const results = await verifyRelease({ version, source, previousPubkey, currentPubkey, previousLabel: tag, skipPayload: o['skip-payload'] });
  if (o.release && !dir) {
    const endpoint = JSON.parse(config).plugins?.updater?.endpoints?.[0];
    if (endpoint) results.push(await checkEndpoint(endpoint, version, source.readText('latest.json')));
  }
  const width = Math.max(...results.map((r) => r.check.length));
  const subjectWidth = Math.max(...results.map((r) => r.subject.length));
  for (const r of results) console.log(`${r.status.toUpperCase().padEnd(4)}  ${r.check.padEnd(width)}  ${r.subject.padEnd(subjectWidth)}  ${r.detail}`);
  const failed = results.filter((r) => r.status === 'fail').length;
  const skipped = results.filter((r) => r.status === 'skip').length;
  const took = `${Math.round((Date.now() - started) / 1000)} s`;
  console.log(failed ? `verify-updater: FAILED (${failed}) – ${took}` : `verify-updater: PASSED${skipped ? ` (${skipped} skipped)` : ''} – ${took}`);
  return failed ? 1 : 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().then(
    (code) => process.exit(code),
    (e) => {
      console.error(`verify-updater: FAILED – ${e.stderr?.toString().trim() || e.message}`);
      process.exit(1);
    },
  );
}
