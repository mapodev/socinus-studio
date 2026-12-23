/**
 * "On air" dock and dragging (Live package S9), with the Live Studio open (local preview only, no
 * streaming). English UI; the steps match aria-labels, classes and data attributes, and compare the
 * dock with the Live Studio's state (`live_state`, the S1 bridge).
 *
 *  - dock: opens from the panel action (palette and "All panels" list it like every panel), says the
 *    Live Studio is closed, its button opens the Live Studio; entries queued over the bridge show in
 *    the dock's run list within 200 ms of the Live Studio's state event.
 *  - controls: Take, Next, Back and Clear in the dock move the Live Studio's run sheet; program and
 *    preview in the dock follow.
 *  - drags: a reader selection (John 3:16) dragged onto the dock's "Add to the end" target queues a
 *    verse entry; a saved deck's slide dragged by its handle onto "Play next" queues a slide entry; a
 *    passage typed into the dock's field queues verses. The drags are DOM drag events in the window
 *    (WebKit gives no way to start a native drag from a script); the source side is the app's own
 *    dragstart listener and handle, the drop side the dock's watcher.
 *  - native drops (macOS): a text drag through the web view's real drag path (QA hook `drag.txt`,
 *    an in-app drag as WebKit takes it) onto the dock and onto the Live Studio window queues the
 *    passage; a studio payload dropped onto the Live Studio window (`@live` script) queues its entry.
 */
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { sleep } from './lib.mjs';

const MAC = ['darwin'];
/** Where the Live Studio exists; on Linux its window only says so (src/live/support.ts). */
const LIVE = ['darwin', 'win32'];
const ID = 'qa-s9';

const PRE = `
  const q = await qa();
  const panelEl = (kind) => { const p = q.panels().find((x) => x.kind === kind); return p ? q.element(p.id) : null; };
  const dock = () => panelEl('onair');
  const state = () => invoke('live_state');
  const ours = (s) => (s?.entries ?? []).filter((e) => e.id.startsWith('${ID}'));
  const control = (name) => [...(dock()?.querySelectorAll('.onair-control') ?? [])].find((b) => (b.getAttribute('aria-label') || '').startsWith(name + ':'));
  const programLabel = () => dock()?.querySelector('.onair-monitor.is-program .onair-monitor-label')?.textContent ?? null;
  /** A DOM drag event carrying dt (WebKit has no script-started native drags). */
  const dragEvent = (type, dt, init = {}) => {
    const e = new MouseEvent(type, { bubbles: true, cancelable: true, view: window, ...init });
    Object.defineProperty(e, 'dataTransfer', { value: dt });
    return e;
  };
  /** Drops dt onto the dock target of a verb, as a pointer moving onto it would. */
  const dropOnDock = async (dt, verb) => {
    const body = dock().querySelector('[data-live-drop="dock"]');
    body.dispatchEvent(dragEvent('dragenter', dt));
    const zone = await waitFor(() => body.querySelector('[data-live-verb="' + verb + '"]'), 3000, 'drop targets');
    zone.dispatchEvent(dragEvent('dragenter', dt));
    zone.dispatchEvent(dragEvent('dragover', dt));
    await sleep(60);
    const over = zone.classList.contains('is-over');
    zone.dispatchEvent(dragEvent('drop', dt));
    return over;
  };
`;

