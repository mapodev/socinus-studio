#!/usr/bin/env node
/**
 * Prüft ein gebautes Paket (Ordner, .app, entpacktes .dmg/.AppImage oder einzelne Datei) auf
 *  1. Klartext aus den Werken (Stichproben aus der Klartext-library.db der Pipeline),
 *  2. Schlüsselmaterial (Geheimwert y und Dateischlüssel K_f, roh und als Hex),
 *  3. unverschlüsselte SQLite-Dateien — außer dem offenen Datenpaket `open.sqlite` (ADR 0006), dessen
 *     Tabellen, Spalten und Indizes aber genau der Positivliste `scripts/open-data/schema.json`
 *     entsprechen müssen (keine eigenen DE/PL-Spalten, Alignments, Sichten oder Trigger).
 * Aufruf: node scripts/check-package.mjs <pfad> --library <pipeline/out/library.db> [--samples 300]
 *     or: node scripts/check-package.mjs <pfad> --needles <file> [--material <material.generated.rs>]
 * --needles takes text samples and keys from the encrypted needles file of a CI build
 * (scripts/release/ci-needles.mjs) instead of library.db and key-probe; it is opened with the key
 * material of the checkout (default src-tauri/src/keys/material.generated.rs).
 * Bricht mit Code 1 ab, wenn etwas gefunden wird.
 */
import { execFileSync } from 'node:child_process';
import { lstatSync, readdirSync, readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { readSchema, schemaFindings } from './open-data/check-schema.mjs';
import { openNeedles, parseKeyProbe, sampleNeedles } from './release/ci-needles.mjs';
import { withoutOpenQuotes } from './release/open-quotes.mjs';

const args = process.argv.slice(2);
const target = args[0];
const libIdx = args.indexOf('--library');
const library = libIdx >= 0 ? args[libIdx + 1] : null;
const samplesIdx = args.indexOf('--samples');
const nSamples = samplesIdx >= 0 ? Number(args[samplesIdx + 1]) : 300;
const needlesIdx = args.indexOf('--needles');
const needlesFile = needlesIdx >= 0 ? args[needlesIdx + 1] : null;
const materialIdx = args.indexOf('--material');
const materialFile = materialIdx >= 0 ? args[materialIdx + 1] : 'src-tauri/src/keys/material.generated.rs';
if (!target || (!library && !needlesFile)) {
  console.error('Aufruf: check-package.mjs <pfad> --library <library.db> [--samples N] | --needles <file> [--material <rs>]');
  process.exit(2);
}

// Symlinks are not followed: a .dmg links to /Applications, which is not part of the package.
function walk(p, out = []) {
  const st = lstatSync(p);
  if (st.isDirectory()) for (const e of readdirSync(p)) walk(join(p, e), out);
  else if (st.isFile()) out.push(p);
  return out;
}

let needles;
const keyNeedles = [];
const addKey = (label, hex) => {
  keyNeedles.push({ kind: `Schlüssel (${label})`, bytes: Buffer.from(hex, 'hex') });
  keyNeedles.push({ kind: `Schlüssel-Hex (${label})`, bytes: Buffer.from(hex, 'utf8') });
};
if (needlesFile) {
  // CI build: samples and keys from the encrypted needles file (never printed).
  const payload = openNeedles(readFileSync(needlesFile), readFileSync(materialFile));
  // Findings name the sample by number only: CI logs are public, the excerpt must not reach them.
  needles = payload.samples.map((text, i) => ({ kind: 'Werktext', text, label: `#${i + 1}` }));
  for (const k of payload.keys) addKey(k.label, k.hex);
} else {
  // 1. Stichproben: Ausschnitte von 48 Zeichen aus zufälligen Absätzen aller Sprachen.
  const rows = execFileSync(
    'sqlite3',
    [library, `SELECT json_extract(json,'$.text') FROM block WHERE length(json_extract(json,'$.text')) > 160 ORDER BY random() LIMIT ${nSamples}`],
    { encoding: 'utf8', maxBuffer: 64 << 20 },
  ).split('\n');
  // Without the Bible quotes that the open data holds too; the package's own copy is searched below.
  needles = withoutOpenQuotes(sampleNeedles(rows), new URL('../content/open.sqlite', import.meta.url)).map((text) => ({ kind: 'Werktext', text }));

  // 2. Schlüssel dieses Baus.
  const probe = execFileSync('cargo', ['run', '-q', '--release', '--manifest-path', 'src-tauri/Cargo.toml', '--features', 'tools', '--bin', 'key-probe'], { encoding: 'utf8' });
  for (const k of parseKeyProbe(probe)) addKey(k.label, k.hex);
}

const files = walk(target);
const findings = [];
for (const f of files) {
  const buf = readFileSync(f);
  if (buf.subarray(0, 15).toString('latin1') === 'SQLite format 3') {
    if (basename(f) !== 'open.sqlite') findings.push(`${f}: unverschlüsselte SQLite-Datei`);
    // Own work stays encrypted: the open package holds only allowed tables and columns.
    else for (const s of schemaFindings(readSchema(f))) findings.push(`${f}: offenes Paket: ${s}`);
  }
  for (const n of needles) {
    if (buf.includes(Buffer.from(n.text, 'utf8'))) findings.push(`${f}: ${n.kind} ${n.label ?? `„${n.text}“`}`);
  }
  for (const k of keyNeedles) {
    if (buf.includes(k.bytes)) findings.push(`${f}: ${k.kind}`);
  }
}

console.log(`check-package: ${files.length} Dateien, ${needles.length} Textproben, ${keyNeedles.length} Schlüsselproben`);
if (findings.length) {
  console.error('FUNDE:\n  ' + findings.slice(0, 50).join('\n  '));
  process.exit(1);
}
console.log('check-package: sauber');
