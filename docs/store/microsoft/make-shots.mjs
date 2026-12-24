#!/usr/bin/env node
/**
 * Makes the Microsoft Store screenshots (`docs/store/microsoft/screenshots/<lang>/`) from the real
 * app with the screenshot mode of `scripts/shots.mjs` and the script `shots.json` next to this file:
 * Windows window chrome (`?platform=windows`), window 1440 × 810 points (16:9), every image scaled
 * to exactly 1920 × 1080.
 *
 *   node docs/store/microsoft/make-shots.mjs                      # all 24 shots (EN, DE, PL)
 *   node docs/store/microsoft/make-shots.mjs --only en-06-live-studio
 *
 * Shot 01 of a language creates its demo documents and shot 08 deletes them, so 05 and 07 need 01.
 *
 * `--script <shots.json>` and `--to <folder>` run another store script the same way (the Mac App
 * Store images, `docs/store/apple-mac/make-shots.mjs`); its Live Studio shots are the ones named
 * `<lang>-NN-live-studio.png`.
 *
 * macOS only, with the content packages (`SOZZINI_CONTENT_DIR`), like `npm run shots`.
 *
 * The Live Studio shots need things the screenshot script cannot do from the main window, done
 * here through the QA hook of debug builds (`src-tauri/src/qahook.rs`):
 * - before anything starts, the demo show (gradient, Greek title, verse lower third, no camera
 *   and no microphone channel) is put into the throw-away profile as the show opened last;
 * - the camera choice is set to "no camera", so the Live Studio never opens a camera;
 * - once the Live Studio has loaded, John 17:3 is sent to it like "Show on stream" does (the
 *   cue handed to `live_open` is taken by the first of React's two development-mode effect runs
 *   and dropped with it);
 * - before each Live Studio shot its list of recently shown verses is emptied, and after the capture
 *   the window is closed, so the next language opens a fresh one.
 *
 * With `SOZZINI_APP_LOCK=<dir>` the app lock (one app instance per machine) is held while the app runs.
 */
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { acquireLock } from '../../../scripts/applock.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../../..');
const args = process.argv.slice(2);
const arg = (name, fallback) => (args.indexOf(name) >= 0 ? args[args.indexOf(name) + 1] : fallback);
const only = arg('--only', '');
const script = resolve(arg('--script', join(here, 'shots.json')));
const screenshots = resolve(arg('--to', join(here, 'screenshots')));

const IDENTIFIER = 'de.mapodev.socinusstudio.shots';
const work = mkdtempSync(join(tmpdir(), 'socinus-store-shots-'));
const homes = join(work, 'tmp');
const qa = join(work, 'qa');
const out = join(work, 'out');
for (const d of [homes, qa, out]) mkdirSync(d);

/** The demo show of the Live Studio shots (format of `src/live/scene/model.ts`, schema 1). */
const full = (fit) => ({ x: 0, y: 0, w: 1, h: 1, rotation: 0, crop: { l: 0, t: 0, r: 0, b: 0 }, fit, hidden: false });
const box = (x, y, w, h) => ({ ...full('fit'), x, y, w, h });
const item = (id, sourceId, layout) => ({ id, sourceId, name: '', visible: true, locked: false, opacity: 1, layouts: { landscape: layout } });
const text = (id, value, size, colour) => ({
  id,
  kind: 'text',
  name: '',
  text: value,
  font: 'display',
  colour,
  background: null,
  align: 'centre',
  size,
  bold: false,
  outline: null,
  outlineWidth: 4,
  shadow: '#07131f',
  wrap: true,
  ticker: false,
  tickerSpeed: 150,
});
const SHOW = {
  name: 'Bible study',
  updatedAt: Date.now(),
  show: {
    schema: 1,
    formats: [
      { id: 'landscape', name: '', base: { w: 1920, h: 1080 }, output: { w: 1920, h: 1080 }, fps: 30, videoKbps: 6000, active: true },
      { id: 'portrait', name: '', base: { w: 1080, h: 1920 }, output: { w: 1080, h: 1920 }, fps: 30, videoKbps: 6000, active: false },
    ],
    sources: [
      { id: 'backdrop', kind: 'colour', name: '', colour: '#0d2236', colour2: '#1b6f78', angle: 135, shape: 'linear', stops: [] },
      text('title', 'τὸν μόνον ἀληθινὸν θεόν', 104, '#f6f1e7'),
      text('subtitle', 'Ἰωάννης 17·3', 52, '#bfe3e0'),
      { id: 'verse-1', kind: 'verse', name: '', layout: 'lowerThird', style: 'ink' },
    ],
    scenes: [
      {
        id: 'scene-1',
        name: '',
        items: [
          item('item-backdrop', 'backdrop', full('stretch')),
          item('item-title', 'title', box(0.08, 0.2, 0.84, 0.16)),
          item('item-subtitle', 'subtitle', box(0.2, 0.38, 0.6, 0.08)),
          item('item-verse', 'verse-1', full('stretch')),
        ],
      },
      { id: 'scene-2', name: '', items: [item('item-backdrop-2', 'backdrop', full('stretch')), item('item-title-2', 'title', box(0.08, 0.38, 0.84, 0.16))] },
      { id: 'scene-3', name: '', items: [item('item-backdrop-3', 'backdrop', full('stretch'))] },
    ],
    programSceneId: 'scene-1',
    audio: { channels: [], master: { volumeDb: 0, limiter: true, limitDb: -1, monitorDb: 0 } },
  },
};

