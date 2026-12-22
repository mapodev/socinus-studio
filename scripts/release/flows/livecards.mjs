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
 *
 * The Live Studio cannot emit events, so its scripts report through `live_publish` (an entry
 * labelled with the result) and the main window reads that back with `live_state`.
 *
 * Snapshots of the Live Studio in 16:9 and 9:16 and of the panels' "On air" buttons (light and
 * dark) go into SOZZINI_LIVECARDS_SHOTS when it is set.
 */
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { sleep } from './lib.mjs';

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
  for (let i = 0; i < 60 && !existsSync(file); i++) await sleep(250);
  return existsSync(file) ? file : null;
}

/** Evaluates a script in the Live Studio (no answer: it reports through `live_publish`). */
async function inLive(ctx, body) {
  writeFileSync(
    join(ctx.qa, 'eval.js'),
    `@live\n(async () => { const invoke = (cmd, args) => window.__TAURI_INTERNALS__.invoke(cmd, args ?? {}); const sleep = (ms) => new Promise((r) => setTimeout(r, ms)); try { ${body} } catch (e) { console.error('qa', e); } })();`,
  );
  await sleep(900);
}

/** Shows `format` ('16:9' → the first, '9:16' → the portrait format) in the Live Studio's editor. */
const showFormat = (ctx, portrait) =>
  inLive(
    ctx,
    `const b = [...document.querySelectorAll('.live-editor-formats button')];
     const want = b.find((x) => /9\\s*[:×x]\\s*16|1080×1920|720×1280/.test(x.title + x.textContent)) ;
     (${portrait} ? want : b.find((x) => x !== want))?.click();
     // Screenshots only: a hidden window keeps animations at their first frame.
     if (!document.getElementById('qa-no-motion')) { const st = document.createElement('style'); st.id = 'qa-no-motion'; st.textContent = '*, *::before, *::after { animation: none !important; transition: none !important; }'; document.head.appendChild(st); }
     await sleep(1200);`,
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
  const onAir = (kind, before = null, timeout = 30000) =>
    waitFor(async () => {
      const s = await liveState();
      const e = s && s.entries.find((x) => x.id === s.onAir);
      return e && e.kind === kind && e.id !== before ? e : null;
    }, timeout, 'a ' + kind + ' card on air');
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
      steps: [
        {
          name: 'word cards G26 and H430',
          async run(ctx) {
            const r = await ctx.page(
              `${LC}
              const q = await english();
              q.closeAll();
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
            // The DOM scan in the Live Studio reports through its published state.
            await inLive(
              ctx,
              `const found = document.documentElement.outerHTML.replace(/\\s+/g, ' ').includes(${JSON.stringify(paged.fragment)});
               await invoke('live_publish', { state: { phase: 'idle', ack: ${Number(paged.ack) || 0}, onAir: null, next: null, entries: [{ id: 'qa-dom', kind: 'qa', label: found ? 'found' : 'clean', group: null }] } });`,
            );
            const dom = await ctx.page(
              `${LC}
              const e = await waitFor(async () => (await liveState())?.entries.find((x) => x.id === 'qa-dom'), 10000, 'the DOM scan');
              delete window.__qaFragment;
              delete window.__qaRow;
              // Back to the Live Studio's own state.
              await invoke('live_send', { message: { type: 'control', action: 'clear' }, open: false });
              return e.label;
            `,
              30000,
            );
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
              await ctx.page(`document.getElementById('qa-no-motion')?.remove(); return true;`);
              return file;
            };
            const light = await shot('light');
            const dark = await shot('dark');
            await ctx.page(`(await qa()).run('theme-light'); return true;`);
            report('buttons', { light, dark });
            const buttons = await ctx.page(`return document.querySelectorAll('[data-qa="onair"]').length;`);
            ctx.check('the word study and the comparison show an On air button', buttons >= 2, buttons);
          },
        },
      ],
    },
  ],
};
