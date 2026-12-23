#!/usr/bin/env node
/**
 * Local half of the GitHub Actions release build (docs/RELEASE.md, docs/BUILD-INSTALLERS.md
 * "GitHub Actions"). Run it on the release Mac after `npm run pack`:
 *
 *   node scripts/release/ci-prepare.mjs [--content content] [--material src-tauri/src/keys/material.generated.rs]
 *        [--library <pipeline/out/library.db>] [--key-probe <binary>] [--version <v>] [--ref <branch>]
 *        [--lto thin|fat] [--skip-source-tests] [--no-dispatch] [--dry-run]
 *
 *  1. checks the content package: every file of content/manifest.json present with its SHA-256, the
 *     build id equal to the key material's, FILE_HASHES of the material equal to the manifest; the
 *     paragraphs keep the ids of an earlier uploaded package (`idsFrom`, docs/adr/0014);
 *  2. runs the release tests, stage `source` (private test documents; skipped only for test versions
 *     with --skip-source-tests);
 *  3. writes the encrypted needles for the package check on the runners (text samples from the
 *     plaintext library.db, the content keys from `key-probe`; scripts/release/ci-needles.mjs);
 *  4. uploads the package to the release `content-<build id>` of the PRIVATE repository
 *     mapodev/socinus-studio-content (files ≥ 1.5 GiB in parts; unchanged assets are kept), with
 *     manifest.json, content-assets.json and the needles file;
 *  5. stores the key material as environment secret SOZZINI_KEY_MATERIAL (environment `release`,
 *     base64, sent on stdin) and the build id as variable SOZZINI_CONTENT_BUILD_ID, and keeps a copy
 *     of the material in MATERIAL_ARCHIVE: a secret cannot be read back, and the next package needs
 *     this material to read the ids (`studio-pack --previous … --previous-material …`);
 *  6. starts .github/workflows/release.yml on --ref (default: the current branch, which must be
 *     pushed) with version, build id and LTO mode.
 *
 * Nothing secret is printed; on disk stays only the copy of the key material (0600). The needles file lives in a private temp folder that is
 * deleted afterwards, the material reaches `gh` only on stdin.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, readSync, rmSync, statSync, writeFileSync, writeSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { ASSETS_FILE, CONTENT_REPO_DEFAULT, NEEDLES_FILE, PART_BYTES, contentTag, materialFileHashes, planRelease, sha256File } from './ci.mjs';
import { MIN_SAMPLES, materialBuildId, parseKeyProbe, sampleNeedles, sealNeedles } from './ci-needles.mjs';
import { withoutOpenQuotes } from './open-quotes.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const REPO = 'mapodev/socinus-studio';
const ENVIRONMENT = 'release';
const MATERIAL_ARCHIVE = join(homedir(), '.config/socinus-studio/material');
const SLOT = join(homedir(), 'Projekte/sozzini-studio-targets/bin/slot.sh');

const { values: o } = parseArgs({
  options: {
    content: { type: 'string', default: join(ROOT, 'content') },
    material: { type: 'string', default: join(ROOT, 'src-tauri/src/keys/material.generated.rs') },
    library: { type: 'string', default: process.env.SOZZINI_LIBRARY_DB ?? join(homedir(), 'Projekte/socinus-bible/.claude/worktrees/release-1.0.8/pipeline/out/library.db') },
    'key-probe': { type: 'string' },
    version: { type: 'string' },
    ref: { type: 'string' },
    lto: { type: 'string', default: 'thin' },
    'content-repo': { type: 'string', default: process.env.CONTENT_REPO ?? CONTENT_REPO_DEFAULT },
    samples: { type: 'string', default: '300' },
    'skip-source-tests': { type: 'boolean', default: false },
    'no-dispatch': { type: 'boolean', default: false },
    'dry-run': { type: 'boolean', default: false },
  },
});

// Throws, so that the `finally` below removes the private temp folder; reported by the handler.
class Stop extends Error {}
function fail(msg) {
  throw new Stop(msg);
}
process.on('uncaughtException', (e) => {
  console.error(`ci-prepare: ${e instanceof Stop ? e.message : e.stack ?? e}`);
  process.exit(1);
});
const log = (msg) => console.log(`\n==> ${msg}`);
const gh = (args, opts = {}) => execFileSync('gh', args, { encoding: 'utf8', maxBuffer: 64 << 20, stdio: ['pipe', 'pipe', 'inherit'], ...opts });

// 1. Content package and key material belong together -----------------------------------------
const contentDir = resolve(o.content);
const materialText = readFileSync(resolve(o.material), 'utf8');
const buildId = materialBuildId(materialText);
if (!buildId) fail(`${o.material} is not a key material file`);
const manifest = JSON.parse(readFileSync(join(contentDir, 'manifest.json'), 'utf8'));
if (manifest.buildId !== buildId) fail(`content ${manifest.buildId} and key material ${buildId} are from different pack runs`);
const fileHashes = materialFileHashes(materialText);
const pkgVersion = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')).version;
const version = o.version ?? pkgVersion;
try {
  planRelease({ event: 'workflow_dispatch', pkgVersion, inputVersion: version, inputBuildId: buildId, inputLto: o.lto });
} catch (e) {
  fail(e.message); // the workflow's plan job applies the same rules
}
if (o['skip-source-tests'] && !version.includes('-')) fail('--skip-source-tests is for test versions only (pre-release suffix)');
if (!['thin', 'fat'].includes(o.lto)) fail('--lto must be thin or fat');
if (!manifest.idsFrom) fail('content was packed without --previous: highlights, notes and bookmarks of the users would point to other paragraphs (docs/adr/0014)');
if (manifest.materialReused && !version.includes('-')) console.log('note: content packed with reused key material (fine for previews, PLAN §4.2 asks for fresh material per release)');

log(`content package ${buildId} (${contentDir})`);
const files = [];
for (const f of manifest.files) {
  const path = join(contentDir, f.file);
  if (!existsSync(path)) fail(`${f.file} listed in manifest.json but missing`);
  const sha = await sha256File(path);
  if (sha !== f.sha256) fail(`${f.file}: SHA-256 differs from manifest.json`);
  if (fileHashes.get(f.file) !== sha) fail(`${f.file}: SHA-256 differs from FILE_HASHES of the key material`);
  files.push({ file: f.file, sha256: sha, size: statSync(path).size, path });
  console.log(`  ${f.file.padEnd(16)} ${String(statSync(path).size).padStart(11)} bytes  ${sha.slice(0, 16)}…`);
}
if (fileHashes.size !== files.length) fail('FILE_HASHES of the key material lists other files than manifest.json');

// 2. Release tests, stage source -----------------------------------------------------------------
if (o['skip-source-tests']) console.log('\nnote: release tests stage source skipped (test version)');
else {
  log('release tests, stage source (npm run test:release source)');
  const r = spawnSync('node', [join(ROOT, 'scripts/release-tests.mjs'), 'source'], { stdio: 'inherit', env: { ...process.env, SOZZINI_CONTENT_DIR: contentDir } });
  if (r.status !== 0) fail('release tests, stage source failed');
}

// 3. Encrypted needles ---------------------------------------------------------------------------
log('needles for the package check (text samples + content keys, encrypted)');
if (!existsSync(o.library)) fail(`plaintext library.db not found: ${o.library} (--library or SOZZINI_LIBRARY_DB)`);
const rows = execFileSync('sqlite3', [o.library, `SELECT json_extract(json,'$.text') FROM block WHERE length(json_extract(json,'$.text')) > 160 ORDER BY random() LIMIT ${Number(o.samples)}`], {
  encoding: 'utf8',
  maxBuffer: 64 << 20,
}).split('\n');
const drawn = sampleNeedles(rows);
const samples = withoutOpenQuotes(drawn, join(contentDir, 'open.sqlite'));
if (samples.length < drawn.length) console.log(`  ${drawn.length - samples.length} sample(s) left out: Bible quotes that the open data holds too`);
if (samples.length < MIN_SAMPLES) fail(`only ${samples.length} text samples from ${o.library}`);
let probe = o['key-probe'];
if (!probe) {
  // The probe prints the keys of the material compiled into it: build it from exactly this material.
  if (resolve(o.material) !== join(ROOT, 'src-tauri/src/keys/material.generated.rs'))
    fail('--material is not the checkout\'s key material: pass --key-probe <binary built with it>');
  const target = process.env.CARGO_TARGET_DIR ?? join(ROOT, 'src-tauri/target');
  const cargo = ['cargo', 'build', '-q', '--release', '--manifest-path', join(ROOT, 'src-tauri/Cargo.toml'), '--features', 'tools', '--bin', 'key-probe'];
  const r = existsSync(SLOT) ? spawnSync('sh', [SLOT, ...cargo], { stdio: 'inherit' }) : spawnSync(cargo[0], cargo.slice(1), { stdio: 'inherit' });
  if (r.status !== 0) fail('building key-probe failed');
  probe = join(target, 'release', 'key-probe');
}
if (!readFileSync(probe).includes(Buffer.from(buildId, 'latin1'))) fail(`${probe} was not built with the key material of ${buildId}`);
const keys = parseKeyProbe(execFileSync(probe, [], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] }));
const expectedKeys = 1 + files.filter((f) => f.file.endsWith('.szdb')).length;
if (keys.length < expectedKeys) fail(`key-probe printed ${keys.length} keys, expected at least ${expectedKeys}`);
const priv = mkdtempSync(join(tmpdir(), 'ci-prepare-'));
// Removed on every way out: normal end, failure (`fail` throws), Ctrl-C.
process.on('exit', () => rmSync(priv, { recursive: true, force: true }));
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(sig, () => process.exit(130));
chmodSync(priv, 0o700);
const needlesPath = join(priv, NEEDLES_FILE);
writeFileSync(needlesPath, sealNeedles({ buildId, samples, keys }, Buffer.from(materialText)), { mode: 0o600 });
console.log(`  ${samples.length} text samples, ${keys.length} keys → ${NEEDLES_FILE} (AES-256-GCM)`);

try {
  // 4. Private content repository ----------------------------------------------------------------
  const repo = o['content-repo'];
  log(`content repository ${repo}`);
  const info = JSON.parse(gh(['api', `repos/${repo}`]));
  if (info.private !== true || info.visibility !== 'private') fail(`${repo} is not private – stop, the content package must never be public`);
  console.log(`  private: yes`);
  if (manifest.idsFrom === buildId) fail('this package has the build id of the package it follows (--reuse --previous): the upload would replace the released files; pack without --reuse');
  // Only released packages are uploaded here: ids taken from a package that users never had are as
  // good as new ones.
  const previous = contentTag(manifest.idsFrom);
  if (spawnSync('gh', ['release', 'view', previous, '--repo', repo, '--json', 'tagName'], { encoding: 'utf8' }).status !== 0)
    fail(`the ids of this content come from package ${manifest.idsFrom}, which is not in ${repo}: pack with --previous <content of the last release>`);
  console.log(`  ids kept from ${previous}`);
  const current = spawnSync('gh', ['variable', 'get', 'SOZZINI_CONTENT_BUILD_ID', '--repo', REPO], { encoding: 'utf8' }).stdout?.trim();
  if (current && current !== manifest.idsFrom && current !== buildId)
    console.log(`  note: the package set for the builds is ${current}: make sure that users have ${manifest.idsFrom}, not a later one`);
  const tag = contentTag(buildId);
  const assets = {
    buildId,
    files: files.map((f) => ({ file: f.file, sha256: f.sha256, size: f.size, parts: f.size >= PART_BYTES ? partNames(f) : [] })),
  };
  if (o['dry-run']) {
    console.log(`  dry run: would upload ${files.length} files (${assets.files.filter((f) => f.parts.length).length} in parts) to release ${tag}`);
  } else {
    const empty = spawnSync('gh', ['api', `repos/${repo}/commits?per_page=1`], { encoding: 'utf8' }).status !== 0;
    if (empty) {
      // A release needs a commit to point at: one README, nothing else is ever committed there.
      const readme = '# Socinus Studio – content packages\n\nPrivate. Encrypted content packages for the release build of mapodev/socinus-studio, one release per content build id (`content-<build id>`), uploaded by `scripts/release/ci-prepare.mjs`. Never make this repository public.\n';
      gh(['api', '-X', 'PUT', `repos/${repo}/contents/README.md`, '-f', 'message=docs: describe the repository', '-f', `content=${Buffer.from(readme).toString('base64')}`], { stdio: ['ignore', 'ignore', 'inherit'] });
      console.log('  initial commit (README.md)');
    }
    const existing = spawnSync('gh', ['release', 'view', tag, '--repo', repo, '--json', 'assets'], { encoding: 'utf8' });
    const have = new Map();
    if (existing.status === 0) for (const a of JSON.parse(existing.stdout).assets) have.set(a.name, a);
    else gh(['release', 'create', tag, '--repo', repo, '--title', `Content ${buildId}`, '--notes', `Encrypted content package ${buildId} for Socinus Studio (${files.length} files). Uploaded by scripts/release/ci-prepare.mjs.`], { stdio: ['ignore', 'ignore', 'inherit'] });
    const upload = (path, name, sha) => {
      const a = have.get(name);
      const digest = a?.digest?.replace(/^sha256:/, '');
      if (a && a.size === statSync(path).size && (!digest || digest === sha)) {
        console.log(`  ${name}: already uploaded`);
        return;
      }
      console.log(`  ${name}: uploading ${statSync(path).size} bytes`);
      // The asset name is the file's basename (content files and parts are named as on the release).
      gh(['release', 'upload', tag, path, '--repo', repo, '--clobber'], { stdio: ['ignore', 'ignore', 'inherit'] });
    };
    for (const f of assets.files) {
      const src = files.find((x) => x.file === f.file);
      if (!f.parts.length) {
        upload(src.path, f.file, f.sha256);
        continue;
      }
      // Parts are written one at a time into the private temp folder and deleted after upload.
      f.parts.forEach((name, i) => {
        const part = join(priv, name);
        writePart(src.path, part, i * PART_BYTES, PART_BYTES);
        upload(part, name, null);
        rmSync(part);
      });
    }
    const assetsPath = join(priv, ASSETS_FILE);
    writeFileSync(assetsPath, `${JSON.stringify(assets, null, 2)}\n`);
    const manifestCopy = join(priv, 'manifest.json');
    writeFileSync(manifestCopy, readFileSync(join(contentDir, 'manifest.json')));
    gh(['release', 'upload', tag, assetsPath, manifestCopy, needlesPath, '--repo', repo, '--clobber'], { stdio: ['ignore', 'ignore', 'inherit'] });
    // Names on the release must be exactly the expected set: nothing else (no BUILD.md, no material).
    const names = JSON.parse(gh(['release', 'view', tag, '--repo', repo, '--json', 'assets'])).assets.map((a) => a.name);
    const expected = new Set([...assets.files.flatMap((f) => (f.parts.length ? f.parts : [f.file])), ASSETS_FILE, 'manifest.json', NEEDLES_FILE]);
    const extra = names.filter((n) => !expected.has(n));
    const missing = [...expected].filter((n) => !names.includes(n));
    if (extra.length || missing.length) fail(`release ${tag}: unexpected assets ${extra.join(', ') || '–'}, missing ${missing.join(', ') || '–'}`);
    console.log(`  release ${tag}: ${names.length} assets`);
  }

  // 5. Secret and variable -----------------------------------------------------------------------
  log(`secret SOZZINI_KEY_MATERIAL (environment ${ENVIRONMENT}) and variable SOZZINI_CONTENT_BUILD_ID`);
  if (o['dry-run']) console.log('  dry run: not set');
  else {
    mkdirSync(MATERIAL_ARCHIVE, { recursive: true, mode: 0o700 });
    writeFileSync(join(MATERIAL_ARCHIVE, `${buildId}.rs`), materialText, { mode: 0o600 });
    gh(['secret', 'set', 'SOZZINI_KEY_MATERIAL', '--env', ENVIRONMENT, '--repo', REPO], { input: Buffer.from(materialText).toString('base64'), stdio: ['pipe', 'ignore', 'inherit'] });
    gh(['variable', 'set', 'SOZZINI_CONTENT_BUILD_ID', '--body', buildId, '--repo', REPO], { stdio: ['ignore', 'ignore', 'inherit'] });
    console.log(`  set for build ${buildId}`);
  }

  // 6. Start the workflow --------------------------------------------------------------------------
  const ref = o.ref ?? execFileSync('git', ['-C', ROOT, 'rev-parse', '--abbrev-ref', 'HEAD'], { encoding: 'utf8' }).trim();
  const local = execFileSync('git', ['-C', ROOT, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  const remote = execFileSync('git', ['-C', ROOT, 'ls-remote', 'origin', `refs/heads/${ref}`], { encoding: 'utf8' }).split('\t')[0];
  if (remote !== local) console.log(`\nwarning: origin/${ref} is ${remote || 'missing'}, this checkout is ${local}: the runners build origin/${ref}`);
  if (o['no-dispatch'] || o['dry-run']) console.log(`\nnot started; to start: gh workflow run release.yml --repo ${REPO} --ref ${ref} -f version=${version} -f build_id=${buildId} -f lto=${o.lto}`);
  else {
    log(`release.yml on ${ref}: version ${version}, build ${buildId}, LTO ${o.lto}`);
    gh(['workflow', 'run', 'release.yml', '--repo', REPO, '--ref', ref, '-f', `version=${version}`, '-f', `build_id=${buildId}`, '-f', `lto=${o.lto}`], { stdio: ['ignore', 'inherit', 'inherit'] });
    console.log(`  follow it: gh run list --repo ${REPO} --workflow release.yml --limit 1, then gh run watch <id> --repo ${REPO}`);
  }
} finally {
  rmSync(priv, { recursive: true, force: true });
}

function partNames(f) {
  return Array.from({ length: Math.ceil(f.size / PART_BYTES) }, (_, i) => `${f.file}.part-${String(i).padStart(3, '0')}`);
}

/** Copies `length` bytes of `src` from `offset` into a new file `dst` (8 MiB chunks). */
function writePart(src, dst, offset, length) {
  const fin = openSync(src, 'r');
  const fout = openSync(dst, 'w', 0o600);
  const chunk = Buffer.alloc(8 << 20);
  try {
    let done = 0;
    while (done < length) {
      const n = readSync(fin, chunk, 0, Math.min(chunk.length, length - done), offset + done);
      if (n === 0) break;
      writeSync(fout, chunk, 0, n);
      done += n;
    }
  } finally {
    closeSync(fin);
    closeSync(fout);
  }
}
