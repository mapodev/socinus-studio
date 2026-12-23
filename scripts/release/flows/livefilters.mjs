/**
 * Video filters of the Live Studio (1.0.0 package O, docs/livestream/SHOWS.md "Video filters";
 * macOS, QA build):
 *  - the Live Studio opens with its compositor; a show of a red background and a green box (left
 *    half) is laid out in 16:9 and 9:16;
 *  - "Chroma key" from the Filters dock's gallery keys the box out: the program pixel there turns
 *    red in both formats (read back from the compositor, `LiveEngine.qaPixels`);
 *  - a `.cube` that inverts colours is imported through the media library dialog (QA hook:
 *    `live-media-hint.txt` and `panel.txt`) and picked in the LUT filter's file list of the
 *    background: red turns cyan;
 *  - undo takes the LUT filter away again (one editor step), the window closes.
 * The Live Studio cannot emit events: its scripts report through `log_write` (URL-encoded JSON, so
 * the log's quote scrubbing leaves it alone), read back in the window `main` with `log_entries`.
 */
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { sleep } from './lib.mjs';

const MAC = ['darwin'];
const CUBE = ['TITLE "invert"', 'LUT_3D_SIZE 2', '1 1 1', '0 1 1', '1 0 1', '0 0 1', '1 1 0', '0 1 0', '1 0 0', '0 0 0', ''].join('\n');

/** Helpers of the Live Studio's scripts: its store (from the React tree), pixels, clicks. */
const LIVE = `
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const store = (() => {
    const el = document.querySelector('.live-studio');
    if (!el) return null;
    const key = Object.keys(el).find((k) => k.startsWith('__reactFiber$'));
    for (let f = el[key]; f; f = f.return) { const v = f.memoizedProps && f.memoizedProps.value; if (v && typeof v.getState === 'function' && v.getState().show) return v; }
    return null;
  })();
  const S = () => store.getState();
  const click = (el) => el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
  const show = (format) => store.setState((s) => ({ editor: { ...s.editor, formatId: format } }));
  /** The program pixel at (x, y) of output format (drawn when shown in the editor). */
  const pixel = async (format, x, y) => { show(format); await sleep(700); return (await S().engine.qaPixels(format, [[x, y]]))?.[0] ?? null; };
  const near = (a, b, tol = 16) => !!a && b.every((v, i) => Math.abs(a[i] - v) <= tol);
`;

let seq = 0;

/** Runs `body` in the Live Studio and returns its JSON value (through the app log). */
async function live(ctx, body, { timeoutMs = 30000 } = {}) {
  const id = `${Date.now().toString(36)}${++seq}`;
  const js = `@live
(async () => {
  const invoke = (cmd, args) => window.__TAURI_INTERNALS__.invoke(cmd, args ?? {});
  const send = (p) => invoke('log_write', { level: 'info', kind: 'qa', message: 'QA${id}:' + encodeURIComponent(JSON.stringify(p)).replace(/'/g, '%27') });
  ${LIVE}
  try { await send({ ok: true, value: await (async () => { ${body} })() }); }
  catch (e) { await send({ ok: false, error: String((e && e.message) || e) }); }
})();`;
  const file = join(ctx.qa, 'eval.js');
  for (let i = 0; i < 80 && existsSync(file); i++) await sleep(250);
  writeFileSync(file, js);
  for (let i = 0; i < 80 && existsSync(file); i++) await sleep(250);
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    await sleep(500);
    const msg = await ctx.page(`
      let after = 0;
      for (let i = 0; i < 20; i++) {
        const p = await invoke('log_entries', { after, limit: 500 });
        const e = p.entries.find((x) => x.message.startsWith('QA${id}:'));
        if (e) return e.message;
        if (!p.more) return null;
        after = p.rev;
      }
      return null;`);
    if (msg) {
      const r = JSON.parse(decodeURIComponent(msg.slice(msg.indexOf(':') + 1)));
      if (!r.ok) throw new Error(`Live Studio script: ${r.error}`);
      return r.value;
    }
  }
  throw new Error(`no answer from the Live Studio within ${timeoutMs} ms`);
}

