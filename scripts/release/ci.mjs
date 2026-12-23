#!/usr/bin/env node
/**
 * Steps of the GitHub Actions release build (.github/workflows/release.yml,
 * docs/BUILD-INSTALLERS.md "GitHub Actions"). Each subcommand is one workflow step:
 *
 *   node scripts/release/ci.mjs plan                  version, tag, build id of this run (GITHUB_OUTPUT);
 *                                                     refuses a changelog section without a real date
 *   node scripts/release/ci.mjs version <version>     stamps a test version into the five version files
 *   node scripts/release/ci.mjs material              writes the key material from SOZZINI_KEY_MATERIAL
 *                                                     (base64), masks its values, checks the build id
 *   node scripts/release/ci.mjs fetch-content --build-id <id> --needles <file>
 *                                                     downloads the encrypted content package of the
 *                                                     build id from the private content repository
 *                                                     into content/ and checks every SHA-256
 *   node scripts/release/ci.mjs prune-cache --build-id <id> [--material <rs>] <target dir>…
 *                                                     removes this crate's build output from Cargo
 *                                                     target dirs before they are cached, and fails
 *                                                     if anything with the build id is left
 *
 * Secrets never appear on a command line or in the output: the material comes from the environment,
 * the content token reaches only `gh` (GH_TOKEN), and only file names, sizes and hash prefixes of the
 * encrypted package are printed.
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  appendFileSync,
  chmodSync,
  closeSync,
  createReadStream,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
  writeSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { materialBuildId } from './ci-needles.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
export const MATERIAL_PATH = join(ROOT, 'src-tauri/src/keys/material.generated.rs');
export const CONTENT_REPO_DEFAULT = 'mapodev/socinus-studio-content';
/** Release of the content repository that holds the package of one build id. */
export const contentTag = (buildId) => `content-${buildId}`;
/** Assets above this size are uploaded in parts (GitHub allows < 2 GiB per release asset). */
export const PART_BYTES = 1536 * 1024 * 1024;
export const ASSETS_FILE = 'content-assets.json';
export const NEEDLES_FILE = 'check-needles.bin';
const VERSION_RE = /^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/;

function fail(msg) {
  console.error(`ci: ${msg}`);
  process.exit(1);
}

// ---------------------------------------------------------------------------------------------
// plan

/**
 * What a run builds. Tag pushes build exactly the version of the tag, which must equal package.json.
 * A manual run builds package.json's version, or a test version that carries a pre-release suffix
 * (0.4.1-ci.1), so a run can never produce a regular release the code does not declare.
 */
export function planRelease({ event, ref, pkgVersion, inputVersion, inputBuildId, varBuildId, inputLto }) {
  let version;
  if (event === 'push') {
    if (!ref?.startsWith('refs/tags/v')) throw new Error(`push of ${ref}: only tags v* start a release build`);
    version = ref.slice('refs/tags/v'.length);
    if (version !== pkgVersion) throw new Error(`tag v${version} does not match package.json ${pkgVersion}`);
  } else if (event === 'workflow_dispatch') {
    version = inputVersion?.trim() || pkgVersion;
    if (version !== pkgVersion) {
      // Test builds are signed with the real updater key: keep them below the next real versions,
      // so a leaked test package can never hold installed apps back (X.Y.Z-ci.N < X.Y.Z).
      const m = /^(\d+)\.(\d+)\.(\d+)-(?:ci|rc)\.(?:0|[1-9]\d*)$/.exec(version);
      const [maj, min, pat] = pkgVersion.split('-')[0].split('.').map(Number);
      const allowed = [`${maj}.${min}.${pat}`, `${maj}.${min}.${pat + 1}`, `${maj}.${min + 1}.0`, `${maj + 1}.0.0`];
      if (!m || !allowed.includes(`${m[1]}.${m[2]}.${m[3]}`))
        throw new Error(`version ${version} differs from package.json ${pkgVersion}: only test versions <${allowed.join('|')}>-ci.N or -rc.N may differ`);
    }
  } else {
    throw new Error(`event ${event} does not start a release build`);
  }
  if (!VERSION_RE.test(version)) throw new Error(`not a release version: ${version}`);
  const buildId = (inputBuildId?.trim() || varBuildId?.trim() || '').toLowerCase();
  if (!/^[0-9a-f]{32}$/.test(buildId)) throw new Error('no content build id (input build_id or variable SOZZINI_CONTENT_BUILD_ID, 32 hex digits)');
  const lto = inputLto?.trim() || 'thin';
  if (!['thin', 'fat'].includes(lto)) throw new Error(`lto must be thin or fat, not ${lto}`);
  return { version, tag: `v${version}`, buildId, prerelease: version.includes('-'), stamp: version !== pkgVersion, lto };
}

