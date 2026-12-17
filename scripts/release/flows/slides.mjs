/**
 * Slides: a deck from a passage, saved, presented and ended.
 *
 *  - deck from a passage: "Present passage" at John 3:16-18 builds a deck in the slides panel with
 *    a slide per verse (at least 3 slides).
 *  - save: the "Save" button stores the deck (slides_list has it with its slide count).
 *  - present and end: "Present" opens the presentation window (it reports `slides:present-ready`)
 *    and the presenter view; "End (Esc)" closes it and the panel returns to editing.
 */
const PANEL = `
  const q = await qa();
  const panel = q.panels().find((p) => p.kind === 'slides');
  if (!panel) throw new Error('no slides panel');
  const el = q.element(panel.id);
`;

export default {
  area: 'slides',
  covers: { panels: ['slides'], mcp: [] },
  shallow: [],
  flows: [
    {
      name: 'deck from a passage, save, present, end',
      steps: [
        {
          name: 'deck from a passage',
          async run(ctx) {
            const r = await ctx.page(`
              const q0 = await qa();
              await resetLayout({ book: 43, chapter: 3, verse: 16, verseTo: 18 });
              q0.run('present-passage');
              await waitFor(() => q0.panels().find((p) => p.kind === 'slides'), 10000, 'slides panel');
              ${PANEL}
              await waitFor(() => el.querySelectorAll('li.slides-item').length >= 3, 15000, 'slides').catch(() => null);
              await settle();
              return { slides: el.querySelectorAll('li.slides-item').length, title: el.querySelector('.slides-title')?.value ?? '' };
            `);
            ctx.check('"Present passage" builds a deck with a slide per verse of John 3:16-18', r.slides >= 3, r);
          },
        },
        {
          name: 'save',
          async run(ctx) {
            const r = await ctx.page(`
              ${PANEL}
              const before = await invoke('slides_list');
              click([...el.querySelectorAll('button[aria-label]')].find((b) => /^Save/.test(b.getAttribute('aria-label'))));
              const deck = await waitFor(async () => (await invoke('slides_list')).find((d) => !before.some((b) => b.id === d.id && b.updatedAt === d.updatedAt)), 8000, 'saved deck').catch(() => null);
              if (deck) window.__qaDeck = deck.id;
              return { deck };
            `);
            ctx.check('"Save" stores the deck with its slides', (r.deck?.slideCount ?? 0) >= 3, r);
          },
        },
        {
          name: 'present and end',
          async run(ctx) {
            const r = await ctx.page(`
              ${PANEL}
              window.__qaReady = false;
              const I = window.__TAURI_INTERNALS__;
              await invoke('plugin:event|listen', { event: 'slides:present-ready', target: { kind: 'Any' }, handler: I.transformCallback(() => { window.__qaReady = true; }) });
              const present = [...el.querySelectorAll('button.primary-btn')].find((b) => /Present/.test(b.textContent));
              if (!present) return { button: false };
              click(present);
              const presenter = await waitFor(() => el.querySelector('.slides-presenter'), 15000, 'presenter view').then(() => true).catch(() => false);
              const ready = await waitFor(() => window.__qaReady, 15000, 'presentation window').then(() => true).catch(() => false);
              const end = [...el.querySelectorAll('button')].find((b) => /^End/.test(b.textContent.trim()));
              click(end);
              const ended = await waitFor(() => !el.querySelector('.slides-presenter'), 10000, 'presenter view closed').then(() => true).catch(() => false);
              if (window.__qaDeck) await invoke('slides_delete', { id: window.__qaDeck });
              await resetLayout();
              return { button: true, presenter, ready, ended };
            `, 60000);
            ctx.check('the "Present" button is there', r.button === true, r);
            ctx.check('presenting shows the presenter view', r.presenter === true, r);
            ctx.check('the presentation window opens and reports ready', r.ready === true, r);
            ctx.check('"End" closes the presentation', r.ended === true, r);
          },
        },
      ],
    },
  ],
};