export default {
  area: 'livefilters',
  covers: { panels: [], mcp: [] },
  shallow: [],
  flows: [
    {
      name: 'video filters in the Live Studio (chroma key, LUT, both formats)',
      platforms: MAC,
      needs: 'live',
      steps: [
        {
          name: 'the Live Studio opens with its compositor',
          async run(ctx) {
            // English UI first: the undo step finds its button by the English label, and a fresh
            // profile takes the system's language (the Live window follows the app's), as in live-studio.
            await ctx.page(`
              const q = await qa();
              if (q.settings().uiLang !== 'en') { q.run('lang-en'); await waitFor(() => document.documentElement.lang === 'en', 5000, 'English UI'); }
              await invoke('live_open', { cue: null });
              return true;`);
            let ready = null;
            for (let i = 0; i < 12 && !ready?.engine; i++) {
              await sleep(2500);
              ready = await live(ctx, `for (let i = 0; i < 40 && !(store && S().engine); i++) await sleep(250); return store ? { engine: !!S().engine } : null;`, { timeoutMs: 20000 }).catch(() => null);
            }
            ctx.check('the Live Studio has a compositor', !!ready?.engine, ready);
          },
        },
        {
          name: 'a chroma key from the dock keys out the green box in 16:9 and 9:16',
          async run(ctx) {
            const r = await live(
              ctx,
              `
              const s0 = S().show;
              const base = s0.scenes[0].items[0].layouts.landscape;
              const lay = (x, w) => ({ ...base, x, y: 0, w, h: 1, rotation: 0, fit: 'stretch', hidden: false });
              const layouts = (x, w) => ({ landscape: lay(x, w), portrait: lay(x, w) });
              const colour = (id, c) => ({ id, kind: 'colour', name: id, colour: c, colour2: null, angle: 0, shape: 'linear', stops: [] });
              store.setState({ show: { ...s0, formats: s0.formats.map((f) => ({ ...f, active: true })), sources: [colour('qa-bg', '#ff0000'), colour('qa-key', '#00ff00')], scenes: [{ ...s0.scenes[0], items: [
                { id: 'i-bg', sourceId: 'qa-bg', name: '', visible: true, locked: false, opacity: 1, layouts: layouts(0, 1) },
                { id: 'i-key', sourceId: 'qa-key', name: '', visible: true, locked: false, opacity: 1, layouts: layouts(0, 0.5) },
              ] }], programSceneId: s0.scenes[0].id } });
              await sleep(2000);
              const land = S().show.formats.find((f) => f.id === 'landscape').output;
              const port = S().show.formats.find((f) => f.id === 'portrait').output;
              const at = { land: [Math.round(land.w / 4), Math.round(land.h / 2)], port: [Math.round(port.w / 4), Math.round(port.h / 2)] };
              const before = [await pixel('landscape', ...at.land), await pixel('portrait', ...at.port)];
              show('landscape');
              store.setState((s) => ({ editor: { ...s.editor, selected: 'i-key' } }));
              await sleep(600);
              const chip = [...document.querySelectorAll('.live-filters-kind')][1];
              if (chip) click(chip);
              await sleep(1500);
              const after = [await pixel('landscape', ...at.land), await pixel('portrait', ...at.port)];
              show('landscape');
              const filters = S().show.sources.find((s) => s.id === 'qa-key').filters ?? [];
              return { before, after, kinds: filters.map((f) => f.kind), rows: document.querySelectorAll('.live-filters-list > li').length, green: before.every((p) => near(p, [0, 255, 0, 255])), red: after.every((p) => near(p, [255, 0, 0, 255])) };
            `,
              { timeoutMs: 40000 },
            );
            ctx.check('the gallery adds a chroma key to the selected source (one row)', JSON.stringify(r.kinds) === '["chromaKey"]' && r.rows === 1, r);
            ctx.check('without filters the box is green in both formats', r.green, r.before);
            ctx.check('keyed, the box shows the red background in both formats', r.red, r.after);
          },
        },
        {
          name: 'a .cube imported through the library inverts the background; undo takes it away',
          async run(ctx) {
            const cube = join(ctx.work, 'qa-invert.cube');
            writeFileSync(cube, CUBE);
            writeFileSync(join(ctx.qa, 'live-media-hint.txt'), cube);
            // OK of the open panel, pressed until the step ends: on a loaded machine the panel (or
            // its preselected file) comes late, and a single press then went nowhere (QA2: empty
            // library). A press with no panel showing does nothing.
            let pressing = true;
            const presses = (async () => {
              await sleep(3000);
              for (let i = 0; i < 16 && pressing; i++) {
                writeFileSync(join(ctx.qa, 'panel.txt'), 'ok');
                await sleep(2500);
              }
            })();
            const r = await live(
              ctx,
              `
              store.setState((s) => ({ editor: { ...s.editor, selected: 'i-bg' } }));
              await sleep(600);
              const lutChip = [...document.querySelectorAll('.live-filters-kind')][3];
              if (!lutChip) return { error: 'no gallery for the background' };
              click(lutChip);
              await sleep(800);
              await waitForImport();
              await sleep(1500);
              const land = S().show.formats.find((f) => f.id === 'landscape').output;
              const port = S().show.formats.find((f) => f.id === 'portrait').output;
              const filters = S().show.sources.find((s) => s.id === 'qa-bg').filters ?? [];
              const lut = filters.find((f) => f.kind === 'lut');
              const cyan = [await pixel('landscape', Math.round(land.w / 4), Math.round(land.h / 2)), await pixel('portrait', Math.round(port.w / 4), Math.round(port.h / 2))];
              show('landscape');
              const steps = S().editor.history.past.length;
              async function waitForImport() {
                const imp = await (async () => { for (let i = 0; i < 20; i++) { const b = document.querySelector('.live-filter[data-open] .live-filter-import'); if (b) return b; await sleep(250); } return null; })();
                if (!imp) throw new Error('no import button in the LUT filter');
                click(imp);
                for (let i = 0; i < 180 && !(S().show.sources.find((s) => s.id === 'qa-bg').filters ?? []).some((f) => f.kind === 'lut' && f.mediaId); i++) await sleep(250);
              }
              return { mediaId: lut?.mediaId ?? null, cyan, steps, ok: cyan.every((p) => near(p, [0, 255, 255, 255])), library: (S().media?.items ?? []).filter((i) => i.kind === 'lut').map((i) => i.name) };
            `,
              { timeoutMs: 90000 },
            ).finally(() => {
              pressing = false;
            });
            await presses;
            ctx.check('the .cube lands in the media library as a colour table', Array.isArray(r.library) && r.library.includes('qa-invert.cube'), r);
            ctx.check('the LUT filter takes the imported file', typeof r.mediaId === 'string' && r.mediaId.length === 64, r);
            ctx.check('the LUT inverts the background in both formats (red → cyan)', r.ok === true, r.cyan);
            const u = await live(
              ctx,
              `
              const undo = [...document.querySelectorAll('.live-editor-bar button')].find((b) => b.getAttribute('aria-label') === 'Undo' || b.title.startsWith('Undo'));
              const before = (S().show.sources.find((s) => s.id === 'qa-bg').filters ?? []).length;
              // Undo twice: the file choice, then the added filter.
              for (let i = 0; i < 2 && undo; i++) { click(undo); await sleep(400); }
              const after = (S().show.sources.find((s) => s.id === 'qa-bg').filters ?? []).length;
              const land = S().show.formats.find((f) => f.id === 'landscape').output;
              const red = await pixel('landscape', Math.round(land.w / 4), Math.round(land.h / 2));
              return { found: !!undo, before, after, red: near(red, [255, 0, 0, 255]), pixel: red };
            `,
            );
            ctx.check('undo takes the LUT filter away again; the background is red', u.found && u.before === 1 && u.after === 0 && u.red, u);
          },
        },
        {
          name: 'the Live Studio closes',
          async run(ctx) {
            await live(ctx, `setTimeout(() => invoke('live_close'), 50); return true;`).catch(() => null);
            await sleep(2000);
            ctx.check('the app still answers after the Live Studio closed', (await ctx.page('return 1;')) === 1);
          },
        },
      ],
    },
  ],
};