export default {
  area: 'onair',
  covers: { panels: ['onair'], mcp: [] },
  shallow: [],
  flows: [
    {
      name: 'dock mirrors and drives the Live Studio',
      platforms: LIVE,
      needs: 'live',
      steps: [
        {
          name: 'the dock opens and says the Live Studio is closed',
          async run(ctx) {
            // An earlier flow (live-cards) may leave the Live Studio open: close it first, as the
            // clean-up below does (live_close answers only the Live Studio window itself).
            if (await ctx.page(`return (await invoke('live_state')) !== null;`).catch(() => false)) {
              writeFileSync(join(ctx.qa, 'eval.js'), "@live\nwindow.__TAURI_INTERNALS__.invoke('live_close');\n");
              await sleep(500);
              await ctx.page(`await waitFor(async () => (await invoke('live_state')) === null, 20000, 'Live Studio closed first'); return true;`, 30000);
            }
            const r = await ctx.page(`
              await resetLayout();
              ${PRE}
              await runAction('panel-onair');
              await waitFor(() => dock(), 10000, 'dock');
              const closed = await waitFor(() => dock().querySelector('.onair-closed'), 8000, 'closed state').then(() => true).catch(() => false);
              return { opened: true, title: dock().querySelector('.panel-title')?.textContent ?? null, closed, button: !!dock().querySelector('button.onair-open') };
            `);
            ctx.check('the "On air" panel action opens the dock', r.opened && r.title === 'On air', r);
            ctx.check('the dock says the Live Studio is closed and offers to open it', r.closed && r.button, r);
          },
        },
        {
          name: 'opening the Live Studio; queued entries show within 200 ms',
          async run(ctx) {
            const r = await ctx.page(`
              ${PRE}
              click(dock().querySelector('button.onair-open'));
              const opened = await waitFor(() => dock().querySelector('.onair-controls'), 60000, 'Live Studio state').then(() => true).catch(() => false);
              if (!opened) return { opened };
              // The show loads before the Live Studio takes messages: wait until a probe lands.
              const I = window.__TAURI_INTERNALS__;
              const seen = (window.__qaS9 = { event: null, dom: null });
              const listenId = await invoke('plugin:event|listen', { event: 'live:state', target: { kind: 'Any' }, handler: I.transformCallback((e) => {
                if (seen.event === null && (e.payload?.entries ?? []).some((x) => x.id === '${ID}-c')) seen.event = performance.now();
              }) });
              const obs = new MutationObserver(() => {
                if (seen.dom === null && [...dock().querySelectorAll('.onair-row-label')].some((l) => l.textContent.includes('QA S9 three'))) seen.dom = performance.now();
              });
              obs.observe(dock(), { subtree: true, childList: true, characterData: true });
              const text = (n, words) => ({ id: '${ID}-' + n, kind: 'text', title: '', text: words, source: '' });
              const t0 = performance.now();
              await invoke('live_send', { message: { type: 'items', verb: 'queue', entries: [text('a', 'QA S9 one'), text('b', 'QA S9 two'), text('c', 'QA S9 three')] }, open: false });
              await waitFor(() => seen.dom !== null && seen.event !== null, 60000, 'mirrored entries').catch(() => null);
              obs.disconnect();
              await invoke('plugin:event|unlisten', { event: 'live:state', eventId: listenId }).catch(() => null);
              const rows = [...dock().querySelectorAll('.onair-row-label')].map((l) => l.textContent);
              const s = await state();
              return { opened, rows: rows.filter((x) => x.includes('QA S9')), entries: ours(s).map((e) => e.id), mirrorMs: seen.dom !== null && seen.event !== null ? Math.round(seen.dom - seen.event) : null, endToEndMs: seen.dom !== null ? Math.round(seen.dom - t0) : null };
            `, 90000);
            ctx.check('the dock’s button opens the Live Studio, and the dock shows its controls', r.opened, r);
            ctx.check('entries queued over the bridge reach the Live Studio', (r.entries ?? []).length === 3, r);
            ctx.check('the dock lists them', (r.rows ?? []).length === 3, r);
            ctx.check('the dock mirrors a state change within 200 ms', r.mirrorMs !== null && r.mirrorMs <= 200, r);
          },
        },
        {
          name: 'Take, Next, Back and Clear move the run sheet',
          async run(ctx) {
            const r = await ctx.page(`
              ${PRE}
              const step = async (name, until) => {
                const before = (await state())?.onAir ?? null;
                const shown = programLabel();
                const t0 = performance.now();
                click(control(name));
                // Round trip: dock → Rust → Live Studio → its state → Rust → dock.
                const seenAt = await waitFor(() => (programLabel() !== shown ? performance.now() : null), 8000, name + ' in the dock').catch(() => null);
                const s = await waitFor(async () => { const s = await state(); return until(s, before) ? s : null; }, 8000, name).catch(() => null);
                await sleep(250);
                const label = s?.entries.find((e) => e.id === s.onAir)?.label ?? null;
                return { onAir: s ? s.onAir : 'timeout', roundTripMs: seenAt === null ? null : Math.round(seenAt - t0), dockShows: programLabel(), matches: label === null ? !dock().querySelector('.onair-monitor.is-program .onair-monitor-label') : programLabel() === label };
              };
              // Start from nothing on air with our first entry up next.
              const take = await step('Take', (s) => s?.onAir != null);
              const next = await step('Next', (s, b) => s?.onAir != null && s.onAir !== b);
              const back = await step('Back', (s, b) => s?.onAir != null && s.onAir !== b);
              const clear = await step('Clear', (s) => s?.onAir == null);
              return { take, next, back, clear };
            `, 60000);
            ctx.check('Take puts an entry on air, and the dock’s program shows it', r.take.onAir !== 'timeout' && r.take.onAir !== null && r.take.matches, r.take);
            ctx.check('Next moves on air to another entry, the dock follows', r.next.onAir !== 'timeout' && r.next.onAir !== r.take.onAir && r.next.matches, r.next);
            ctx.check('Back returns to the entry before', r.back.onAir === r.take.onAir && r.back.matches, r.back);
            ctx.check('Clear takes it off air, the dock’s program is empty', r.clear.onAir === null && r.clear.matches, r.clear);
          },
        },
      ],
    },
    {
      name: 'dragging studio content onto the dock',
      platforms: LIVE,
      needs: 'live',
      steps: [
        {
          name: 'a reader selection becomes a verse entry',
          async run(ctx) {
            const r = await ctx.page(`
              ${PRE}
              q.setPassage('A', { book: 43, chapter: 3 });
              await settle();
              const reader = panelEl('reader');
              const verse = await waitFor(() => reader?.querySelector('.rd-scroll [data-ctx="verse"][data-canon="43003016"]'), 15000, 'John 3:16');
              const edition = reader.querySelector('.rd-scroll')?.getAttribute('data-live-edition');
              const range = document.createRange();
              range.selectNodeContents(verse);
              const sel = document.getSelection();
              sel.removeAllRanges();
              sel.addRange(range);
              const dt = new DataTransfer();
              verse.dispatchEvent(dragEvent('dragstart', dt));
              // WebKit leaves a drag's data empty during dragstart; Studio writes the text with the payload.
              const payload = dt.types.includes('application/x-socinus-live-item');
              const text = dt.getData('text/plain').length > 0;
              const before = (await state())?.entries.length ?? 0;
              const over = await dropOnDock(dt, 'queue');
              verse.dispatchEvent(dragEvent('dragend', dt));
              sel.removeAllRanges();
              const s = await waitFor(async () => { const s = await state(); return s && s.entries.length > before ? s : null; }, 8000, 'verse entry').catch(() => null);
              const added = s?.entries.at(-1) ?? null;
              return { edition, payload, text, over, added: added && { kind: added.kind, label: added.label } };
            `, 60000);
            ctx.check('the reader names its edition for drags', !!r.edition, r);
            ctx.check('a drag of a reader selection carries a studio entry and the selected text', r.payload && r.text, r);
            ctx.check('the dock lights the target under the drag', r.over, r);
            ctx.check('the drop queues John 3:16 as a verse entry', r.added?.kind === 'verse' && /John 3:16/.test(r.added.label), r);
          },
        },
        {
          name: 'a slide dragged by its handle goes up next',
          async run(ctx) {
            const r = await ctx.page(`
              ${PRE}
              q.setPassage('A', { book: 43, chapter: 3, verse: 16, verseTo: 18 });
              q.run('present-passage');
              const slides = await waitFor(() => panelEl('slides'), 10000, 'slides panel');
              await waitFor(() => slides.querySelectorAll('li.slides-item').length >= 3, 15000, 'slides');
              await settle();
              const before = await invoke('slides_list');
              click([...slides.querySelectorAll('button[aria-label]')].find((b) => /^Save/.test(b.getAttribute('aria-label'))));
              const deck = await waitFor(async () => (await invoke('slides_list')).find((d) => !before.some((b) => b.id === d.id && b.updatedAt === d.updatedAt)), 8000, 'saved deck').catch(() => null);
              if (deck) window.__qaS9Deck = deck.id;
              await sleep(300);
              const handle = slides.querySelectorAll('li.slides-item')[1]?.querySelector('.live-drag-handle');
              if (!handle) return { deck: !!deck, handle: false };
              const dt = new DataTransfer();
              handle.dispatchEvent(dragEvent('dragstart', dt));
              const reorder = dt.types.includes('text/plain');
              const prior = await state();
              const over = await dropOnDock(dt, 'next');
              handle.dispatchEvent(dragEvent('dragend', dt));
              const s = await waitFor(async () => { const s = await state(); return s && s.entries.length > prior.entries.length ? s : null; }, 8000, 'slide entry').catch(() => null);
              const added = s?.entries.find((e) => !prior.entries.some((p) => p.id === e.id)) ?? null;
              return { deck: !!deck, handle: true, reorder, over, added: added && { kind: added.kind, label: added.label }, isNext: !!added && s.next === added.id };
            `, 60000);
            ctx.check('the deck is saved and its slides have a live handle', r.deck && r.handle, r);
            ctx.check('the handle’s drag is not the list’s reorder drag', r.reorder === false, r);
            ctx.check('the slide lands as a slide entry, up next', r.added?.kind === 'slide' && r.isNext, r);
          },
        },
        {
          name: 'a passage typed into the dock',
          async run(ctx) {
            const r = await ctx.page(`
              ${PRE}
              const input = dock().querySelector('.onair-add input');
              const before = (await state())?.entries.length ?? 0;
              enter(input);
              setValue(input, 'Rom 8:28; Ps 23:1');
              dock().querySelector('.onair-add').requestSubmit();
              const s = await waitFor(async () => { const s = await state(); return s && s.entries.length >= before + 2 ? s : null; }, 8000, 'typed passages').catch(() => null);
              leave(input);
              return { added: s ? s.entries.slice(before).map((e) => e.kind + ':' + e.label) : null, cleared: input.value === '' };
            `, 30000);
            ctx.check('a typed list of passages queues one verse entry each', (r.added ?? []).length === 2 && r.added.every((x) => x.startsWith('verse:')), r);
            ctx.check('the field is empty again', r.cleared, r);
          },
        },
      ],
    },
    {
      name: 'native drops onto the dock and the Live Studio window',
      platforms: MAC,
      needs: 'live',
      steps: [
        {
          name: 'a text drag through the web view onto the dock',
          async run(ctx) {
            await ctx.page(`
              ${PRE}
              q.closeAll();
              await sleep(200);
              await runAction('panel-onair');
              await waitFor(() => dock()?.querySelector('.onair-controls'), 15000, 'dock');
              window.__qaS9Before = ((await state())?.entries ?? []).map((e) => e.id);
              return true;
            `, 30000);
            // An in-app drag (the web view takes it, src-tauri/src/dragroute.rs) dropped at the window's
            // centre: the dock fills the window.
            writeFileSync(join(ctx.qa, 'drag.txt'), 'in-app\ntext:John 1:1\n');
            const r = await ctx.page(`
              ${PRE}
              const fresh = (s) => (s?.entries ?? []).filter((e) => !window.__qaS9Before.includes(e.id));
              const s = await waitFor(async () => { const s = await state(); return fresh(s).length ? s : null; }, 15000, 'dropped passage').catch(() => null);
              await sleep(300);
              return { added: fresh(await state()).map((e) => e.kind + ':' + e.label) };
            `, 30000);
            ctx.check('a passage dragged as text onto the dock lands as a verse entry', (r.added ?? []).length === 1 && /^verse:John 1:1/.test(r.added[0]), r);
          },
        },
        {
          name: 'drops onto the Live Studio window',
          async run(ctx) {
            await ctx.page(`${PRE} window.__qaS9Before = ((await state())?.entries ?? []).map((e) => e.id); return true;`);
            writeFileSync(join(ctx.qa, 'drag.txt'), '@live\nin-app\ntext:Gen 1:1\n');
            const text = await ctx.page(`
              ${PRE}
              const fresh = (s) => (s?.entries ?? []).filter((e) => !window.__qaS9Before.includes(e.id));
              const s = await waitFor(async () => { const s = await state(); return fresh(s).length ? s : null; }, 15000, 'dropped passage').catch(() => null);
              await sleep(300);
              return { added: fresh(await state()).map((e) => e.kind + ':' + e.label) };
            `, 30000);
            ctx.check('a passage dragged as text onto the Live Studio window lands as a verse entry', (text.added ?? []).length === 1 && /^verse:Gen(esis)? 1:1/.test(text.added[0]), text);
            // A studio payload (what a handle or a reader selection carries) dropped onto the window's
            // "Add to the end" target. The Live Studio cannot answer the hook; the bridge state does.
            const payload = JSON.stringify({ v: 1, entries: [{ id: `${ID}-live`, kind: 'point', number: '', title: 'QA S9 dropped point', sub: '' }] });
            const script = `@live
(async () => {
  const dt = new DataTransfer();
  dt.setData('application/x-socinus-live-item', ${JSON.stringify(payload)});
  dt.setData('application/x-socinus-in-app', '1');
  const fire = (type, el) => { const e = new MouseEvent(type, { bubbles: true, cancelable: true, view: window }); Object.defineProperty(e, 'dataTransfer', { value: dt }); el.dispatchEvent(e); };
  fire('dragenter', document.body);
  await new Promise((r) => setTimeout(r, 120));
  const zone = document.querySelector('.live-drop-veil [data-live-verb="queue"]');
  if (!zone) return;
  fire('dragover', zone);
  fire('drop', zone);
})();
`;
            writeFileSync(join(ctx.qa, 'eval.js'), script);
            await sleep(500);
            const dropped = await ctx.page(`
              ${PRE}
              const s = await waitFor(async () => { const s = await state(); return s && s.entries.some((e) => e.id === '${ID}-live' || e.label.includes('QA S9 dropped point')) ? s : null; }, 15000, 'dropped payload').catch(() => null);
              const e = s?.entries.find((x) => x.id === '${ID}-live' || x.label.includes('QA S9 dropped point'));
              return { added: e ? e.kind : null, last: !!e && s.entries.at(-1) === e };
            `, 30000);
            ctx.check('a studio entry dropped onto the Live Studio window’s "Add to the end" target lands at the end', dropped.added === 'point' && dropped.last, dropped);
          },
        },
      ],
    },
    {
      name: 'clean up',
      steps: [
        {
          name: 'close the Live Studio, delete the deck',
          async run(ctx) {
            // live_close answers only the Live Studio window itself (a script there; no answer back).
            writeFileSync(join(ctx.qa, 'eval.js'), "@live\nwindow.__TAURI_INTERNALS__.invoke('live_close');\n");
            await sleep(500);
            const r = await ctx.page(`
              ${PRE}
              if (window.__qaS9Deck) await invoke('slides_delete', { id: window.__qaS9Deck }).catch(() => null);
              const closed = await waitFor(async () => (await state()) === null, 20000, 'Live Studio closed').then(() => true).catch(() => false);
              await resetLayout();
              return { closed };
            `, 45000);
            ctx.check('the Live Studio closes, and the dock’s state goes with it', r.closed, r);
          },
        },
      ],
    },
  ],
};