/** A script for the QA hook (`eval.js`, first line `@<window>` for another window than `main`). */
function qaEval(js, window = 'main') {
  writeFileSync(join(work, 'eval.tmp'), `${window === 'main' ? '' : `@${window}\n`}${js}`);
  renameSync(join(work, 'eval.tmp'), join(qa, 'eval.js'));
}

/** The edition of the verse per language (the reader edition of the shots). */
const EDITION = { en: 'KJV', de: 'LUT1912', pl: 'PLBG' };
const cue = (lang) =>
  qaEval(
    `window.__TAURI_INTERNALS__.invoke('plugin:event|emit_to', { target: { kind: 'WebviewWindow', label: 'live' }, event: 'live:cue', payload: { version: '${EDITION[lang] ?? 'KJV'}', canonIds: [43017003] } });`,
  );

let prepared = false;
let lang = 'en';
function prepare() {
  const home = readdirSync(homes).find((f) => f.startsWith('socinus-shots-'));
  if (!home) return;
  const shows = join(homes, home, 'Library/Application Support', IDENTIFIER, 'live-shows');
  mkdirSync(shows, { recursive: true });
  writeFileSync(join(shows, 'store-demo.json'), JSON.stringify(SHOW));
  writeFileSync(join(shows, 'last'), 'store-demo');
  // Same origin as live.html: the Live Studio reads the camera choice from local storage.
  qaEval(`localStorage.setItem('sozzini.live.camera', JSON.stringify({ camera: null, mirror: true }));`);
  prepared = true;
  console.log('make-shots: demo show and "no camera" prepared');
}

const release = process.env.SOZZINI_APP_LOCK ? await acquireLock(process.env.SOZZINI_APP_LOCK, { onWait: (d) => console.log(`make-shots: waiting for the app lock ${d} …`) }) : () => {};
const code = await new Promise((done) => {
  const child = spawn(process.execPath, [join(root, 'scripts/shots.mjs'), '--script', script, '--out', out, ...(only ? ['--only', only] : [])], {
    cwd: root,
    stdio: ['ignore', 'pipe', 'inherit'],
    env: { ...process.env, TMPDIR: homes, SOZZINI_QA_DIR: qa },
  });
  let rest = '';
  child.stdout.on('data', (d) => {
    process.stdout.write(d);
    const lines = (rest + String(d)).split('\n');
    rest = lines.pop() ?? '';
    for (const line of lines) {
      // The workspace is up (after the reload with `?platform=`), before the setup steps: the main
      // window shows the app's page, the origin of live.html too.
      if (!prepared && line.startsWith('[shots] workspace ')) prepare();
      const shot = /^\[shots\] → ([a-z]{2})-/.exec(line);
      if (shot) lang = shot[1];
      // The page of the Live Studio needs a few seconds to load; the shot waits 12 s before the capture.
      if (line === '[shots] window live ready') {
        const l = lang;
        setTimeout(() => cue(l), 5000);
      }
      // Each language starts the Live Studio with an empty "Recently shown" list (same origin as main).
      if (/^\[shots\] → [a-z]{2}-\d\d-live-studio\.png$/.test(line)) qaEval(`localStorage.removeItem('sozzini.live.recentVerses');`);
      if (/^\[shots\] [a-z]{2}-\d\d-live-studio\.png: \d+×\d+/.test(line)) qaEval(`window.__TAURI_INTERNALS__.invoke('live_close');`, 'live');
    }
  });
  child.on('exit', (c) => done(c ?? 1));
});
release();

// `<lang>-NN-name.png` → screenshots/<lang>/NN-name.png
for (const name of existsSync(out) ? readdirSync(out) : []) {
  const m = /^([a-z]{2})-(.+\.png)$/.exec(name);
  if (!m) continue;
  const dir = join(screenshots, m[1]);
  mkdirSync(dir, { recursive: true });
  renameSync(join(out, name), join(dir, m[2]));
}
rmSync(work, { recursive: true, force: true });
process.exit(code);