/**
 * Refuses a CHANGELOG.md whose section of `version` carries no real date (`## [1.0.0] – 2026-12-XX`,
 * `2026-02-30`): the app shows that file as What's New. A regular version needs a section; a test
 * version (X.Y.Z-rc.N) has none of its own, so it can be built before the date is set.
 */
export function checkChangelogDate(changelog, version) {
  const heading = changelog.split(/\r?\n/).find((l) => l.startsWith(`## [${version}]`));
  if (!heading) {
    if (version.includes('-')) return;
    throw new Error(`CHANGELOG.md has no section for ${version}`);
  }
  const date = /^ [–-] (\d{4}-\d{2}-\d{2})$/.exec(heading.slice(`## [${version}]`.length).trimEnd())?.[1];
  const day = date ? new Date(`${date}T00:00:00Z`) : null;
  if (!day || Number.isNaN(day.getTime()) || day.toISOString().slice(0, 10) !== date)
    throw new Error(`CHANGELOG.md: "${heading.trim()}" has no release date (## [${version}] – YYYY-MM-DD)`);
}

function plan() {
  const pkgVersion = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')).version;
  let p;
  try {
    p = planRelease({
      event: process.env.PLAN_EVENT || process.env.GITHUB_EVENT_NAME,
      ref: process.env.GITHUB_REF,
      pkgVersion,
      inputVersion: process.env.INPUT_VERSION,
      inputBuildId: process.env.INPUT_BUILD_ID,
      varBuildId: process.env.VAR_BUILD_ID,
      inputLto: process.env.INPUT_LTO,
    });
    checkChangelogDate(readFileSync(join(ROOT, 'CHANGELOG.md'), 'utf8'), p.version);
  } catch (e) {
    fail(e.message);
  }
  const lines = Object.entries(p).map(([k, v]) => `${k}=${v}`);
  console.log(lines.join('\n'));
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `${lines.join('\n')}\n`);
}

// ---------------------------------------------------------------------------------------------
// version

