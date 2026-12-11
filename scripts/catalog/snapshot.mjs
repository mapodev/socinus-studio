#!/usr/bin/env node
/**
 * Builds the module catalogue snapshot bundled with the app (ADR 0007):
 * `src-tauri/src/modules/catalog/snapshot.json`, so the catalogue lists modules offline.
 *
 *   node scripts/catalog/snapshot.mjs            # download, check against pins.json, build
 *   node scripts/catalog/snapshot.mjs --pin      # adopt the current upstream indexes as new pins
 *   node scripts/catalog/snapshot.mjs --from DIR # use mods.d.tar.gz + translations.csv from DIR
 *
 * The two upstream index files (CrossWire's `mods.d.tar.gz`, eBible.org's `translations.csv`) are
 * pinned by SHA-256 in `pins.json`: without `--pin` the build stops when upstream changed, so the
 * snapshot always matches a reviewed pin (and `catalog::tests` checks that the snapshot names the
 * pinned hashes). The conversion is the app's own parser (`studio-pack catalog-snapshot`), so the
 * snapshot offers exactly what a refresh in the app would. Raw downloads go to a temp dir and are
 * never committed.
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../..');
const pinsFile = join(here, 'pins.json');
const out = join(root, 'src-tauri/src/modules/catalog/snapshot.json');
const args = process.argv.slice(2);
const pin = args.includes('--pin');
const fromIdx = args.indexOf('--from');
const from = fromIdx >= 0 ? args[fromIdx + 1] : null;

const SOURCES = {
  crosswire: { url: 'https://www.crosswire.org/ftpmirror/pub/sword/raw/mods.d.tar.gz', file: 'mods.d.tar.gz', max: 8 << 20 },
  ebible: { url: 'https://ebible.org/Scriptures/translations.csv', file: 'translations.csv', max: 8 << 20 },
};

const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');

async function download(url, max) {
  const res = await fetch(url, { redirect: 'error', headers: { 'user-agent': 'SocinusStudio-snapshot' } });
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length > max) throw new Error(`${url}: larger than ${max} bytes`);
  return buf;
}

const pins = JSON.parse(readFileSync(pinsFile, 'utf8'));
const work = mkdtempSync(join(tmpdir(), 'catalog-snapshot-'));
try {
  let changed = false;
  for (const [id, s] of Object.entries(SOURCES)) {
    const path = join(work, s.file);
    if (from) copyFileSync(join(from, s.file), path);
    else writeFileSync(path, await download(s.url, s.max));
    const hash = sha256(readFileSync(path));
    const old = pins.sources[id];
    console.log(`${id}: ${hash}${old?.sha256 === hash ? ' (pinned)' : ' (NEW)'}`);
    if (old?.sha256 !== hash) {
      changed = true;
      pins.sources[id] = { url: s.url, sha256: hash };
    }
  }
  if (changed && !pin) {
    console.error('Upstream indexes differ from pins.json. Review, then re-run with --pin to adopt them.');
    process.exit(1);
  }
  if (changed) {
    pins.fetched = Date.now();
    writeFileSync(pinsFile, `${JSON.stringify(pins, null, 2)}\n`);
  }
  execFileSync(
    'cargo',
    ['run', '-q', '--manifest-path', join(root, 'src-tauri/Cargo.toml'), '--features', 'tools', '--bin', 'studio-pack', '--', 'catalog-snapshot',
      join(work, SOURCES.crosswire.file), join(work, SOURCES.ebible.file), String(pins.fetched), out],
    { stdio: 'inherit' },
  );
  console.log(`wrote ${out}`);
} finally {
  rmSync(work, { recursive: true, force: true });
}
