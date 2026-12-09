#!/usr/bin/env node
/**
 * Writes `latest.json`, the update manifest the app fetches from
 * https://github.com/mapodev/socinus-studio/releases/latest/download/latest.json (docs/UPDATER.md).
 *
 *   node scripts/release/make-latest-json.mjs [--dir <release dir>] [--notes-file <md>] [--allow-missing]
 *
 * Reads the signed updater artifacts the build scripts copied into the release dir under stable
 * names (`Socinus-Studio-<version>-macOS-aarch64.app.tar.gz` + `.sig`, …), takes the release notes
 * from the CHANGELOG.md section of the version (or --notes-file) and writes `<dir>/latest.json`.
 * Every platform except linux-x86_64 is required (that AppImage can only be built on a native
 * x86_64 Linux machine); --allow-missing writes a partial manifest for test releases.
 * Upload `latest.json` last, after every artifact is on the release.
 */
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const REPO = 'mapodev/socinus-studio';

/** Updater targets and their artifact in the release (stable names from scripts/release/build-*.sh). */
export const PLATFORMS = [
  { key: 'darwin-aarch64', file: (v) => `Socinus-Studio-${v}-macOS-aarch64.app.tar.gz`, required: true },
  { key: 'darwin-x86_64', file: (v) => `Socinus-Studio-${v}-macOS-x86_64.app.tar.gz`, required: true },
  { key: 'windows-x86_64', file: (v) => `Socinus-Studio-${v}-Windows-x64-setup.exe`, required: true },
  { key: 'linux-aarch64', file: (v) => `Socinus-Studio-${v}-Linux-aarch64.AppImage`, required: true },
  { key: 'linux-x86_64', file: (v) => `Socinus-Studio-${v}-Linux-x86_64.AppImage`, required: false },
];

/** Download URL of a release asset (tag `v<version>`). */
export function assetUrl(version, file) {
  return `https://github.com/${REPO}/releases/download/v${version}/${encodeURIComponent(file)}`;
}

/** The CHANGELOG.md section of `version` without its heading ("## [0.3.0] – 2026-12-09"), or ''. */
export function changelogNotes(changelog, version) {
  const lines = changelog.split('\n');
  const start = lines.findIndex((l) => new RegExp(`^## \\[${version.replace(/[.+-]/g, '\\$&')}\\]`).test(l));
  if (start < 0) return '';
  const end = lines.findIndex((l, i) => i > start && /^## /.test(l));
  return lines
    .slice(start + 1, end < 0 ? undefined : end)
    .join('\n')
    .trim();
}

/**
 * The version a `.sig` file (base64 of a minisign signature) is bound to: the `version:` field of
 * its trusted comment, written by `tauri signer sign --app-version`. Null without one. The app
 * (`requireSignedVersion`) rejects a package whose signed version differs from the manifest's.
 */
export function signedVersion(sig) {
  const text = Buffer.from(sig.trim(), 'base64').toString('utf8');
  const comment = text.split('\n').find((l) => l.startsWith('trusted comment:')) ?? '';
  const field = comment.split('\t').find((f) => f.startsWith('version:'));
  return field ? field.slice('version:'.length) : null;
}

/**
 * The manifest for `version`. `signature(file)` returns the content of `<file>.sig` or null when the
 * artifact or its signature is missing. Returns the manifest and the required platforms that lack
 * an artifact or whose signature is not bound to `version`.
 */
export function buildManifest({ version, notes, pubDate, signature }) {
  if (!/^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/.test(version)) throw new Error(`not a release version: ${version}`);
  const platforms = {};
  const missing = [];
  for (const p of PLATFORMS) {
    const file = p.file(version);
    const sig = signature(file);
    if (sig == null || sig.trim() === '') {
      if (p.required) missing.push(`${p.key} (${file} + .sig)`);
      continue;
    }
    const signed = signedVersion(sig);
    if (signed !== version) {
      // Never published: the app would refuse it. Counts as missing, also for optional platforms.
      missing.push(`${p.key} (${file}.sig is signed for ${signed ?? 'no version'}, not ${version})`);
      continue;
    }
    platforms[p.key] = { signature: sig.trim(), url: assetUrl(version, file) };
  }
  return { manifest: { version, notes, pub_date: pubDate, platforms }, missing };
}

function arg(name) {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

function main() {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
  const version = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version;
  const dir = resolve(arg('--dir') ?? process.env.SOZZINI_RELEASE_DIR ?? join(homedir(), 'Projekte/sozzini-studio-release', version));
  const notesFile = arg('--notes-file');
  const notes = notesFile ? readFileSync(notesFile, 'utf8').trim() : changelogNotes(readFileSync(join(root, 'CHANGELOG.md'), 'utf8'), version);
  if (!notes) console.warn(`make-latest-json: no CHANGELOG section for ${version} – the update dialog shows no notes`);
  const signature = (file) => {
    const sig = join(dir, `${file}.sig`);
    return existsSync(join(dir, file)) && existsSync(sig) ? readFileSync(sig, 'utf8') : null;
  };
  const { manifest, missing } = buildManifest({ version, notes, pubDate: new Date().toISOString().replace(/\.\d{3}Z$/, 'Z'), signature });
  if (missing.length && !process.argv.includes('--allow-missing')) {
    console.error(`make-latest-json: missing in ${dir}:\n  ${missing.join('\n  ')}\n(build them with scripts/release/build-*.sh and the updater key, or pass --allow-missing)`);
    process.exit(1);
  }
  const out = join(dir, 'latest.json');
  // Written next to the artifacts and renamed, so a half-written manifest is never uploaded.
  writeFileSync(`${out}.tmp`, `${JSON.stringify(manifest, null, 2)}\n`);
  renameSync(`${out}.tmp`, out);
  console.log(`${out}: ${version}, platforms ${Object.keys(manifest.platforms).join(', ')}${missing.length ? ` (missing: ${missing.join(', ')})` : ''}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) main();
