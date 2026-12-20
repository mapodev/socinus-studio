#!/usr/bin/env node
// Bundled audiobook catalogue of Socinus Studio (ADR 0011 points 4, 5 and 10; plan 1.0.0 AB1).
//
// Outputs (both committed):
// - `src-tauri/data/audiobooks.json`: the Socinus Bible app's `catalog.json` as it is (works,
//   editions, Payhip ids, expected tags, durations; owner decision Q10: no Studio supplement), plus
//   two signals per edition that Studio needs and the app does not:
//   - `chapterMs`: the chapter durations of the edition's complete M4B (the catalogue cut, the
//     timeline of reference for positions), numbers only, no titles;
//   - `fingerprints`: the app's file fingerprints (`v1:<size>:<SHA-256 of the first and last
//     64 KiB>`) of the edition's M4B deliveries (complete file and parts).
// - `public/audiobooks/covers/`: the app's edition covers (300 px JPEG).
//
// Usage:
//   node scripts/import-audiobook-catalog.mjs [--app <socinus-bible checkout>] [--audio <folder>]…
// `--audio` (repeatable) names folders with the shipped deliveries; they are walked for M4B files
// and read with ffprobe (tags, duration, chapters). Paths and titles never reach the output. Without
// `--audio` the chapter durations and fingerprints of the current output file are kept.

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { closeSync, copyFileSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const option = (name) => args.flatMap((a, i) => (a === name && args[i + 1] ? [args[i + 1]] : []));
const app = resolve(option('--app')[0] ?? join(homedir(), 'Projekte/socinus-bible'));
const audioRoots = option('--audio').map((p) => resolve(p));

const OUT = join(root, 'src-tauri/data/audiobooks.json');
const COVERS = join(root, 'public/audiobooks/covers');
const CHUNK = 64 * 1024;
const MAX_COVER = 64 * 1024;

// ------------------------------------------------------------------ the app's comparison rules

const DASHES = /[‐-―−﹘﹣－]/g;
const APOSTROPHES = /[‘’‛ʼ′]/g;
const QUOTES = /[“”„‟«»]/g;
const normalizeTag = (v) => v.normalize('NFC').toLowerCase().replace(DASHES, '-').replace(APOSTROPHES, "'").replace(QUOTES, '"').replace(/\s+/g, ' ').trim();
const tagMatchKey = (album, artist) => `${normalizeTag(album)}\u0000${normalizeTag(artist)}`;
const ROUNDING = { ffprobe: 500, 'product-page': 30_000 };
const matchesCatalogDuration = (edition, totalMs) => Math.abs(totalMs - edition.durationSec * 1000) <= 2000 + ROUNDING[edition.durationSource];

// ------------------------------------------------------------------ catalogue

const catalogPath = join(app, 'apps/mobile/src/audiobooks/catalog.json');
const coverDir = join(app, 'apps/mobile/assets/audiobooks');
if (!existsSync(catalogPath)) throw new Error(`catalog.json not found: ${catalogPath}`);
const catalog = JSON.parse(readFileSync(catalogPath, 'utf8'));
if (catalog.catalogVersion !== 2 || !Array.isArray(catalog.works)) throw new Error('unexpected catalog.json (catalogVersion 2 expected)');

const previous = existsSync(OUT) ? JSON.parse(readFileSync(OUT, 'utf8')) : null;
const previousEdition = (id) => {
  for (const w of previous?.works ?? []) for (const e of w.editions) if (`${w.id}:${e.lang}` === id) return e;
  return null;
};

const editions = new Map(); // edition id → { work, edition }
const byTags = new Map();
for (const work of catalog.works) {
  for (const edition of work.editions) {
    const id = `${work.id}:${edition.lang}`;
    editions.set(id, { work, edition });
    byTags.set(tagMatchKey(edition.album, edition.albumArtist), id);
  }
}

// ------------------------------------------------------------------ deliveries (optional)

function walk(dir, depth = 0) {
  if (depth > 6) return [];
  return readdirSync(dir, { withFileTypes: true }).flatMap((d) => {
    if (d.name.startsWith('.')) return [];
    const p = join(dir, d.name);
    if (d.isDirectory()) return walk(p, depth + 1);
    return d.isFile() && /\.(m4b|m4a)$/i.test(d.name) ? [p] : [];
  });
}

function fingerprint(path) {
  const size = statSync(path).size;
  const fd = openSync(path, 'r');
  try {
    const head = Buffer.alloc(Math.min(size, CHUNK));
    readSync(fd, head, 0, head.length, 0);
    const tailStart = Math.max(0, size - CHUNK);
    const tail = Buffer.alloc(size - tailStart);
    readSync(fd, tail, 0, tail.length, tailStart);
    return `v1:${size}:${createHash('sha256').update(head).update(tail).digest('hex')}`;
  } finally {
    closeSync(fd);
  }
}

function probe(path) {
  const out = execFileSync('ffprobe', ['-v', 'error', '-print_format', 'json', '-show_format', '-show_chapters', path], { encoding: 'utf8', maxBuffer: 64 << 20 });
  const json = JSON.parse(out);
  const tags = Object.fromEntries(Object.entries(json.format?.tags ?? {}).map(([k, v]) => [k.toLowerCase(), String(v)]));
  const durationMs = Math.round(Number(json.format?.duration ?? 0) * 1000);
  const chapters = (json.chapters ?? []).map((c) => Math.round((Number(c.end_time) - Number(c.start_time)) * 1000));
  return { tags, durationMs, chapters };
}

const found = new Map(); // edition id → { chapterMs, fingerprints:Set }
for (const dir of audioRoots) {
  for (const path of walk(dir)) {
    const { tags, durationMs, chapters } = probe(path);
    if (!tags.album) continue;
    const id = [tags.album_artist, tags.artist].filter(Boolean).map((artist) => byTags.get(tagMatchKey(tags.album, artist))).find(Boolean);
    if (!id) continue;
    const entry = found.get(id) ?? { chapterMs: null, fingerprints: new Set() };
    entry.fingerprints.add(fingerprint(path));
    const complete = !tags.track || tags.track === '1/1';
    if (complete && entry.chapterMs === null && chapters.length > 0 && matchesCatalogDuration(editions.get(id).edition, durationMs)) {
      entry.chapterMs = chapters;
    }
    found.set(id, entry);
  }
}

// ------------------------------------------------------------------ output

mkdirSync(COVERS, { recursive: true });
const works = catalog.works.map((work) => ({
  id: work.id,
  rank: work.rank,
  workSlug: work.workSlug,
  author: work.author,
  editions: work.editions.map((edition) => {
    const id = `${work.id}:${edition.lang}`;
    const cover = join(coverDir, edition.cover);
    const bytes = readFileSync(cover);
    if (bytes[0] !== 0xff || bytes[1] !== 0xd8 || bytes.length > MAX_COVER) throw new Error(`cover ${edition.cover}: no JPEG or larger than ${MAX_COVER} bytes`);
    copyFileSync(cover, join(COVERS, edition.cover));
    const hit = found.get(id);
    const old = previousEdition(id);
    const chapterMs = audioRoots.length > 0 ? (hit?.chapterMs ?? []) : (old?.chapterMs ?? []);
    const fingerprints = audioRoots.length > 0 ? [...(hit?.fingerprints ?? [])].sort() : (old?.fingerprints ?? []);
    return { ...edition, chapterMs, fingerprints };
  }),
}));

const out = { catalogVersion: catalog.catalogVersion, retrievedOn: catalog.retrievedOn, works };
// One line per number array keeps the file readable.
const text = JSON.stringify(out, null, 2).replace(/\[\n\s+(\d[\d,\n\s]*?)\n\s+\]/g, (_, body) => `[${body.replace(/\s+/g, '')}]`);
writeFileSync(OUT, `${text}\n`);
const withChapters = works.flatMap((w) => w.editions).filter((e) => e.chapterMs.length > 0).length;
const withFingerprints = works.flatMap((w) => w.editions).filter((e) => e.fingerprints.length > 0).length;
console.log(`audiobooks.json: ${editions.size} editions, ${withChapters} with chapter durations, ${withFingerprints} with delivery fingerprints; ${editions.size} covers`);
