/**
 * Studio content cards on air (Live packages S6 and S7, docs/livestream/PLAN.md §13.5), in the real
 * app: each card kind sent from its panel's "On air" button (or the work reader's paragraph menu)
 * to the Live Studio with "Show on stream", which opens the Live Studio and puts the card on air
 * (preview and program, nothing streamed). macOS only: the checks read the Live Studio through
 * the QA hook (`@live` scripts and snapshots).
 *
 *  - teaching cards (S6): word cards G26 and H430, the comparison John 1:1 in LUT1912, RNT1630 and
 *    KJV, a work quote: on air, `qa_guard_units` raised once by the quote's first take and not by
 *    paging or sending it again, the quote text nowhere in the Live Studio's DOM.
 *  - reference cards (S7): Sozzini (portrait) and Wiszowaty (monogram) from the history panel, a
 *    life and John 1:1's voices as timelines, the atlas view as a picture stored once (the same
 *    media id when sent twice), the dossier John 1:1 queued without a change of `qa_guard_units`,
 *    a running plan's card and "Add today's readings" (the plan card, then verse entries).
 *
 * The Live Studio cannot emit events, so its scripts report through `live_publish` (an entry
 * labelled with the result) and the main window reads that back with `live_state`.
 *
 * Snapshots of the Live Studio in 16:9 and 9:16 and of the panels' "On air" buttons (light and
 * dark) go into SOZZINI_LIVECARDS_SHOTS when it is set.
 */
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PAGE_HELPERS, sleep, WAIT_SCALE } from './lib.mjs';

const MAC = ['darwin'];

/** Letters without accents and points (Greek tonos or oxia, Hebrew vowel points). */
const bare = (s) => s.normalize('NFD').replace(/\p{M}/gu, '');

function report(label, value) {
  console.log(`live-cards: ${label}: ${typeof value === 'string' ? value : JSON.stringify(value)}`);
}

/** Snapshot of a window through the QA hook into SOZZINI_LIVECARDS_SHOTS (null when unset). */
async function snap(ctx, name, label = 'main') {
  const dir = process.env.SOZZINI_LIVECARDS_SHOTS;
  if (!dir) return null;
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `${name}.png`);
  rmSync(file, { force: true });
  writeFileSync(join(ctx.qa, 'snap.txt'), `@${label}\n${file}\n`);
  for (let i = 0; i < 120 && !existsSync(file); i++) await sleep(250);
  return existsSync(file) ? file : null;
}

const RUN = Date.now().toString(36);
const ANSWER = `sozzini.qa.livecards.${RUN}`;
let seq = 0;

/**
 * Evaluates an async function body in the Live Studio window and returns its JSON result. The
 * Live window cannot send events: it answers through the web storage both windows share.
 */
async function live(ctx, body, timeoutMs = 60000) {
  const id = ++seq;
  const file = join(ctx.qa, 'eval.js');
  for (let i = 0; i < 40 && existsSync(file); i += 1) await sleep(250);
  writeFileSync(
    file,
    `@live\n(async () => {
      const put = (v) => localStorage.setItem(${JSON.stringify(ANSWER)}, JSON.stringify({ id: ${id}, ...v }));
      ${PAGE_HELPERS}
      try { put({ ok: true, value: await (async () => { ${body} })() }); }
      catch (e) { put({ ok: false, error: String(e && e.message || e) }); }
    })();`,
  );
  // Taken by the hook before the main window's next evaluation writes the same file.
  for (let i = 0; i < 40 && existsSync(file); i += 1) await sleep(250);
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs * WAIT_SCALE) {
    await sleep(400);
    const text = await ctx.page(`return localStorage.getItem(${JSON.stringify(ANSWER)});`, 10000).catch(() => null);
    if (!text) continue;
    const r = JSON.parse(text);
    if (r.id !== id) continue;
    if (!r.ok) throw new Error(`Live window: ${r.error}`);
    return r.value;
  }
  throw new Error('no answer from the Live window');
}

/** Live-window snippet: waits until the preview dock shows the canvas. */
const PREVIEW_READY = `await waitFor(() => document.querySelector('.live-editor'), 30000, 'the Live Studio preview'); await settle(3000, 400);`;

