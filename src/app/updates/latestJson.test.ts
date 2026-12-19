// Tests of the release script that writes the update manifest (scripts/release/make-latest-json.mjs);
// they live here because vitest only collects tests under src/.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { PLATFORMS, assetUrl, buildManifest, changelogNotes, signedVersion, type LatestJson } from '../../../scripts/release/make-latest-json.mjs';
import { timingScale } from '../../testing/budget';

const SCRIPT = fileURLToPath(new URL('../../../scripts/release/make-latest-json.mjs', import.meta.url));
const V = '0.3.0';
/** A `.sig` file as `tauri signer sign` writes it (base64 of the minisign text), bound to `version` or none. */
const sigFile = (file: string, version: string | null) =>
  Buffer.from(
    `untrusted comment: signature from tauri secret key\nRUQ${file}\ntrusted comment: timestamp:1796797982\tfile:${file}${version ? `\tversion:${version}` : ''}\nAAAA\n`,
  ).toString('base64') + '\n';
const all = (file: string) => sigFile(file, V);

describe('make-latest-json', () => {
  it('lists every platform with its release URL and signature', () => {
    const { manifest, missing } = buildManifest({ version: V, notes: 'n', pubDate: '2026-12-09T10:00:00Z', signature: all });
    expect(missing).toEqual([]);
    expect(Object.keys(manifest.platforms).sort()).toEqual(['darwin-aarch64', 'darwin-x86_64', 'linux-aarch64', 'linux-x86_64', 'windows-x86_64']);
    expect(manifest.platforms['darwin-aarch64']).toEqual({
      url: 'https://github.com/mapodev/socinus-studio/releases/download/v0.3.0/Socinus-Studio-0.3.0-macOS-aarch64.app.tar.gz',
      signature: sigFile('Socinus-Studio-0.3.0-macOS-aarch64.app.tar.gz', V).trim(),
    });
    expect(manifest.platforms['windows-x86_64']?.url).toMatch(/\/v0\.3\.0\/Socinus-Studio-0\.3\.0-Windows-x64-setup\.exe$/);
    expect(manifest).toMatchObject({ version: V, notes: 'n', pub_date: '2026-12-09T10:00:00Z' });
  });

  it('leaves out linux-x86_64 without an AppImage, but requires the other platforms', () => {
    const noX64 = (f: string) => (f.includes('Linux-x86_64') ? null : all(f));
    const a = buildManifest({ version: V, notes: '', pubDate: 'x', signature: noX64 });
    expect(a.missing).toEqual([]);
    expect(a.manifest.platforms['linux-x86_64']).toBeUndefined();

    const noIntel = (f: string) => (f.includes('macOS-x86_64') || f.includes('Linux-x86_64') ? null : all(f));
    const b = buildManifest({ version: V, notes: '', pubDate: 'x', signature: noIntel });
    expect(b.missing).toEqual(['darwin-x86_64 (Socinus-Studio-0.3.0-macOS-x86_64.app.tar.gz + .sig)']);
    expect(b.manifest.platforms['darwin-x86_64']).toBeUndefined();
  });

  it('treats an empty signature as missing and refuses non-release versions', () => {
    const { missing } = buildManifest({ version: V, notes: '', pubDate: 'x', signature: (f) => (f.includes('Windows') ? '  \n' : all(f)) });
    expect(missing).toHaveLength(1);
    expect(missing[0]).toContain('windows-x86_64');
    expect(() => buildManifest({ version: 'latest', notes: '', pubDate: 'x', signature: all })).toThrow();
  });

  it('refuses signatures that are not bound to the version (the app requires it)', () => {
    expect(signedVersion(all('a.exe'))).toBe(V);
    expect(signedVersion(sigFile('a.exe', null))).toBeNull();
    expect(signedVersion('not base64 at all')).toBeNull();
    const old = (f: string) => (f.includes('Windows') ? sigFile(f, null) : f.includes('Linux-x86_64') ? sigFile(f, '0.2.0') : all(f));
    const { manifest, missing } = buildManifest({ version: V, notes: '', pubDate: 'x', signature: old });
    expect(missing).toEqual([
      'windows-x86_64 (Socinus-Studio-0.3.0-Windows-x64-setup.exe.sig is signed for no version, not 0.3.0)',
      'linux-x86_64 (Socinus-Studio-0.3.0-Linux-x86_64.AppImage.sig is signed for 0.2.0, not 0.3.0)',
    ]);
    expect(manifest.platforms['windows-x86_64']).toBeUndefined();
  });

  it('only points at the release downloads the app accepts (commands/updates.rs DOWNLOAD_PREFIX)', () => {
    for (const p of PLATFORMS) expect(assetUrl(V, p.file(V)).startsWith('https://github.com/mapodev/socinus-studio/releases/download/')).toBe(true);
  });

  it('takes the release notes from the CHANGELOG section of the version', () => {
    const changelog = ['# Changelog', '', '## [Unreleased]', '', '## [0.3.0] – 2026-12-09', '', '### Added', '- Updates', '', '## [0.2.0] – 2026-12-08', '- old'].join('\n');
    expect(changelogNotes(changelog, '0.3.0')).toBe('### Added\n- Updates');
    expect(changelogNotes(changelog, '0.2.0')).toBe('- old');
    expect(changelogNotes(changelog, '0.4.0')).toBe('');
    expect(changelogNotes('## [0.3.0-rc.1]\nx\n## [0.3.0]\ny', '0.3.0')).toBe('y');
  });

  it('writes latest.json from a release folder and fails when a required artifact is missing', () => {
    const dir = mkdtempSync(join(tmpdir(), 'latest-json-'));
    const version = JSON.parse(readFileSync(fileURLToPath(new URL('../../../package.json', import.meta.url)), 'utf8')).version as string;
    const notes = join(dir, 'notes.md');
    try {
      writeFileSync(notes, 'Release notes\n');
      const required = PLATFORMS.filter((p) => p.required);
      for (const p of required.slice(1)) {
        writeFileSync(join(dir, p.file(version)), 'x');
        writeFileSync(join(dir, `${p.file(version)}.sig`), sigFile(p.file(version), version));
      }
      const run = (...extra: string[]) => execFileSync('node', [SCRIPT, '--dir', dir, '--notes-file', notes, ...extra], { encoding: 'utf8', stdio: 'pipe' });
      expect(() => run()).toThrow(/darwin-aarch64/);
      // An artifact without its signature does not count.
      writeFileSync(join(dir, required[0]!.file(version)), 'x');
      expect(() => run()).toThrow(/darwin-aarch64/);
      const macSig = sigFile(required[0]!.file(version), version);
      writeFileSync(join(dir, `${required[0]!.file(version)}.sig`), macSig);
      run();
      const json = JSON.parse(readFileSync(join(dir, 'latest.json'), 'utf8')) as LatestJson;
      expect(json.version).toBe(version);
      expect(json.notes).toBe('Release notes');
      expect(json.pub_date).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/);
      expect(Object.keys(json.platforms).sort()).toEqual(['darwin-aarch64', 'darwin-x86_64', 'linux-aarch64', 'windows-x86_64']);
      expect(json.platforms['darwin-aarch64']?.signature).toBe(macSig.trim());
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
    // Three node processes: slow on a busy machine.
  }, 60_000 * timingScale());
});
