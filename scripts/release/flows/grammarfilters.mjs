/**
 * Grammar filters of the reader (FEATURES B10 "grammar search hits as a visual filter").
 *
 *  - preset and counts: in John 1 (KJV) the header dialog "Grammar filters" adds the preset
 *    "Aorist participles"; the legend counts the matches the backend reports for the chapter
 *    (IPC grammar_chapter_hits), and words of the KJV text carry the filter's slot (`data-gf`).
 *  - own query and two colours: the text form `[G2316]` (θεός) becomes a second filter with its own
 *    slot; the panel parameter `grammarFilters` holds both (saved with the layout).
 *  - hit navigation: "Next hit" moves link group A to the first hit verse, again to the next one;
 *    "Previous hit" goes back.
 *  - toggle and interlinear: a legend button hides a filter (its words lose the mark) and shows it
 *    again; in interlinear mode the matched original-language words are marked.
 *  - bounds: the command refuses a query of the other testament, a chapter beyond 150 and an
 *    empty query.
 */

/** Page snippet: a reader at John 1 in KJV (`el`, `id`) with the grammar filter helpers. */
const READER = `
  const q = await qa();
  const id = await resetLayout({ book: 43, chapter: 1 });
  const el = await waitFor(() => q.element(id)?.querySelector('[data-ctx="verse"]') && q.element(id), 20000, 'reader verses');
  q.updateParams(id, { version: 'KJV', mode: 'read', grammarFilters: [] });
  await waitFor(() => el.querySelector('[data-canon="43001001"]'), 15000, 'John 1 in KJV');
  await settle(5000);
  const button = (name) => [...el.querySelectorAll('button[aria-label]')].find((b) => b.getAttribute('aria-label') === name);
  const dialog = () => document.querySelector('.gf-dialog');
  const openDialog = async () => { if (!dialog()) click(button('Grammar filters')); return waitFor(dialog, 5000, 'grammar filter dialog'); };
  const legendItems = () => [...el.querySelectorAll('.gf-legend .gf-item')];
  const marked = (slot) => el.querySelectorAll('.rd-page [data-gf' + (slot ? '^="' + slot + '"' : '') + ']').length;
  const params = () => q.panels().find((p) => p.id === id)?.params ?? {};
  const AORIST = { testament: 'NT', basis: 'all', slots: [{ strongs: [], morph: { tense: ['aorist'], mood: ['participle'] } }], links: [], ranges: [] };
  const addPreset = async (name) => {
    const d = await openDialog();
    click(byText('.gf-presets button', name, d));
    await waitFor(() => legendItems().some((b) => b.textContent.includes(name)), 5000, 'legend entry ' + name);
  };
  const ready = (i) => waitFor(() => { const b = legendItems()[i]; return b && b.dataset.status === 'ready' && b; }, 15000, 'hits of filter ' + (i + 1));
`;

