#!/usr/bin/env node
/**
 * Release tests, stage `ui` (docs/RELEASE.md): user flows in the real app, driven in-process through
 * the QA hook of debug builds (`src-tauri/src/qahook.rs`, SOZZINI_QA_DIR) — a Finder drop through
 * the real web-view drag path, scripts evaluated in the window, never synthetic desktop input.
 *
 *   node scripts/release/ui-flows.mjs <debug binary of sozzini-studio>
 *
 * Build the binary with `npx tauri build --debug --no-bundle` (the frontend is embedded; release
 * builds have no QA hook). The app runs with a throw-away HOME, so it never sees the user's data;
 * SOZZINI_CONTENT_DIR names the content package. One app instance at a time (the caller holds the
 * app lock, scripts/release-tests.mjs ui).
 *
 * Flows (issue #16 and the QA rounds of 0.4.0):
 *  1. Drop a Markdown document from folders written decomposed (NFD, as Finder does) onto the
 *     window: the shelf imports it once, with linked Bible references.
 *  2. The UI hands the path back in the composed spelling (NFC): it is still found as approved,
 *     and the second import is refused as a duplicate.
 *  3. Reader: ⌘F / Ctrl+F opens the find bar, a word is found in the chapter.
 *  4. Quit and start again: the book is still on the shelf, nothing is imported or asked again,
 *     no failed shelf command or panic in the app log, the saved session holds no dropped path,
 *     and the path of the last run is no longer approved (`[module:pick]`: the UI asks to choose
 *     the file again).
 *  5. In-app drag (right after 1): a drag with a source in the app reaches the page as HTML5
 *     events (tabs, list rows); a drag from another app goes to the file-drop handler instead
 *     (`src-tauri/src/dragroute.rs`).
 */
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const bin = process.argv[2];
if (!bin || !existsSync(bin)) {
  console.error('ui-flows: node scripts/release/ui-flows.mjs <debug binary>');
  process.exit(2);
}
const content = process.env.SOZZINI_CONTENT_DIR;
if (!content || !existsSync(join(content, 'bible.szdb'))) {
  console.error('ui-flows: SOZZINI_CONTENT_DIR must name the content package');
  process.exit(2);
}

// Physical path (macOS: /var → /private/var) so the dropped path is the one the app sees.
const work = realpathSync(mkdtempSync(join(tmpdir(), 'ui-flows-')));
const home = join(work, 'home');
const qa = join(work, 'qa');
mkdirSync(qa, { recursive: true });
const folder = join(home, 'Documents', 'ARTIEKLN UND BÜCHER', 'Bibel Projekt', 'Trinität').normalize('NFD');
mkdirSync(folder, { recursive: true });
const doc = join(folder, 'Notizen über die Trinität – Römerbrief.md'.normalize('NFD'));
writeFileSync(
  doc,
  '# Notizen über die Dreieinigkeit\n\nWie Joh 3,16 sagt, hat Gott die Welt geliebt.\n\n## Römerbrief\n\nVgl. Röm 8,28 und Röm 5,8; dazu 1 Kor 8,6.\n',
);

