#!/usr/bin/env node
/**
 * Prüft ein gebautes Paket (Ordner, .app, entpacktes .dmg/.AppImage oder einzelne Datei) auf
 *  1. Klartext aus den Werken (Stichproben aus der Klartext-library.db der Pipeline),
 *  2. Schlüsselmaterial (Geheimwert y und Dateischlüssel K_f, roh und als Hex),
 *  3. unverschlüsselte SQLite-Dateien — außer dem offenen Datenpaket `open.sqlite` (ADR 0006), dessen
 *     Tabellen, Spalten und Indizes aber genau der Positivliste `scripts/open-data/schema.json`
 *     entsprechen müssen (keine eigenen DE/PL-Spalten, Alignments, Sichten oder Trigger).
 * Aufruf: node scripts/check-package.mjs <pfad> --library <pipeline/out/library.db> [--samples 300]
 * Bricht mit Code 1 ab, wenn etwas gefunden wird.
 */
import { execFileSync } from 'node:child_process';
import { lstatSync, readdirSync, readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { readSchema, schemaFindings } from './open-data/check-schema.mjs';

const args = process.argv.slice(2);
const target = args[0];
const libIdx = args.indexOf('--library');
const library = libIdx >= 0 ? args[libIdx + 1] : null;
const samplesIdx = args.indexOf('--samples');
const nSamples = samplesIdx >= 0 ? Number(args[samplesIdx + 1]) : 300;
if (!target || !library) {
  console.error('Aufruf: check-package.mjs <pfad> --library <library.db> [--samples N]');
  process.exit(2);
}

// Symlinks are not followed: a .dmg links to /Applications, which is not part of the package.
function walk(p, out = []) {
  const st = lstatSync(p);
  if (st.isDirectory()) for (const e of readdirSync(p)) walk(join(p, e), out);
  else if (st.isFile()) out.push(p);
  return out;
}

// 1. Stichproben: Ausschnitte von 48 Zeichen aus zufälligen Absätzen aller Sprachen.
const rows = execFileSync(
  'sqlite3',
  [library, `SELECT json_extract(json,'$.text') FROM block WHERE length(json_extract(json,'$.text')) > 160 ORDER BY random() LIMIT ${nSamples}`],
  { encoding: 'utf8', maxBuffer: 64 << 20 },
)
  .split('\n')
  .filter((l) => l.length > 160);
const needles = rows.map((t) => {
  const mid = Math.floor(t.length / 2);
  return { kind: 'Werktext', text: t.slice(mid - 24, mid + 24) };
});

// 2. Schlüssel dieses Baus.
const probe = execFileSync('cargo', ['run', '-q', '--release', '--manifest-path', 'src-tauri/Cargo.toml', '--features', 'tools', '--bin', 'key-probe'], { encoding: 'utf8' });
const keyNeedles = [];
for (const line of probe.split('\n').filter(Boolean)) {
  const hex = line.split(' ').pop();
  keyNeedles.push({ kind: `Schlüssel (${line.split(' ').slice(0, -1).join(' ')})`, bytes: Buffer.from(hex, 'hex') });
  keyNeedles.push({ kind: `Schlüssel-Hex (${line.split(' ').slice(0, -1).join(' ')})`, bytes: Buffer.from(hex, 'utf8') });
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
    if (buf.includes(Buffer.from(n.text, 'utf8'))) findings.push(`${f}: ${n.kind} „${n.text}“`);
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
