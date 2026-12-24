#!/usr/bin/env node
/**
 * Verhindert, dass Schlüsselmaterial, Inhaltspakete oder Klartext-Datenbanken ins Repo gelangen.
 * Läuft als pre-commit-Hook (scripts/install-hooks.sh) und vor jedem Release.
 * Prüft die vorgemerkten Dateien (Standard) oder mit --all alle versionierten Dateien.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync, existsSync } from 'node:fs';

const all = process.argv.includes('--all');
const files = execFileSync('git', all ? ['ls-files'] : ['diff', '--cached', '--name-only', '--diff-filter=ACMR'], { encoding: 'utf8' })
  .split('\n')
  .filter(Boolean);

const FORBIDDEN = [
  /(^|\/)material\.generated\.rs$/,
  /\.szdb$/,
  /\.szbackup$/,
  /^content\//,
  /\.(db|sqlite|sqlite3)$/,
  /\.enc\.json$/,
  // signing material: Apple keys and certificates, Windows certificates, keystores
  /\.(p8|p12|pfx|pem|mobileprovision|keystore|jks)$/i,
  /(^|\/)[^/]*\.key$/i,
];

// Private keys in any file: PEM blocks and the updater's minisign secret key, as text or in the
// base64 form `tauri signer` writes ("untrusted comment: rsign/minisign encrypted secret key").
const SECRET_KEY = /-----BEGIN (?:RSA |EC |DSA |OPENSSH |ENCRYPTED )?PRIVATE KEY-----|encrypted secret key|dW50cnVzdGVkIGNvbW1lbnQ6IHJzaWduIGVuY3J5cHRlZCBzZWNyZXQga2V5|dW50cnVzdGVkIGNvbW1lbnQ6IG1pbmlzaWduIGVuY3J5cHRlZCBzZWNyZXQg/;

// Audio (1.0.0 audiobooks, plan §2.4 step 0): no audiobook, recording or production file ever enters
// the repository; only small synthetic test fixtures in their own folder.
const AUDIO = /\.(m4b|m4a|mp3|aac|ogg|oga|opus|flac|wav|aax|aa|mka|webm)$/i;
const AUDIO_FIXTURES = /^src-tauri\/tests\/fixtures\/audio\/[^/]+$/;
const AUDIO_FIXTURE_MAX = 200 * 1024;

const problems = [];
for (const f of files) {
  if (FORBIDDEN.some((re) => re.test(f))) problems.push(`${f}: verbotene Datei (Material/Inhalt)`);
  if (AUDIO.test(f) && !AUDIO_FIXTURES.test(f)) problems.push(`${f}: Audiodatei außerhalb von src-tauri/tests/fixtures/audio/`);
  if (!existsSync(f)) continue;
  const buf = readFileSync(f);
  if (AUDIO.test(f) && buf.length > AUDIO_FIXTURE_MAX) problems.push(`${f}: Audio-Testdatei größer als 200 KB`);
  if (buf.length > 5_000_000 && !/\.(ttf|png|icns|ico)$/.test(f)) problems.push(`${f}: größer als 5 MB`);
  if (buf.subarray(0, 16).toString('latin1').startsWith('SQLite format 3')) problems.push(`${f}: SQLite-Datei`);
  const text = buf.length < 2_000_000 ? buf.toString('utf8') : '';
  if (/SHARE_[ABC]_MASKED|PERM_MASKED/.test(text) && !f.endsWith('studio-pack.rs') && !f.endsWith('keys/mod.rs') && !f.endsWith('check-repo.mjs')) {
    problems.push(`${f}: enthält Schlüsselmaterial-Bezeichner`);
  }
  if (SECRET_KEY.test(text) && !f.endsWith('check-repo.mjs')) problems.push(`${f}: enthält einen privaten Schlüssel`);
}

if (problems.length) {
  console.error('check-repo: Commit abgelehnt\n  ' + problems.join('\n  '));
  process.exit(1);
}
console.log(`check-repo: ${files.length} Dateien geprüft, sauber`);