/** Shows `format` ('16:9' → the first, '9:16' → the portrait format) in the Live Studio's editor. */
const showFormat = (ctx, portrait) =>
  live(
    ctx,
    `${PREVIEW_READY}
     const b = [...document.querySelectorAll('.live-editor-formats button')];
     const want = b.find((x) => /9\\s*[:×x]\\s*16|1080×1920|720×1280/.test(x.title + x.textContent));
     (${portrait} ? want : b.find((x) => x !== want))?.click();
     // Screenshots only: a hidden window keeps animations at their first frame.
     if (!document.getElementById('qa-no-motion')) { const st = document.createElement('style'); st.id = 'qa-no-motion'; st.textContent = '*, *::before, *::after { animation: none !important; transition: none !important; }'; document.head.appendChild(st); }
     await sleep(1500);
     return b.length;`,
  );

/** Snapshots of the Live Studio in 16:9 and 9:16. */
async function snapFormats(ctx, name) {
  await showFormat(ctx, false);
  const landscape = await snap(ctx, `${name}-16x9`, 'live');
  await showFormat(ctx, true);
  const portrait = await snap(ctx, `${name}-9x16`, 'live');
  await showFormat(ctx, false);
  return { landscape, portrait };
}

/** Error lines the Live Studio shows (a source that cannot be painted, a refused take). */
const studioErrors = (ctx) =>
  live(
    ctx,
    `${PREVIEW_READY}
     return document.body.innerText.split('\\n').filter((l) => /cannot be shown|could not|failed|error/i.test(l)).slice(0, 6);`,
  );

/** Page helpers of this flow (in scope of every `ctx.page` body below, after lib.mjs's). */
const LC = String.raw`
  const pick = async (label) => {
    const menu = await waitFor(() => document.querySelector('.ctxm[role="menu"]'), 8000, 'the menu');
    await sleep(250);
    const item = [...menu.querySelectorAll('[role^="menuitem"]')].find((e) => (e.textContent || '').trim().startsWith(label));
    if (!item) throw new Error('no menu entry ' + label);
    click(item);
    await sleep(400);
  };
  const english = async () => {
    const q = await qa();
    if (q.settings().uiLang !== 'en') { q.run('lang-en'); await waitFor(() => document.documentElement.lang === 'en', 5000, 'English UI'); }
    return q;
  };
  const liveState = () => invoke('live_state');
  /** Waits until the entry on air is of this kind and not the one before; returns it. */
  const onAir = async (kind, before = null, timeout = 60000) => {
    try {
      return await waitFor(async () => {
        const s = await liveState();
        const e = s && s.entries.find((x) => x.id === s.onAir);
        return e && e.kind === kind && e.id !== before ? e : null;
      }, timeout, 'a ' + kind + ' card on air');
    } catch (err) {
      // What the Live Studio holds instead, for the report.
      const s = await liveState().catch(() => null);
      const on = s && s.entries.find((x) => x.id === s.onAir);
      throw new Error(err.message + ' (on air: ' + (on ? on.kind + ' ' + on.label : 'nothing') + ', entries: ' + (s ? s.entries.map((x) => x.kind).join(',') : 'no Live Studio') + ', notice: ' + ((await qa()).notice()?.text || 'none') + ')');
    }
  };
  const onAirId = async () => (await liveState())?.onAir ?? null;
  /** "Show on stream" (or another entry) of a panel's "On air" menu. */
  const onAirMenu = async (panel, label = 'Show on stream') => {
    const q = await qa();
    const button = await waitFor(() => { const b = panel.querySelector('[data-qa="onair"]'); return b && !b.disabled ? b : null; }, 15000, 'the On air button');
    q.htmlMenus(true);
    try { click(button); await pick(label); } finally { q.htmlMenus(false); }
  };
`;