/** The five version locations of docs/RELEASE.md §2 with `version` stamped in (texts in, texts out). */
export function stampVersion(files, version) {
  if (!VERSION_RE.test(version)) throw new Error(`not a release version: ${version}`);
  const out = {};
  const pkg = JSON.parse(files['package.json']);
  pkg.version = version;
  out['package.json'] = `${JSON.stringify(pkg, null, 2)}\n`;
  const lock = JSON.parse(files['package-lock.json']);
  lock.version = version;
  if (lock.packages?.['']) lock.packages[''].version = version;
  out['package-lock.json'] = `${JSON.stringify(lock, null, 2)}\n`;
  const replaceOnce = (name, re, repl) => {
    if (!re.test(files[name])) throw new Error(`${name}: version field not found`);
    out[name] = files[name].replace(re, repl);
  };
  replaceOnce('src-tauri/tauri.conf.json', /^(  "version": )"[^"]*"/m, `$1"${version}"`);
  replaceOnce('src-tauri/Cargo.toml', /^(\[package\][^[]*?\nversion = )"[^"]*"/m, `$1"${version}"`);
  replaceOnce('src-tauri/Cargo.lock', /(\nname = "sozzini-studio"\r?\nversion = )"[^"]*"/, `$1"${version}"`);
  return out;
}

function version(v) {
  const names = ['package.json', 'package-lock.json', 'src-tauri/tauri.conf.json', 'src-tauri/Cargo.toml', 'src-tauri/Cargo.lock'];
  const files = Object.fromEntries(names.map((n) => [n, readFileSync(join(ROOT, n), 'utf8')]));
  let out;
  try {
    out = stampVersion(files, v);
  } catch (e) {
    fail(e.message);
  }
  for (const [n, text] of Object.entries(out)) writeFileSync(join(ROOT, n), text);
  console.log(`ci: version ${v} stamped into ${names.join(', ')}`);
}

// ---------------------------------------------------------------------------------------------
// material

/**
 * The values of a material.generated.rs a log must never show, in every form a mistake could print
 * them: each byte array as written in the source, as hex and as base64. The build id is not secret
 * (it is in every content file and in manifest.json) and stays readable.
 */
export function materialSecrets(text) {
  const out = new Set();
  for (const m of text.matchAll(/:\s*\[u8;\s*\d+\]\s*=\s*\[([0-9,\s]+)\]/g)) {
    const literal = m[1].trim();
    const bytes = Buffer.from(literal.split(',').map((x) => Number(x.trim())));
    out.add(literal);
    out.add(bytes.toString('hex'));
    out.add(bytes.toString('base64'));
  }
  return [...out];
}

/** FILE_HASHES of the material as Map(file → sha256), empty when the material has none. */
export function materialFileHashes(text) {
  return new Map([...text.matchAll(/\("([^"]+)", "([0-9a-f]{64})"\)/g)].map((m) => [m[1], m[2]]));
}

function material() {
  const b64 = process.env.SOZZINI_KEY_MATERIAL ?? '';
  if (!b64.trim()) fail('secret SOZZINI_KEY_MATERIAL is empty (scripts/release/ci-prepare.mjs sets it)');
  const text = Buffer.from(b64.trim(), 'base64').toString('utf8');
  const secrets = materialSecrets(text);
  // Mask first, then check: nothing below may print a value, but a mask costs nothing.
  if (process.env.GITHUB_ACTIONS === 'true') for (const s of secrets) console.log(`::add-mask::${s}`);
  const id = materialBuildId(text);
  if (!id || secrets.length < 3 * 5) fail('SOZZINI_KEY_MATERIAL is not a material.generated.rs');
  const expected = process.env.EXPECTED_BUILD_ID;
  if (expected && id !== expected) fail(`key material belongs to build ${id}, this run builds ${expected}: run scripts/release/ci-prepare.mjs for the content package to be built`);
  mkdirSync(dirname(MATERIAL_PATH), { recursive: true });
  writeFileSync(MATERIAL_PATH, text, { mode: 0o600 });
  chmodSync(MATERIAL_PATH, 0o600);
  console.log(`ci: key material of build ${id} written (${materialFileHashes(text).size} file hashes)`);
}

// ---------------------------------------------------------------------------------------------
// fetch-content

/** SHA-256 (hex) of a file, streamed. */
export function sha256File(file) {
  return new Promise((done, failed) => {
    const h = createHash('sha256');
    createReadStream(file)
      .on('data', (b) => h.update(b))
      .on('end', () => done(h.digest('hex')))
      .on('error', failed);
  });
}

/**
 * Checks manifest.json, content-assets.json and the material's FILE_HASHES against each other
 * before anything is assembled. Returns the list of files with their parts.
 */
export function checkContentIndex({ manifest, assets, fileHashes, buildId }) {
  if (manifest.buildId !== buildId) throw new Error(`manifest.json belongs to build ${manifest.buildId}, expected ${buildId}`);
  if (assets.buildId !== buildId) throw new Error(`${ASSETS_FILE} belongs to build ${assets.buildId}, expected ${buildId}`);
  const files = manifest.files ?? [];
  if (!files.length) throw new Error('manifest.json lists no files');
  // The key material's FILE_HASHES anchor the download: without them a tampered package would pass.
  if (!fileHashes.size) throw new Error('the key material has no FILE_HASHES');
  for (const f of files) {
    if (!/^[A-Za-z0-9_.-]+$/.test(f.file) || f.file.startsWith('.')) throw new Error(`unexpected file name in manifest.json: ${f.file}`);
    if (!/^[0-9a-f]{64}$/.test(f.sha256 ?? '')) throw new Error(`no SHA-256 for ${f.file} in manifest.json`);
    if (fileHashes.get(f.file) !== f.sha256) throw new Error(`${f.file}: manifest.json and the key material disagree on its SHA-256`);
    const a = assets.files?.find((x) => x.file === f.file);
    if (!a) throw new Error(`${f.file} missing in ${ASSETS_FILE}`);
    if (a.sha256 !== f.sha256) throw new Error(`${f.file}: ${ASSETS_FILE} and manifest.json disagree on its SHA-256`);
    const parts = a.parts ?? [];
    parts.forEach((p, i) => {
      if (p !== `${f.file}.part-${String(i).padStart(3, '0')}`) throw new Error(`${f.file}: unexpected part name ${p} in ${ASSETS_FILE}`);
    });
  }
  if (fileHashes.size !== files.length) throw new Error('the key material lists other files than manifest.json');
  return files.map((f) => {
    const a = assets.files.find((x) => x.file === f.file);
    return { file: f.file, sha256: f.sha256, size: a.size, parts: a.parts?.length ? a.parts : [f.file] };
  });
}

/** Appends a file to an open descriptor in 8 MiB chunks (parts are up to 1.5 GiB). */
function copyInto(src, outFd) {
  const fd = openSync(src, 'r');
  const chunk = Buffer.alloc(8 << 20);
  try {
    for (let n; (n = readSync(fd, chunk, 0, chunk.length, null)) > 0; ) writeSync(outFd, chunk, 0, n);
  } finally {
    closeSync(fd);
  }
}

function arg(name, args) {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
}

async function fetchContent(args) {
  const buildId = arg('--build-id', args);
  const needlesOut = arg('--needles', args);
  const outDir = resolve(arg('--out', args) ?? join(ROOT, 'content'));
  const repo = process.env.CONTENT_REPO || CONTENT_REPO_DEFAULT;
  if (!/^[0-9a-f]{32}$/.test(buildId ?? '')) fail('--build-id <32 hex digits> required');
  if (!needlesOut) fail('--needles <file> required');
  if (!process.env.GH_TOKEN) fail('GH_TOKEN (read token of the content repository, secret SOZZINI_CONTENT_TOKEN) is empty');
  if (!existsSync(MATERIAL_PATH)) fail('key material missing: run `ci.mjs material` first');
  const materialText = readFileSync(MATERIAL_PATH, 'utf8');
  if (materialBuildId(materialText) !== buildId) fail(`key material belongs to build ${materialBuildId(materialText)}, not ${buildId}`);
  if (existsSync(outDir) && readdirSync(outDir).length) fail(`${outDir} is not empty`);

  const dl = mkdtempSync(join(process.env.RUNNER_TEMP || tmpdir(), 'content-'));
  try {
    console.log(`ci: downloading release ${contentTag(buildId)} of ${repo}`);
    execFileSync('gh', ['release', 'download', contentTag(buildId), '--repo', repo, '--dir', dl], { stdio: ['ignore', 'inherit', 'inherit'] });
    const manifest = JSON.parse(readFileSync(join(dl, 'manifest.json'), 'utf8'));
    const assets = JSON.parse(readFileSync(join(dl, ASSETS_FILE), 'utf8'));
    let files;
    try {
      files = checkContentIndex({ manifest, assets, fileHashes: materialFileHashes(materialText), buildId });
    } catch (e) {
      fail(e.message);
    }
    mkdirSync(outDir, { recursive: true });
    for (const f of files) {
      const target = join(outDir, f.file);
      if (f.parts.length === 1 && f.parts[0] === f.file) renameSync(join(dl, f.file), target);
      else {
        const out = openSync(target, 'w');
        try {
          for (const p of f.parts) {
            copyInto(join(dl, p), out);
            rmSync(join(dl, p));
          }
        } finally {
          closeSync(out);
        }
      }
      const actual = await sha256File(target);
      if (actual !== f.sha256) fail(`${f.file}: SHA-256 ${actual} differs from manifest.json ${f.sha256}`);
      if (statSync(target).size !== f.size) fail(`${f.file}: size differs from ${ASSETS_FILE}`);
      console.log(`ci: ${f.file} ${statSync(target).size} bytes, sha256 ${actual.slice(0, 16)}… ok`);
    }
    renameSync(join(dl, 'manifest.json'), join(outDir, 'manifest.json'));
    const extra = readdirSync(outDir).filter((n) => n !== 'manifest.json' && !files.some((f) => f.file === n));
    if (extra.length) fail(`unexpected files in ${outDir}: ${extra.join(', ')}`);
    if (!existsSync(join(dl, NEEDLES_FILE))) fail(`${NEEDLES_FILE} missing in ${contentTag(buildId)}`);
    mkdirSync(dirname(resolve(needlesOut)), { recursive: true });
    renameSync(join(dl, NEEDLES_FILE), resolve(needlesOut));
    console.log(`ci: content package ${buildId} complete (${files.length} files + manifest.json)`);
  } finally {
    rmSync(dl, { recursive: true, force: true });
  }
}

// ---------------------------------------------------------------------------------------------
// prune-cache

/** Build output of this workspace (package sozzini-studio, lib studio_lib, the two tool binaries). */
const OWN = /^(lib)?(sozzini[-_]studio|studio[-_]lib|key[-_]probe|studio[-_]pack)([-.]|$)/;
const KEEP_IN_PROFILE = new Set(['deps', 'build', '.fingerprint', '.cargo-lock', '.cargo-build-lock', '.cargo-artifact-lock']);

/** Profile dirs (release, debug, <triple>/release …) below a Cargo target dir: those with .fingerprint. */
function profileDirs(dir, depth = 0, out = []) {
  if (!existsSync(dir) || depth > 2) return out;
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (!e.isDirectory()) continue;
    const p = join(dir, e.name);
    // Cargo profile dir: `deps` + `.fingerprint` (classic layout) or `build/<package>/<hash>/` with
    // the lock files (the build-dir layout of newer Cargo, e.g. 1.100).
    if (existsSync(join(p, '.fingerprint')) || (existsSync(join(p, 'build')) && existsSync(join(p, '.cargo-lock')))) out.push(p);
    else profileDirs(p, depth + 1, out);
  }
  return out;
}

function walkFiles(p, out = []) {
  const st = lstatSync(p);
  if (st.isDirectory()) for (const e of readdirSync(p)) walkFiles(join(p, e), out);
  else if (st.isFile()) out.push(p);
  return out;
}

/** Whether a file contains `needle` (streamed in chunks with overlap). */
/** True if the file contains any of the byte strings `needles` (one read pass, 8 MiB chunks). */
export function fileContains(file, needles) {
  const list = Array.isArray(needles) ? needles : [needles];
  const longest = Math.max(...list.map((n) => n.length));
  const fd = openSync(file, 'r');
  const chunk = Buffer.alloc(8 << 20);
  let carry = Buffer.alloc(0);
  try {
    for (;;) {
      const n = readSync(fd, chunk, 0, chunk.length, null);
      if (n === 0) return false;
      const buf = Buffer.concat([carry, chunk.subarray(0, n)]);
      if (list.some((needle) => buf.includes(needle))) return true;
      carry = Buffer.from(buf.subarray(Math.max(0, buf.length - longest + 1)));
    }
  } finally {
    closeSync(fd);
  }
}

function pruneCache(args) {
  const buildId = arg('--build-id', args);
  if (!/^[0-9a-f]{32}$/.test(buildId ?? '')) fail('--build-id <32 hex digits> required');
  const materialFile = arg('--material', args);
  const dirs = args.filter((a, i) => !a.startsWith('--') && !['--build-id', '--material'].includes(args[i - 1]));
  if (!dirs.length) fail('prune-cache: no target dir given');
  // The masked key arrays as raw bytes: compiled code keeps them as 32-byte constants.
  const keyArrays = [];
  if (materialFile) {
    if (!existsSync(materialFile)) fail(`prune-cache: ${materialFile} missing (run it before the material is removed)`);
    for (const m of readFileSync(materialFile, 'utf8').matchAll(/:\s*\[u8;\s*\d+\]\s*=\s*\[([0-9,\s]+)\]/g)) {
      keyArrays.push(Buffer.from(m[1].split(',').filter((x) => x.trim() !== '').map((x) => Number(x.trim()))));
    }
    if (keyArrays.length < 5) fail(`prune-cache: ${materialFile} is not a key material file`);
  }
  let removed = 0;
  for (const dir of dirs) {
    for (const profile of profileDirs(resolve(dir))) {
      for (const e of readdirSync(profile)) {
        if (!KEEP_IN_PROFILE.has(e)) {
          rmSync(join(profile, e), { recursive: true, force: true });
          removed++;
        }
      }
      for (const sub of ['deps', 'build', '.fingerprint']) {
        if (!existsSync(join(profile, sub))) continue;
        for (const e of readdirSync(join(profile, sub))) {
          if (OWN.test(e)) {
            rmSync(join(profile, sub, e), { recursive: true, force: true });
            removed++;
          }
        }
      }
    }
  }
  // Nothing that carries the key material or the content package may be cached: the build id is
  // compiled in next to the material, and content files carry it too.
  const needle = Buffer.from(buildId, 'latin1');
  const bad = [];
  let scanned = 0;
  for (const dir of dirs) {
    if (!existsSync(dir)) continue;
    for (const f of walkFiles(resolve(dir))) {
      scanned++;
      if (/\.(szdb|sqlite)$/.test(f) || basename(f) === 'material.generated.rs' || fileContains(f, [needle, ...keyArrays])) bad.push(f);
    }
  }
  if (bad.length) fail(`not cacheable, still holds build output of this crate or content:\n  ${bad.slice(0, 20).join('\n  ')}`);
  console.log(`ci: prune-cache removed ${removed} entries; ${scanned} files left, none with build ${buildId}${keyArrays.length ? ` or the ${keyArrays.length} key arrays` : ''}`);
}

// ---------------------------------------------------------------------------------------------

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [cmd, ...rest] = process.argv.slice(2);
  const cmds = {
    plan: () => plan(),
    version: () => version(rest[0]),
    material: () => material(),
    'fetch-content': () => fetchContent(rest),
    'prune-cache': () => pruneCache(rest),
  };
  if (!cmds[cmd]) fail('commands: plan | version <v> | material | fetch-content --build-id <id> --needles <file> | prune-cache --build-id <id> [--material <rs>] <dir>…');
  await cmds[cmd]();
}