export default {
  area: 'grammar-filters',
  covers: { panels: ['reader'], mcp: [] },
  shallow: [],
  flows: [
    {
      name: 'preset and counts',
      steps: [
        {
          // The flows compare the reader's marks with the backend's matches over the source words:
          // both read the open data package, which a first start checks in the background.
          name: 'the open data package is checked',
          async run(ctx) {
            const r = await ctx.page(`await openDataReady(150000); return (await invoke('content_status')).openData;`, 160000);
            ctx.check('the open data package is available', r === 'available', r);
          },
        },
        {
          name: 'preset and counts',
          async run(ctx) {
            const r = await ctx.page(`
              ${READER}
              await addPreset('Aorist participles');
              const item = await ready(0);
              const want = await invoke('grammar_chapter_hits', { query: AORIST, book: 43, chapter: 1 });
              const count = Number(item.querySelector('.gf-count')?.textContent ?? 'NaN');
              await waitFor(() => marked(1) > 0, 5000, 'marked words').catch(() => null);
              return { count, want: want.matches, verses: want.verses.length, marked: marked(1), saved: (params().grammarFilters ?? []).map((f) => f.preset) };
            `);
            ctx.check('the legend counts the backend matches of John 1', r.count === r.want && r.want > 0, r);
            ctx.check('the matched words of the KJV text carry the filter slot', r.marked > 0, r);
            ctx.check('the filter is saved in the panel parameters', JSON.stringify(r.saved) === '["aoristParticiple"]', r.saved);
          },
        },
      ],
    },
    {
      name: 'own query and two colours',
      steps: [
        {
          name: 'own query and two colours',
          async run(ctx) {
            const r = await ctx.page(`
              ${READER}
              await addPreset('Aorist participles');
              const d = await openDialog();
              const input = d.querySelector('.gf-own input');
              // The vocabulary of the text form loads with the dialog.
              await sleep(500);
              setValue(input, '[G2316]');
              click(d.querySelector('.gf-own button[type="submit"]'));
              await waitFor(() => legendItems().length === 2, 5000, 'second filter');
              await ready(1);
              await waitFor(() => marked(2) > 0, 5000, 'θεός marked').catch(() => null);
              const p = params().grammarFilters ?? [];
              return { items: legendItems().map((b) => b.textContent), slot2: marked(2), slot1: marked(1), saved: p.map((f) => f.name || f.preset), status: dialog()?.querySelector('[role="status"]')?.textContent };
            `);
            ctx.check('the text form adds a second filter', r.items.length === 2 && /\[G2316\]/.test(r.items[1]), r);
            ctx.check('θεός in John 1 is marked in the second slot', r.slot2 > 0, r);
            ctx.check('both filters are in the panel parameters', r.saved.length === 2 && r.saved[1] === '[G2316]', r.saved);
          },
        },
      ],
    },
    {
      name: 'hit navigation',
      steps: [
        {
          name: 'hit navigation',
          async run(ctx) {
            const r = await ctx.page(`
              ${READER}
              await addPreset('Aorist participles');
              await ready(0);
              const want = await invoke('grammar_chapter_hits', { query: AORIST, book: 43, chapter: 1 });
              const verses = want.verses.map((v) => v.canonId % 1000);
              q.setPassage('A', { book: 43, chapter: 1 });
              await sleep(300);
              click(button('Next hit'));
              await waitFor(() => q.passage('A').verse === verses[0], 5000, 'first hit').catch(() => null);
              const first = q.passage('A').verse;
              click(button('Next hit'));
              await waitFor(() => q.passage('A').verse === verses[1], 5000, 'second hit').catch(() => null);
              const second = q.passage('A').verse;
              click(button('Previous hit'));
              await waitFor(() => q.passage('A').verse === verses[0], 5000, 'back').catch(() => null);
              return { verses, first, second, back: q.passage('A').verse, pos: el.querySelector('.gf-pos')?.textContent };
            `);
            ctx.check('"Next hit" goes to the first verse with a hit', r.verses.length > 1 && r.first === r.verses[0], r);
            ctx.check('"Next hit" again goes to the second one', r.second === r.verses[1], r);
            ctx.check('"Previous hit" goes back', r.back === r.verses[0] && /^Hit 1 of/.test(r.pos ?? ''), r);
          },
        },
      ],
    },
    {
      name: 'toggle and interlinear',
      steps: [
        {
          name: 'toggle and interlinear',
          async run(ctx) {
            const r = await ctx.page(`
              ${READER}
              await addPreset('Aorist participles');
              await ready(0);
              await waitFor(() => marked(1) > 0, 5000, 'marked words').catch(() => null);
              const before = marked(1);
              click(legendItems()[0]);
              await waitFor(() => marked() === 0, 5000, 'hidden').catch(() => null);
              const hidden = { marked: marked(), pressed: legendItems()[0].getAttribute('aria-pressed'), on: params().grammarFilters?.[0]?.on };
              click(legendItems()[0]);
              await ready(0);
              await waitFor(() => marked(1) > 0, 5000, 'shown again').catch(() => null);
              const again = marked(1);
              q.updateParams(id, { mode: 'interlinear' });
              const orig = await waitFor(() => el.querySelectorAll('.rd-il-orig[data-gf]').length, 15000, 'interlinear marks').catch(() => 0);
              q.updateParams(id, { mode: 'read' });
              return { before, hidden, again, orig };
            `);
            ctx.check('hiding a filter removes its marks and keeps it in the list switched off', r.hidden.marked === 0 && r.hidden.pressed === 'false' && r.hidden.on === false, r);
            ctx.check('showing it again brings the marks back', r.again > 0 && r.again === r.before, r);
            ctx.check('the interlinear marks the matched original-language words', r.orig > 0, r);
          },
        },
      ],
    },
    {
      name: 'bounds',
      steps: [
        {
          name: 'bounds',
          async run(ctx) {
            const r = await ctx.page(`
              const err = async (args) => { try { await invoke('grammar_chapter_hits', args); return 'accepted'; } catch (e) { return String(e); } };
              const AORIST = { testament: 'NT', basis: 'all', slots: [{ strongs: [], morph: { tense: ['aorist'], mood: ['participle'] } }], links: [], ranges: [] };
              return {
                testament: await err({ query: AORIST, book: 1, chapter: 1 }),
                chapter: await err({ query: AORIST, book: 43, chapter: 151 }),
                empty: await err({ query: { ...AORIST, slots: [] }, book: 43, chapter: 1 }),
              };
            `);
            ctx.check('a query of the other testament is refused', /grammar:wrongTestament/.test(r.testament), r.testament);
            ctx.check('a chapter beyond 150 is refused', /grammar:badChapter/.test(r.chapter), r.chapter);
            ctx.check('an empty query is refused', /grammar:noSlots/.test(r.empty), r.empty);
          },
        },
      ],
    },
  ],
};
