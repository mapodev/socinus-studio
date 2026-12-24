/**
 * Demo audiobooks for the screenshots (`"demoAudiobooks": true` in `docs/screenshots/shots.json`):
 * silent FLAC files with the tags, chapters and length of published editions, so that Studio
 * recognises them, and a sync file with four weeks of made-up listening time. Never real recordings.
 */
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { derivedId, encodeFile, hlcFmt, newState, putRec } from './sync-vectors/ref.mjs';

const CATALOGUE = join(dirname(fileURLToPath(import.meta.url)), '..', 'src-tauri', 'data', 'audiobooks.json');

/** Catalogue works on the shelf (their English editions). The first has real chapter titles. */
const WORKS = ['rakower-katechismus', 'ueber-jesus-christus-den-retter', 'crell-de-uno-deo-patre', 'religio-rationalis', 'ueber-die-rechtfertigung'];

/** Sections of the Racovian Catechism (after Rees 1818) and their share of the recording. */
const CATECHISM = [
  ['Preface', 6],
  ['Of the Holy Scriptures: Their Authenticity', 7],
  ['Of the Holy Scriptures: Their Sufficiency', 4],
  ['Of the Holy Scriptures: Their Perspicuity', 5],
  ['Of the Way of Salvation', 6],
  ['Of the Nature of God', 9],
  ['Of the Will of God', 7],
  ['Of the Person of Christ', 24],
  ['Of the Prophetic Office of Christ', 10],
  ['Of the Precepts of Christ', 18],
  ['Of the Lord’s Supper', 6],
  ['Of the Baptism of Water', 5],
  ['Of the Promise of Eternal Life', 5],
  ['Of the Promise of the Holy Spirit', 6],
  ['Of the Death of Christ', 14],
  ['Of Faith', 5],
  ['Of Free Will', 9],
  ['Of Justification', 4],
  ['Of the Priestly Office of Christ', 7],
  ['Of the Kingly Office of Christ', 9],
  ['Of the Church of Christ', 11],
];

/** Minutes heard on each of the last 30 days, the oldest first; the zeros end earlier streaks. */
const MINUTES = [0, 0, 22, 35, 18, 41, 27, 0, 33, 48, 30, 52, 25, 18, 44, 0, 0, 31, 36, 47, 28, 55, 62, 40, 34, 51, 45, 58, 37, 26];

/** `[book in WORKS, first day of the next one]`: which book was heard on which of these days. */
const HEARD = [[3, 6], [4, 14], [2, 26], [0, 30]];

const two = (n) => String(n).padStart(2, '0');
const clock = (s) => `${two(Math.floor(s / 3600))}:${two(Math.floor(s / 60) % 60)}:${two(s % 60)}.000`;

function editions() {
  const { works } = JSON.parse(readFileSync(CATALOGUE, 'utf8'));
  return WORKS.map((id) => {
    const work = works.find((w) => w.id === id);
    const edition = work?.editions.find((e) => e.lang === 'en');
    if (!edition) throw new Error(`shots: no English edition of ${id} in the audiobook catalogue`);
    return { ...edition, bookKey: `catalog:${id}:en` };
  });
}

/** `[title, start in seconds]` of the chapters of an edition of `seconds` length. */
function chapters(index, seconds) {
  const list = index === 0 ? CATECHISM : Array.from({ length: Math.max(6, Math.round(seconds / 2400)) }, (_, i) => [`Chapter ${i + 1}`, 5 + ((i * 7) % 5)]);
  const sum = list.reduce((a, [, share]) => a + share, 0);
  let at = 0;
  return list.map(([title, share]) => {
    const start = Math.round((at / sum) * seconds);
    at += share;
    return [title, start];
  });
}

/** Writes the audiobook files into `folder` (ffmpeg; hours of silence take well under 1 MB each). */
export function makeAudiobooks(folder) {
  mkdirSync(folder, { recursive: true });
  editions().forEach((e, index) => {
    const tags = [
      ['album', e.album],
      ['album_artist', e.albumArtist],
      ['title', e.title],
      ['language', 'eng'],
      ...chapters(index, e.durationSec).flatMap(([title, start], i) => {
        const key = `CHAPTER${String(i + 1).padStart(3, '0')}`;
        return [[key, clock(start)], [`${key}NAME`, title]];
      }),
    ];
    const r = spawnSync('ffmpeg', [
      '-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'anullsrc=r=8000:cl=mono', '-t', String(e.durationSec),
      ...tags.flatMap(([k, v]) => ['-metadata', `${k}=${v}`]),
      '-c:a', 'flac', '-frame_size', '16384', join(folder, `${e.title}.flac`),
    ]);
    if (r.status !== 0) throw new Error(`shots: ffmpeg: ${r.error?.message ?? String(r.stderr)}`);
  });
}

/** Writes the sync file with the listening time of `MINUTES`, ending today. */
export function makeListening(file, appVersion) {
  const now = Date.now();
  const device = 'a1b2c3d4e5f60718';
  const h = hlcFmt(now - 3_600_000, 0, device);
  const state = newState();
  const put = (entity, id, fields) => putRec(state, entity, { id, del: { v: false, h }, f: Object.fromEntries(Object.entries(fields).map(([k, v]) => [k, { v, h }])) });
  put('device', `device:${device}`, { name: 'MacBook Air', platform: 'macos', app: 'studio', appVersion, formatVersion: { major: 1, minor: 3 }, instance: '0f1e2d3c4b5a69788796a5b4c3d2e1f0', ackRev: 1, lastSyncAt: now - 3_600_000 });
  const books = editions();
  MINUTES.forEach((minutes, i) => {
    if (minutes === 0) return;
    const d = new Date(now);
    d.setDate(d.getDate() - (MINUTES.length - 1 - i));
    const day = `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
    const at = HEARD.findIndex(([, end]) => i < end);
    const book = books[HEARD[at][0]];
    const chapter = i - (HEARD[at - 1]?.[1] ?? 0);
    const listenedMs = minutes * 60_000;
    put('listeningDay', derivedId('listeningDay', [day, book.bookKey, chapter]), { day, bookKey: book.bookKey, chapter, listenedMs, contentMs: Math.round(listenedMs * 1.2) });
  });
  for (const b of books) put('listeningBook', derivedId('listeningBook', [b.bookKey]), { bookKey: b.bookKey, title: b.title, author: b.albumArtist, totalMs: b.durationSec * 1000, finishedAt: null });
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, encodeFile(state, { syncId: '7b1c2d3e4f5a69788796a5b4c3d2e1f0', rev: 1, writtenBy: device, writtenAt: now - 3_600_000, minor: 3 }));
}