const failures = [];
function check(name, ok, detail) {
  console.log(`ui-flows:   ${name}: ${ok ? 'OK' : 'FAILED'}${!ok && detail !== undefined ? ` - ${typeof detail === 'string' ? detail : JSON.stringify(detail)}` : ''}`);
  if (!ok) failures.push(name);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let app = null;
let out = '';
/** Output of every start (stdout/stderr: Rust panics print `panicked` there). */
let allOut = '';
async function start(label) {
  out = '';
  app = spawn(bin, [], {
    env: { ...process.env, HOME: home, SOZZINI_QA_DIR: qa, SOZZINI_BUDGET: '1', SOZZINI_CONTENT_DIR: content },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const take = (b) => {
    out += b;
    allOut += b;
  };
  app.stdout.on('data', take);
  app.stderr.on('data', take);
  for (let t = 0; t < 240 && !out.includes('STARTUP|chapter-ready|'); t++) {
    if (app.exitCode !== null) break;
    await sleep(500);
  }
  const ok = out.includes('STARTUP|chapter-ready|');
  check(`${label}: the reader shows a chapter`, ok, out.split('\n').slice(-15).join('\n'));
  if (!ok) await finish();
}
async function quit() {
  if (!app || app.exitCode !== null) return;
  const done = new Promise((r) => app.once('exit', r));
  app.kill('SIGTERM');
  await Promise.race([done, sleep(15000)]);
  if (app.exitCode === null && app.signalCode === null) app.kill('SIGKILL');
}

let seq = 0;
/** Evaluates an async function body in the window `main` and returns its JSON result. */
async function evaluate(body, timeoutMs = 30000) {
  const id = ++seq;
  const js = `(async () => {
    const emit = (p) => window.__TAURI_INTERNALS__.invoke('plugin:event|emit', { event: 'qa-result', payload: p });
    const invoke = (cmd, args) => window.__TAURI_INTERNALS__.invoke(cmd, args ?? {});
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    try { emit({ id: ${id}, ok: true, value: await (async () => { ${body} })() }); }
    catch (e) { emit({ id: ${id}, ok: false, error: String(e && e.message || e) }); }
  })();`;
  writeFileSync(join(qa, 'eval.js'), js);
  const results = join(qa, 'result.txt');
  for (let t = 0; t < timeoutMs / 250; t++) {
    await sleep(250);
    if (!existsSync(results)) continue;
    for (const line of readFileSync(results, 'utf8').split('\n')) {
      if (!line.trim()) continue;
      let r;
      try {
        r = JSON.parse(line);
        if (typeof r === 'string') r = JSON.parse(r);
      } catch {
        continue;
      }
      if (r.id === id) {
        if (!r.ok) throw new Error(r.error);
        return r.value;
      }
    }
  }
  throw new Error(`no answer from the window within ${timeoutMs} ms (is this a debug build with the QA hook?)`);
}

/** Runs one flow step; an exception is a failed check, not a crash of the runner. */
async function flow(name, fn) {
  try {
    await fn();
  } catch (e) {
    check(name, false, e.message);
  }
}

/** Text of the session files the app wrote under the throw-away HOME. */
function sessionFiles() {
  const texts = [];
  for (const base of [join(home, 'Library', 'Application Support'), join(home, '.local', 'share')]) {
    if (!existsSync(base)) continue;
    for (const d of readdirSync(base)) {
      for (const f of ['sessions.json', 'windows.json']) {
        const p = join(base, d, f);
        if (existsSync(p)) texts.push(readFileSync(p, 'utf8'));
      }
    }
  }
  return texts;
}

/** Text of every log file the app wrote under the throw-away HOME (macOS ~/Library/Logs, Linux ~/.local/share). */
function appLog() {
  const files = [];
  const walk = (d) => {
    if (!existsSync(d)) return;
    for (const e of readdirSync(d, { withFileTypes: true })) {
      if (e.isDirectory()) walk(join(d, e.name));
      else if (e.name.endsWith('.log')) files.push(join(d, e.name));
    }
  };
  walk(join(home, 'Library', 'Logs'));
  walk(join(home, '.local', 'share'));
  return files.map((f) => readFileSync(f, 'utf8')).join('\n');
}

async function finish() {
  await quit();
  rmSync(work, { recursive: true, force: true });
  console.log(`ui-flows: ${failures.length ? `FAILED: ${failures.join(', ')}` : 'PASSED'}`);
  process.exit(failures.length ? 1 : 0);
}
process.on('SIGINT', () => void finish());

// ---------------------------------------------------------------------------------------------

await start('first start');

await flow('drop', async () => {
  writeFileSync(join(qa, 'drop.txt'), `${doc}\n`);
  const books = await evaluate(`
    for (let i = 0; i < 80; i++) {
      const list = await invoke('books_list');
      if (list.length > 0) { await sleep(500); return { list: await invoke('books_list'), shelf: document.body.innerText.includes('Notizen über die Dreieinigkeit') }; }
      await sleep(250);
    }
    return { list: await invoke('books_list'), shelf: false };
  `);
  const list = books.list;
  check('a dropped document becomes one book', list.length === 1, list.map((b) => b.title));
  check('the book keeps its title', list[0]?.title === 'Notizen über die Dreieinigkeit', list[0]?.title);
  check('its Bible references are linked at import', (list[0]?.stats?.refs ?? 0) >= 4 && list[0]?.stats?.refsLinked === true, list[0]?.stats);
  check('the shelf shows the book', books.shelf === true);
});

// In-app drags (tabs, list rows) must reach the page as HTML5 events, other apps' drags the
// file-drop handler (src-tauri/src/dragroute.rs). The QA hook drags a text over the window
// through the web view's drag-destination methods, once with a source in the app, once without.
await flow('in-app drag', async () => {
  const listen = `
    window.__dnd = { dom: [], tauri: [], text: null };
    for (const type of ['dragenter', 'dragover', 'drop']) {
      window.addEventListener(type, (e) => {
        window.__dnd.dom.push(type);
        e.preventDefault();
        if (type === 'drop') window.__dnd.text = e.dataTransfer?.getData('text/plain') ?? null;
      }, true);
    }
    const I = window.__TAURI_INTERNALS__;
    for (const event of ['tauri://drag-enter', 'tauri://drag-drop']) {
      await invoke('plugin:event|listen', { event, target: { kind: 'Any' }, handler: I.transformCallback(() => window.__dnd.tauri.push(event)) });
    }
    return true;`;
  const collect = `
    for (let i = 0; i < 30 && !window.__dnd.dom.includes('drop') && !window.__dnd.tauri.includes('tauri://drag-drop'); i++) await sleep(150);
    await sleep(400);
    const r = { ...window.__dnd };
    window.__dnd.dom = []; window.__dnd.tauri = []; window.__dnd.text = null;
    return r;`;
  await evaluate(listen);
  writeFileSync(join(qa, 'drag.txt'), 'in-app\ntext:socinus-probe\n');
  const inApp = await evaluate(collect);
  check('an in-app drag reaches the page (HTML5 drop with its data)', inApp.text === 'socinus-probe', inApp);
  check('an in-app drag does not go to the file-drop handler', inApp.tauri.length === 0, inApp);
  writeFileSync(join(qa, 'drag.txt'), 'external\ntext:socinus-probe\n');
  const external = await evaluate(collect);
  check('a drag from another app goes to the file-drop handler', external.tauri.includes('tauri://drag-enter'), external);
  check('a drag from another app does not reach the page', !external.dom.includes('drop'), external);
});

await flow('duplicate', async () => {
  const r = await evaluate(`
    try { await invoke('books_create', { path: ${JSON.stringify(doc.normalize('NFC'))}, meta: { title: '', author: '', license: '', lang: '', description: '', bookType: '' } }); return 'imported twice'; }
    catch (e) { return String(e && e.message || e); }
  `);
  check('the composed (NFC) spelling of the dropped path is found as approved', !/module:pick/.test(r), r);
  check('a second import of the same file is refused as a duplicate', /duplicate/.test(r), r);
});

await flow('find', async () => {
  const r = await evaluate(`
    const text = document.querySelector('.rd-text');
    if (!text) return { error: 'no reader text' };
    (text.closest('[tabindex]') || text).focus();
    const mac = navigator.platform.startsWith('Mac');
    const ev = new KeyboardEvent('keydown', { key: 'f', code: 'KeyF', metaKey: mac, ctrlKey: !mac, bubbles: true, cancelable: true });
    (document.activeElement || document.body).dispatchEvent(ev);
    for (let i = 0; i < 20 && !document.querySelector('.find-bar .find-input'); i++) await sleep(100);
    const input = document.querySelector('.find-bar .find-input');
    if (!input) return { bar: false };
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, 'Gott');
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await sleep(800);
    return { bar: true, count: document.querySelector('.find-bar .find-count')?.textContent ?? '' };
  `);
  check('⌘F opens the find bar in the reader', r.bar === true, r);
  check('the find bar finds a word of the chapter', /\d/.test(r.count ?? ''), r);
});

await quit();
await start('second start');

await flow('restart', async () => {
  const r = await evaluate(`
    await sleep(4000);
    return { list: await invoke('books_list') };
  `);
  check('the book is still on the shelf after a restart', r.list.length === 1 && r.list[0].title === 'Notizen über die Dreieinigkeit', r.list.map((b) => b.title));
  const log = appLog();
  const bad = [...log.split('\n'), ...allOut.split('\n')].filter((l) => /books_create|books_pick|books_from_clipboard|\[module:pick\]| panic: |panicked|ui:react:/.test(l));
  check('no failed shelf command, panic or render error in the app log', bad.length === 0, bad.slice(0, 5).join('\n'));
  const again = await evaluate(`
    try { await invoke('books_create', { path: ${JSON.stringify(doc)}, meta: { title: '', author: '', license: '', lang: '', description: '', bookType: '' } }); return 'read without a new choice'; }
    catch (e) { return String(e && e.message || e); }
  `);
  check('a path chosen in the last run must be chosen again ([module:pick])', again.startsWith('[module:pick]'), again);
  // The workspace is saved as the session files: no dropped path may be in them (0.3.1 saved it
  // there and replayed it on every start).
  const saved = sessionFiles();
  const name = 'Notizen über die Trinität';
  check('the session files were written', saved.length > 0, 'no sessions.json/windows.json');
  check('no dropped path in the saved workspace', !saved.some((t) => t.includes(name.normalize('NFC')) || t.includes(name.normalize('NFD')) || t.includes('"drop"')));
});

await finish();
