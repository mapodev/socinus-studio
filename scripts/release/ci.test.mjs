import { describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkChangelogDate, checkContentIndex, fileContains, materialFileHashes, materialSecrets, planRelease, stampVersion } from './ci.mjs';
import { MIN_SAMPLES, materialBuildId, openNeedles, parseKeyProbe, sampleNeedles, sealNeedles } from './ci-needles.mjs';

// A synthetic key material in the layout studio-pack writes (random values, never a real one).
const ID = '0123456789abcdef0123456789abcdef';
const arr = (seed) => Array.from({ length: 32 }, (_, i) => (i * 37 + seed * 11) % 256);
const material = (id = ID) =>
  [
    `pub(crate) const BUILD_ID: &str = "${id}";`,
    ...['SALT', 'S1', 'S2', 'S3', 'P'].map((n, i) => `pub(crate) const ${n}: [u8; 32] = [${arr(i + 1).join(', ')}];`),
    'pub(crate) const FILE_HASHES: &[(&str, &str)] = &[',
    `    ("bible.szdb", "${'a'.repeat(64)}"),`,
    `    ("open.sqlite", "${'b'.repeat(64)}"),`,
    '];',
  ].join('\n');

describe('planRelease', () => {
  const base = { pkgVersion: '0.4.0', varBuildId: ID };
  it('builds the tag of a pushed tag only when package.json carries that version', () => {
    expect(planRelease({ ...base, event: 'push', ref: 'refs/tags/v0.4.0' })).toMatchObject({ version: '0.4.0', tag: 'v0.4.0', prerelease: false, stamp: false, lto: 'thin' });
    expect(() => planRelease({ ...base, event: 'push', ref: 'refs/tags/v0.4.1' })).toThrow(/does not match package.json/);
    expect(() => planRelease({ ...base, event: 'push', ref: 'refs/heads/develop' })).toThrow(/only tags/);
  });
  it('lets a manual run differ from package.json only with a pre-release suffix', () => {
    expect(planRelease({ ...base, event: 'workflow_dispatch', inputVersion: '' })).toMatchObject({ version: '0.4.0', stamp: false });
    expect(planRelease({ ...base, event: 'workflow_dispatch', inputVersion: '0.4.1-ci.1' })).toMatchObject({ version: '0.4.1-ci.1', tag: 'v0.4.1-ci.1', prerelease: true, stamp: true });
    expect(planRelease({ ...base, event: 'workflow_dispatch', inputVersion: '1.0.0-rc.2' })).toMatchObject({ version: '1.0.0-rc.2', prerelease: true });
    expect(() => planRelease({ ...base, event: 'workflow_dispatch', inputVersion: '0.5.0' })).toThrow(/only test versions/);
    expect(() => planRelease({ ...base, event: 'workflow_dispatch', inputVersion: '0.4.1-ci 1' })).toThrow(/only test versions/);
    // Far above the next real versions: a leaked signed package could hold installed apps back.
    expect(() => planRelease({ ...base, event: 'workflow_dispatch', inputVersion: '99.0.0-ci.1' })).toThrow(/only test versions/);
    expect(() => planRelease({ ...base, event: 'workflow_dispatch', inputVersion: '0.4.1-beta' })).toThrow(/only test versions/);
    expect(() => planRelease({ ...base, event: 'workflow_dispatch', inputVersion: '0.4.1-ci.01' })).toThrow(/only test versions/);
  });
  it('needs a content build id and refuses other events', () => {
    expect(() => planRelease({ pkgVersion: '0.4.0', event: 'workflow_dispatch' })).toThrow(/build id/);
    expect(planRelease({ pkgVersion: '0.4.0', event: 'workflow_dispatch', inputBuildId: ID.toUpperCase(), varBuildId: 'x' }).buildId).toBe(ID);
    expect(() => planRelease({ ...base, event: 'pull_request' })).toThrow(/does not start/);
    expect(() => planRelease({ ...base, event: 'pull_request_target' })).toThrow(/does not start/);
    expect(() => planRelease({ ...base, event: 'workflow_dispatch', inputLto: 'off' })).toThrow(/lto/);
  });
});