export default {
  area: 'live-cards',
  covers: { panels: [], mcp: [] },
  shallow: [],
  flows: [
    {
      name: 'teaching cards on air (S6)',
      platforms: MAC,
      needs: 'live',
      steps: [
        {
          name: 'word cards G26 and H430',
          async run(ctx) {
            const r = await ctx.page(
              `${LC}
              const q = await english();
              q.closeAll();
              // The word study follows its link group's word before its own (an earlier flow may have
              // left one, e.g. ἄγω): no group word, so G26 and H430 come from the panel's parameters.
              for (const g of ['A', 'B', 'C']) q.setWord(g, null);
              const id = q.open('wordstudy', { testament: 'NT', strong: '26' });
              await settle(8000);
              await onAirMenu(q.element(id));
              const g = await onAir('word', null, 60000);
              return { id, g: g.label, gId: g.id };
            `,
              120000,
            );
            const g26 = await snapFormats(ctx, 'word-g26');
            const h = await ctx.page(
              `${LC}
              const q = await qa();
              q.updateParams(${JSON.stringify(r.id)}, { testament: 'OT', strong: '430' });
              await settle(8000);
              await onAirMenu(q.element(${JSON.stringify(r.id)}));
              const h = await onAir('word', ${JSON.stringify(r.gId)});
              return { h: h.label };
            `,
              60000,
            );
            const h430 = await snapFormats(ctx, 'word-h430');
            report('word', { g26, h430 });
            ctx.check('G26 goes on air as a word card from the word study', bare(r.g).includes('αγαπη'), r.g);
            ctx.check('H430 goes on air as a word card', bare(h.h).includes('אלהים'), h.h);
          },
        },
        {
          name: 'compare card John 1:1 in LUT1912, RNT1630 and KJV',
          async run(ctx) {
            const before = await ctx.page(`${LC} return await onAirId();`);
            const r = await ctx.page(
              `${LC}
              const q = await english();
              q.closeAll();
              const id = q.open('compare', { liveEditions: ['LUT1912', 'RNT1630', 'KJV'] });
              q.setPassage('A', { book: 43, chapter: 1, verse: 1 });
              await waitFor(() => q.element(id)?.querySelector('.cmp-head'), 15000, 'the comparison');
              await settle(8000);
              await onAirMenu(q.element(id));
              const e = await onAir('compare', ${JSON.stringify(before)});
              return { label: e.label };
            `,
              90000,
            );
            const shots = await snapFormats(ctx, 'compare-john-1-1');
            report('compare', shots);
            ctx.check('the comparison goes on air', /1/.test(r.label), r);
          },
        },
        {
          name: 'work quote: through the guard once, paged and taken again for free, never in the DOM',
          async run(ctx) {
            const before = await ctx.page(`${LC} return await onAirId();`);
            const r = await ctx.page(
              `${LC}
              const q = await english();
              q.closeAll();
              const works = await invoke('list_works');
              const work = works.find((w) => /socin|sozzini/i.test(w.author || '') && w.lang === 'en') || works[0];
              const id = q.open('work', { workId: work.id, blockId: null, sectionId: null, nav: Date.now() });
              const row = await waitFor(() => [...(q.element(id)?.querySelectorAll('.wb-row') || [])].find((x) => (x.textContent || '').trim().length > 400), 30000, 'a long paragraph');
              const text = (row.textContent || '').replace(/\\s+/g, ' ').trim();
              // A piece from the middle of the paragraph: it must never appear in the Live Studio.
              window.__qaFragment = text.slice(120, 170);
              window.__qaRow = row;
              const units0 = (await invoke('qa_guard_units')).export;
              q.htmlMenus(true);
              try {
                row.firstElementChild.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 200, clientY: 200 }));
                await pick('Show on stream');
              } finally { q.htmlMenus(false); }
              const e = await onAir('quote', ${JSON.stringify(before)});
              await sleep(800);
              const units1 = (await invoke('qa_guard_units')).export;
              return { label: e.label, entry: e.id, units0, units1, work: work.id };
            `,
              120000,
            );
            const quote = await snapFormats(ctx, 'quote');
            const paged = await ctx.page(
              `${LC}
              const q = await qa();
              // Page forward and back, clear, then send the same paragraph again (a new entry, the same reference).
              await invoke('live_send', { message: { type: 'control', action: 'next' }, open: false });
              await sleep(700);
              await invoke('live_send', { message: { type: 'control', action: 'prev' }, open: false });
              await sleep(700);
              await invoke('live_send', { message: { type: 'control', action: 'clear' }, open: false });
              await waitFor(async () => (await liveState())?.onAir == null, 10000, 'the card cleared');
              const row = window.__qaRow;
              q.htmlMenus(true);
              try {
                row.firstElementChild.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 200, clientY: 200 }));
                await pick('Show on stream');
              } finally { q.htmlMenus(false); }
              const again = await onAir('quote', ${JSON.stringify(r.entry)});
              await sleep(800);
              const s = await liveState();
              return { again: again.label, ack: s.ack, units: (await invoke('qa_guard_units')).export, fragment: window.__qaFragment };
            `,
              60000,
            );
            // The DOM scan in the Live Studio.
            const dom = await live(ctx, `return document.documentElement.outerHTML.replace(/\\s+/g, ' ').includes(${JSON.stringify(paged.fragment)}) ? 'found' : 'clean';`);
            await ctx.page(`delete window.__qaFragment; delete window.__qaRow; return true;`);
            report('quote', { ...quote, units: [r.units0, r.units1, paged.units] });
            ctx.check('the quote goes on air from the paragraph menu, labelled author and work', r.label.length > 0 && paged.again === r.label, { label: r.label.length, same: paged.again === r.label });
            ctx.check('its first take charges the guard (export units)', r.units1 > r.units0, { units0: r.units0, units1: r.units1 });
            ctx.check('paging and taking it again raise nothing more', paged.units === r.units1, { units1: r.units1, after: paged.units });
            ctx.check('the quote text is nowhere in the Live Studio DOM', dom === 'clean', dom);
          },
        },
        {
          name: 'On air buttons (light, dark)',
          async run(ctx) {
            const shot = async (theme) => {
              await ctx.page(
                `${LC}
                const q = await english();
                q.run('theme-${theme}');
                q.closeAll();
                q.open('wordstudy', { testament: 'NT', strong: '26' });
                q.open('compare', {}, { position: 'right' });
                const st = document.createElement('style');
                st.id = 'qa-no-motion';
                st.textContent = '*, *::before, *::after { animation: none !important; transition: none !important; }';
                document.head.appendChild(st);
                await settle(8000);
                return true;
              `,
                60000,
              );
              const file = await snap(ctx, `onair-buttons-s6-${theme}`);
              await ctx.page(`document.getElementById('qa-no-motion')?.remove(); return true;`, 60000);
              return file;
            };
            const light = await shot('light');
            const dark = await shot('dark');
            await ctx.page(`(await qa()).run('theme-light'); return true;`);
            report('buttons', { light, dark });
            const buttons = await ctx.page(`return document.querySelectorAll('[data-qa="onair"]').length;`);
            ctx.check('the word study and the comparison show an On air button', buttons >= 2, buttons);
            // The next start of a debug build restores this layout (shared web view storage): leave a reader.
            await ctx.page(`localStorage.removeItem(${JSON.stringify(ANSWER)}); await resetLayout(); return true;`, 30000);
          },
        },
      ],
    },
    {
      name: 'reference cards on air (S7)',
      platforms: MAC,
      needs: 'live',
      steps: [
        {
          name: 'person cards: Sozzini with portrait, Wiszowaty with a monogram',
          async run(ctx) {
            const before = await ctx.page(`${LC} return await onAirId();`);
            const r = await ctx.page(
              `${LC}
              const q = await english();
              q.closeAll();
              const id = q.open('persons', { personId: 'sozzini' });
              await waitFor(() => q.element(id)?.querySelector('.person-page'), 15000, 'the person page');
              await onAirMenu(q.element(id));
              const e = await onAir('person', ${JSON.stringify(before)});
              window.__qaPersons = id;
              return { label: e.label, id: e.id };
            `,
              90000,
            );
            const portrait = await snapFormats(ctx, 'person-sozzini');
            const m = await ctx.page(
              `${LC}
              const q = await qa();
              q.updateParams(window.__qaPersons, { personId: 'wiszowaty', view: 'persons', placeId: null });
              await waitFor(() => q.element(window.__qaPersons)?.querySelector('.person-page[data-person="wiszowaty"]'), 15000, 'Wiszowaty');
              await onAirMenu(q.element(window.__qaPersons));
              const e = await onAir('person', ${JSON.stringify(r.id)});
              return { label: e.label };
            `,
              60000,
            );
            const monogram = await snapFormats(ctx, 'person-wiszowaty');
            report('person', { portrait, monogram });
            const errors = await studioErrors(ctx);
            ctx.check('the person cards are painted without an error', errors.length === 0, errors);
            ctx.check('Sozzini goes on air as a person card', /Socinus|Sozzini/.test(r.label), r.label);
            ctx.check('a person without a portrait goes on air too', /Wiszowat/.test(m.label), m.label);
          },
        },
        {
          name: 'timelines: a life (history panel) and John 1:1 through the centuries',
          async run(ctx) {
            const before = await ctx.page(`${LC} return await onAirId();`);
            const r = await ctx.page(
              `${LC}
              const q = await qa();
              q.updateParams(window.__qaPersons, { personId: 'sozzini', view: 'persons', placeId: null });
              await waitFor(() => q.element(window.__qaPersons)?.querySelector('.person-page[data-person="sozzini"]'), 15000, 'Sozzini');
              await onAirMenu(q.element(window.__qaPersons), 'Life on the stream');
              const e = await onAir('timeline', ${JSON.stringify(before)});
              return { label: e.label, id: e.id };
            `,
              60000,
            );
            const life = await snapFormats(ctx, 'timeline-life');
            const v = await ctx.page(
              `${LC}
              const q = await english();
              q.closeAll();
              const id = q.open('timeline', {});
              q.setPassage('A', { book: 43, chapter: 1, verse: 1 });
              await waitFor(() => q.element(id)?.querySelector('.tl-bands'), 30000, 'the voices of John 1:1');
              await settle(8000);
              await onAirMenu(q.element(id));
              const e = await onAir('timeline', ${JSON.stringify(r.id)});
              return { label: e.label };
            `,
              90000,
            );
            const verse = await snapFormats(ctx, 'timeline-john-1-1');
            report('timeline', { life, verse });
            const errors = await studioErrors(ctx);
            ctx.check('the timelines are painted without an error', errors.length === 0, errors);
            ctx.check("a person's life goes on air as a timeline", /Socinus|Sozzini/.test(r.label), r.label);
            ctx.check('John 1:1 through the centuries goes on air as a timeline', /John 1:1/.test(v.label), v.label);
          },
        },
        {
          name: 'map: the atlas view as a picture, stored once',
          async run(ctx) {
            const before = await ctx.page(`${LC} return await onAirId();`);
            // The media library answers in the Live Studio window only.
            const library = () => live(ctx, `return (await invoke('live_media_list')).items.map((m) => m.id);`);
            const media0 = await library();
            const r = await ctx.page(
              `${LC}
              const q = await english();
              q.closeAll();
              const id = q.open('atlas', {});
              q.setPassage('A', { book: 43, chapter: 2, verse: 1 });
              await waitFor(() => q.element(id)?.querySelector('.atlas-map svg path'), 30000, 'the map');
              await settle(8000);
              await onAirMenu(q.element(id));
              const e = await onAir('picture', ${JSON.stringify(before)}, 90000);
              const n0 = (await liveState()).entries.length;
              await onAirMenu(q.element(id), 'Add to run sheet');
              await waitFor(async () => (await liveState()).entries.length > n0, 90000, 'the queued snapshot');
              return { label: e.label };
            `,
              150000,
            );
            r.added = (await library()).filter((m) => !media0.includes(m));
            const shots = await snapFormats(ctx, 'atlas-picture');
            const mapShot = await snap(ctx, 'atlas-panel');
            report('atlas', { ...shots, panel: mapShot, added: r.added.map((m) => m.slice(0, 12)) });
            const errors = await studioErrors(ctx);
            ctx.check('the map picture is painted without an error', errors.length === 0, errors);
            ctx.check('the atlas view goes on air as a picture', r.label.length > 0, r.label);
            ctx.check('sent and queued, the same view is stored once in the media library', r.added.length === 1, r.added.map((m) => m.slice(0, 12)));
          },
        },
        {
          name: 'dossier John 1:1: queued without touching the dossier counter',
          async run(ctx) {
            const r = await ctx.page(
              `${LC}
              const q = await english();
              q.closeAll();
              const id = q.open('dossier', { id: 'joh-1-1' });
              await settle(8000);
              const units0 = await invoke('qa_guard_units');
              const n0 = (await liveState())?.entries.length ?? 0;
              await onAirMenu(q.element(id), 'Add to run sheet');
              const e = await waitFor(async () => { const s = await liveState(); return s && s.entries.length > n0 ? s.entries.at(-1) : null; }, 20000, 'the queued dossier');
              await sleep(800);
              const units1 = await invoke('qa_guard_units');
              return { kind: e.kind, label: e.label, units0, units1 };
            `,
              60000,
            );
            report('dossier', r);
            ctx.check('the dossier is queued with its index fields', r.kind === 'dossier' && r.label.length > 0, r);
            ctx.check('queueing leaves the dossier counters unchanged', r.units1.dossier === r.units0.dossier && r.units1.dossierExport === r.units0.dossierExport && r.units1.export === r.units0.export, { before: r.units0, after: r.units1 });
          },
        },
        {
          name: "reading plan: today's card, and today's readings queued",
          async run(ctx) {
            const before = await ctx.page(`${LC} return await onAirId();`);
            const r = await ctx.page(
              `${LC}
              const q = await english();
              q.closeAll();
              // A plan started three days ago (as plans.ts dayNumber counts days).
              const d = new Date();
              const today = Math.round(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / 86400000);
              await invoke('user_plan_start', { planId: 'gospels-30', startDay: today - 3 });
              const id = q.open('plans', {});
              await waitFor(() => q.element(id)?.querySelector('.plan-today'), 20000, "today's reading");
              const n0 = (await liveState())?.entries.length ?? 0;
              await onAirMenu(q.element(id));
              const e = await onAir('plan', ${JSON.stringify(before)});
              await onAirMenu(q.element(id), "Add today's readings");
              const s = await waitFor(async () => { const s = await liveState(); return s && s.entries.length > n0 + 2 ? s : null; }, 20000, 'the queued readings');
              // "Show" may place its entry next to the one on air; the queued ones are at the end.
              const added = s.entries.slice(s.entries.map((x) => x.kind).lastIndexOf('plan'));
              await invoke('user_plan_remove', { planId: 'gospels-30' });
              return { label: e.label, kinds: added.map((x) => x.kind) };
            `,
              90000,
            );
            const shots = await snapFormats(ctx, 'plan-today');
            report('plan', { ...shots, kinds: r.kinds });
            const errors = await studioErrors(ctx);
            ctx.check('the plan card is painted without an error', errors.length === 0, errors);
            ctx.check("today's reading goes on air as a plan card", r.label.length > 0, r.label);
            ctx.check("\"Add today's readings\" queues the plan card and its verses", r.kinds[0] === 'plan' && r.kinds.slice(1).length > 0 && r.kinds.slice(1).every((k) => k === 'verse'), r.kinds);
          },
        },
        {
          name: 'On air buttons of the reference panels (light, dark)',
          async run(ctx) {
            const shot = async (theme) => {
              await ctx.page(
                `${LC}
                const q = await english();
                q.run('theme-${theme}');
                q.closeAll();
                q.open('persons', { personId: 'sozzini' });
                q.open('atlas', {}, { position: 'right' });
                q.open('dossier', { id: 'joh-1-1' }, { position: 'below' });
                const st = document.createElement('style');
                st.id = 'qa-no-motion';
                st.textContent = '*, *::before, *::after { animation: none !important; transition: none !important; }';
                document.head.appendChild(st);
                await settle(8000);
                return true;
              `,
                60000,
              );
              const file = await snap(ctx, `onair-buttons-s7-${theme}`);
              await ctx.page(`document.getElementById('qa-no-motion')?.remove(); return true;`, 60000);
              return file;
            };
            const light = await shot('light');
            const dark = await shot('dark');
            await ctx.page(`(await qa()).run('theme-light'); delete window.__qaPersons; localStorage.removeItem(${JSON.stringify(ANSWER)}); return true;`);
            report('buttons', { light, dark });
            const buttons = await ctx.page(`return document.querySelectorAll('[data-qa="onair"]').length;`);
            ctx.check('the history panel, the atlas and the dossier show an On air button', buttons >= 3, buttons);
            // The next start of a debug build restores this layout (shared web view storage): leave a reader.
            await ctx.page(`await resetLayout(); return true;`, 30000);
          },
        },
      ],
    },
  ],
};