describe('tauri.linux.conf.json', () => {
  it('the .deb takes the ALSA library under both package names', () => {
    // Debian 13 and Ubuntu 24.04 renamed libasound2; the bundler writes the entry into `Depends:` as it is.
    const conf = JSON.parse(readFileSync(new URL('../../src-tauri/tauri.linux.conf.json', import.meta.url), 'utf8'));
    expect(conf.bundle.linux.deb.depends).toContain('libasound2t64 | libasound2');
  });
});

describe('src-tauri/src/bin', () => {
  it('holds one file per program and no folder', () => {
    // The Tauri bundler takes every entry for a program of its own and wants to pack it: a folder
    // with a module of studio-pack stopped every installer (rehearsal of 1.0.0). Modules go to src/pack/.
    const entries = readdirSync(new URL('../../src-tauri/src/bin/', import.meta.url), { withFileTypes: true });
    expect(entries.filter((e) => !(e.isFile() && e.name.endsWith('.rs'))).map((e) => e.name)).toEqual([]);
    // Each is a tool of the maintainer, built only with the feature `tools`, so none is packed.
    const cargo = readFileSync(new URL('../../src-tauri/Cargo.toml', import.meta.url), 'utf8');
    for (const e of entries) {
      const bin = cargo.split('[[bin]]').slice(1).find((b) => b.includes(`name = "${e.name.slice(0, -3)}"`)) ?? '';
      expect(bin.split(/\n\[/)[0], e.name).toContain('required-features = ["tools"]');
    }
  });
});

describe('checkChangelogDate', () => {
  const log = (heading) => ['# Changelog', '', '## [Unreleased]', '', heading, '', '- x', '', '## [0.5.0] – 2026-12-17', '- old', ''].join('\n');
  it('takes a real date only', () => {
    expect(() => checkChangelogDate(log('## [1.0.0] – 2026-12-24'), '1.0.0')).not.toThrow();
    expect(() => checkChangelogDate(log('## [1.0.0] – 2026-12-24').replaceAll('\n', '\r\n'), '1.0.0')).not.toThrow();
    for (const heading of ['## [1.0.0] – 2026-12-XX', '## [1.0.0]', '## [1.0.0] – ', '## [1.0.0] – 2026-02-30', '## [1.0.0] – 2026-13-01', '## [1.0.0] – 24.12.2026', '## [1.0.0] – 2026-12-24 (planned)'])
      expect(() => checkChangelogDate(log(heading), '1.0.0'), heading).toThrow(/no release date/);
  });
  it('needs a section for a regular version, not for a test version', () => {
    expect(() => checkChangelogDate(log('## [1.0.0] – 2026-12-XX'), '1.0.1')).toThrow(/no section for 1\.0\.1/);
    expect(() => checkChangelogDate(log('## [1.0.0] – 2026-12-XX'), '1.0.0-rc.1')).not.toThrow();
    expect(() => checkChangelogDate(log('## [1.0.0] – 2026-12-XX'), '0.5.0')).not.toThrow();
  });
});

describe('stampVersion', () => {
  it('changes exactly the five version fields', () => {
    const files = {
      'package.json': '{\n  "name": "sozzini-studio",\n  "version": "0.4.0",\n  "dependencies": { "x": "1.0.0" }\n}\n',
      'package-lock.json': '{\n  "name": "sozzini-studio",\n  "version": "0.4.0",\n  "packages": {\n    "": {\n      "version": "0.4.0"\n    },\n    "node_modules/x": {\n      "version": "1.0.0"\n    }\n  }\n}\n',
      'src-tauri/tauri.conf.json': '{\n  "productName": "Socinus Studio",\n  "version": "0.4.0",\n  "plugins": { "x": { "version": "9" } }\n}\n',
      'src-tauri/Cargo.toml': '[package]\nname = "sozzini-studio"\nversion = "0.4.0"\n\n[dependencies]\nserde = { version = "1.0" }\n',
      'src-tauri/Cargo.lock': '[[package]]\nname = "serde"\nversion = "1.0.0"\n\n[[package]]\nname = "sozzini-studio"\nversion = "0.4.0"\n',
    };
    const out = stampVersion(files, '0.4.1-ci.1');
    expect(JSON.parse(out['package.json']).version).toBe('0.4.1-ci.1');
    const lock = JSON.parse(out['package-lock.json']);
    expect([lock.version, lock.packages[''].version, lock.packages['node_modules/x'].version]).toEqual(['0.4.1-ci.1', '0.4.1-ci.1', '1.0.0']);
    expect(out['src-tauri/tauri.conf.json']).toContain('"version": "0.4.1-ci.1"');
    expect(out['src-tauri/tauri.conf.json']).toContain('"version": "9"');
    expect(out['src-tauri/Cargo.toml']).toContain('version = "0.4.1-ci.1"\n\n[dependencies]\nserde = { version = "1.0" }');
    expect(out['src-tauri/Cargo.lock']).toContain('name = "serde"\nversion = "1.0.0"');
    expect(out['src-tauri/Cargo.lock']).toContain('name = "sozzini-studio"\nversion = "0.4.1-ci.1"');
  });
});

describe('key material', () => {
  it('masks every byte array in three spellings, but not the build id', () => {
    const s = materialSecrets(material());
    expect(s).toHaveLength(15);
    expect(s).toContain(arr(1).join(', '));
    expect(s).toContain(Buffer.from(arr(2)).toString('hex'));
    expect(s).toContain(Buffer.from(arr(3)).toString('base64'));
    expect(s.some((x) => x.includes(ID))).toBe(false);
    expect(materialBuildId(material())).toBe(ID);
    expect([...materialFileHashes(material()).keys()]).toEqual(['bible.szdb', 'open.sqlite']);
  });
});

describe('checkContentIndex', () => {
  const manifest = { buildId: ID, files: [{ file: 'bible.szdb', sha256: 'a'.repeat(64) }, { file: 'open.sqlite', sha256: 'b'.repeat(64) }] };
  const assets = { buildId: ID, files: [{ file: 'bible.szdb', sha256: 'a'.repeat(64), size: 10, parts: [] }, { file: 'open.sqlite', sha256: 'b'.repeat(64), size: 5, parts: ['open.sqlite.part-000', 'open.sqlite.part-001'] }] };
  const fileHashes = materialFileHashes(material());
  it('accepts a consistent package and lists the parts to join', () => {
    expect(checkContentIndex({ manifest, assets, fileHashes, buildId: ID })).toEqual([
      { file: 'bible.szdb', sha256: 'a'.repeat(64), size: 10, parts: ['bible.szdb'] },
      { file: 'open.sqlite', sha256: 'b'.repeat(64), size: 5, parts: ['open.sqlite.part-000', 'open.sqlite.part-001'] },
    ]);
  });
  it('refuses another build, hashes the material does not know, and odd file names', () => {
    expect(() => checkContentIndex({ manifest, assets, fileHashes, buildId: 'f'.repeat(32) })).toThrow(/belongs to build/);
    const bad = { ...manifest, files: [{ file: 'bible.szdb', sha256: 'c'.repeat(64) }, manifest.files[1]] };
    expect(() => checkContentIndex({ manifest: bad, assets, fileHashes, buildId: ID })).toThrow(/disagree/);
    const odd = { ...manifest, files: [{ file: '../material.generated.rs', sha256: 'a'.repeat(64) }] };
    expect(() => checkContentIndex({ manifest: odd, assets, fileHashes, buildId: ID })).toThrow(/unexpected file name/);
    expect(() => checkContentIndex({ manifest, assets, fileHashes: new Map(), buildId: ID })).toThrow(/no FILE_HASHES/);
    const traversal = { ...assets, files: [assets.files[0], { ...assets.files[1], parts: ['../../evil', 'open.sqlite.part-001'] }] };
    expect(() => checkContentIndex({ manifest, assets: traversal, fileHashes, buildId: ID })).toThrow(/unexpected part name/);
    const fewer = { ...manifest, files: [manifest.files[0]] };
    expect(() => checkContentIndex({ manifest: fewer, assets, fileHashes, buildId: ID })).toThrow(/other files/);
  });
});

describe('needles file', () => {
  const samples = Array.from({ length: MIN_SAMPLES }, (_, i) => `sample ${i} `.padEnd(48, 'x'));
  const keys = parseKeyProbe(`y ${'1'.repeat(64)}\nk bible.szdb ${'2'.repeat(64)}\n`);
  it('round-trips with the same material only', () => {
    const sealed = sealNeedles({ buildId: ID, samples, keys }, Buffer.from(material()));
    expect(sealed.includes(Buffer.from('sample 1'))).toBe(false);
    expect(sealed.includes(Buffer.from('1'.repeat(64)))).toBe(false);
    expect(openNeedles(sealed, Buffer.from(material()))).toEqual({ buildId: ID, samples, keys });
    expect(() => openNeedles(sealed, Buffer.from(material('f'.repeat(32))))).toThrow(/cannot decrypt/);
    const tampered = Buffer.from(sealed);
    tampered[tampered.length - 1] ^= 1;
    expect(() => openNeedles(tampered, Buffer.from(material()))).toThrow(/cannot decrypt/);
  });
  it('refuses a file too small to check anything and a build id of another material', () => {
    expect(() => sealNeedles({ buildId: ID, samples: samples.slice(1), keys }, Buffer.from(material()))).toThrow(/text samples/);
    expect(() => sealNeedles({ buildId: 'f'.repeat(32), samples, keys }, Buffer.from(material()))).toThrow(/build id/);
  });
  it('takes the middle 48 characters of long paragraphs, like check-package', () => {
    const t = 'a'.repeat(100) + 'MIDDLE' + 'b'.repeat(100);
    expect(sampleNeedles(['short', t])).toEqual([t.slice(Math.floor(t.length / 2) - 24, Math.floor(t.length / 2) + 24)]);
    expect(() => parseKeyProbe('y nothex')).toThrow();
    expect(keys).toEqual([{ label: 'y', hex: '1'.repeat(64) }, { label: 'k bible.szdb', hex: '2'.repeat(64) }]);
  });
});

describe('prune-cache', () => {
  const run = (dir, mat) => {
    try {
      execFileSync(process.execPath, ['scripts/release/ci.mjs', 'prune-cache', '--build-id', ID, '--material', mat, dir], { stdio: 'pipe' });
      return true;
    } catch {
      return false;
    }
  };
  it('removes this crate\'s output and refuses files holding the build id or a key array', () => {
    const root = mkdtempSync(join(tmpdir(), 'prune-test-'));
    try {
      const mat = join(root, 'material.rs');
      writeFileSync(mat, material());
      const t = join(root, 'target');
      const deps = join(t, 'release', 'deps');
      mkdirSync(join(t, 'release', '.fingerprint'), { recursive: true });
      mkdirSync(deps, { recursive: true });
      writeFileSync(join(deps, 'libserde-1234.rlib'), 'third party');
      writeFileSync(join(deps, 'libstudio_lib-abcd.rlib'), Buffer.concat([Buffer.from(ID), Buffer.from(arr(2))]));
      writeFileSync(join(t, 'release', 'sozzini-studio'), 'binary');
      expect(run(t, mat)).toBe(true);
      expect(readdirSync(deps)).toEqual(['libserde-1234.rlib']);
      writeFileSync(join(deps, 'libother-1.rlib'), Buffer.concat([Buffer.from('xx'), Buffer.from(arr(4)), Buffer.from('yy')]));
      expect(run(t, mat)).toBe(false);
      expect(fileContains(join(deps, 'libother-1.rlib'), [Buffer.from(ID), Buffer.from(arr(4))])).toBe(true);
      expect(fileContains(join(deps, 'libserde-1234.rlib'), [Buffer.from(ID), Buffer.from(arr(4))])).toBe(false);
      // Build-dir layout of newer Cargo: <profile>/build/<package>/<hash>/{deps,out,fingerprint}.
      const t2 = join(root, 'target2');
      const rel = join(t2, 'release');
      mkdirSync(join(rel, 'build', 'serde', 'aa', 'out'), { recursive: true });
      mkdirSync(join(rel, 'build', 'sozzini-studio', 'bb', 'out'), { recursive: true });
      mkdirSync(join(rel, 'content'), { recursive: true });
      writeFileSync(join(rel, '.cargo-lock'), '');
      writeFileSync(join(rel, 'build', 'serde', 'aa', 'out', 'private.rs'), 'third party');
      writeFileSync(join(rel, 'build', 'sozzini-studio', 'bb', 'out', 'libstudio_lib.a'), Buffer.from(ID));
      writeFileSync(join(rel, 'content', 'bible.szdb'), 'x');
      writeFileSync(join(rel, 'sozzini-studio'), Buffer.from(ID));
      expect(run(t2, mat)).toBe(true);
      expect(readdirSync(rel).sort()).toEqual(['.cargo-lock', 'build']);
      expect(readdirSync(join(rel, 'build'))).toEqual(['serde']);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
