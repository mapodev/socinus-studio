/**
 * Find on page and instant details outside the readers (feature 08 gaps): the shared find bar of every
 * text panel and the details cards of references, words and dossiers, driven by the keyboard.
 *
 *  - find in a panel: ⌘F / Ctrl+F in the cross references of John 3:16 opens the shared find bar
 *    (not the search panel), a word of the previews is counted, Enter steps, Escape closes the bar.
 *  - passage card by keyboard: Alt+Enter on a focused cross reference shows its card with verse
 *    text and moves the focus into the card; Escape closes it and gives the focus back.
 *  - find in a dossier: the dispute dossier John 1:1 is searchable; its first key term typed
 *    without accents and breathings (λογος for λόγος) is found.
 *  - word and dossier cards: Alt+Enter on a key term shows a word card (lemma, Strong number);
 *    a related dossier shows its title and question.
 */
const OPEN_FIND = `
  const openFind = async (el, focus) => {
    (focus || el).focus();
    key(focus || el, 'f', { mod: true });
    return waitFor(() => el.querySelector('.find-bar .find-input'), 5000, 'find bar');
  };
  const count = (el) => el.querySelector('.find-bar .find-count')?.textContent || '';
  // Focusing an element further down scrolls its panel, and a scroll closes the card (RefHoverCard):
  // the key comes once that scroll is over, as it would after Tab.
  const altEnter = async (target) => { target.focus(); await sleep(300); return key(target, 'Enter', { code: 'Enter', alt: true }); };
  const card = () => document.querySelector('.rh-card');
`;

const CROSSREFS = `
  const q = await qa();
  const id = q.panels().find((p) => p.kind === 'crossrefs')?.id;
  const el = q.element(id);
  ${OPEN_FIND}
`;

const DOSSIER = `
  const q = await qa();
  const id = q.panels().find((p) => p.kind === 'dossier')?.id;
  const el = q.element(id);
  ${OPEN_FIND}
`;

export default {
  area: 'findinstant',
  covers: { panels: ['crossrefs', 'dossier'], mcp: [] },
  shallow: [],
  flows: [
    {
      name: 'find in a panel and the passage card',
      steps: [
        {
          name: 'find in a panel',
          async run(ctx) {
            const r = await ctx.page(`
              const q0 = await qa();
              await resetLayout({ book: 43, chapter: 3, verse: 16 });
              const pid = q0.open('crossrefs', { group: 'A' }, { reuse: true });
              q0.activate(pid);
              await waitFor(() => q0.element(pid)?.querySelector('.xr-item'), 15000, 'cross references');
              await settle();
              ${CROSSREFS}
              const searchPanels = () => q.panels().filter((p) => p.kind === 'search').length;
              const before = searchPanels();
              const input = await openFind(el, el.querySelector('.xr-body') || el);
              const word = (el.querySelector('.xr-preview')?.textContent || '').match(/\\p{L}{4,}/u)?.[0] || 'God';
              setValue(input, word);
              const first = await waitFor(() => /\\d/.test(count(el)) && count(el), 5000, 'match count').catch(() => '');
              key(input, 'Enter', { code: 'Enter' });
              await sleep(400);
              const second = count(el);
              key(input, 'Escape', { code: 'Escape' });
              await sleep(300);
              return { word, first, second, closed: !el.querySelector('.find-bar'), searchOpened: searchPanels() > before };
            `);
            ctx.check('⌘F opens the find bar in the cross references, not the search panel', r.first !== '' && r.searchOpened === false, r);
            ctx.check('Enter moves to the next match (or stays on the only one)', r.second !== '' && (r.second !== r.first || /^1\D+1$/.test(r.first.trim())), r);
            ctx.check('Escape closes the find bar', r.closed === true, r);
          },
        },
        {
          name: 'passage card by keyboard',
          async run(ctx) {
            const r = await ctx.page(`
              ${CROSSREFS}
              const item = el.querySelector('.xr-item[data-passage-from]');
              if (!item) return { item: false };
              await altEnter(item);
              const shown = await waitFor(() => card()?.querySelector('.rh-text p'), 8000, 'card text').then(() => true).catch(() => false);
              const focusIn = await waitFor(() => card()?.contains(document.activeElement), 2000, 'focus in card').then(() => true).catch(() => false);
              key(document.activeElement, 'Escape', { code: 'Escape' });
              await sleep(300);
              return { item: true, shown, focusIn, closed: !card(), back: document.activeElement === item };
            `);
            ctx.check('a cross reference carries a details card', r.item === true, r);
            ctx.check('Alt+Enter shows the card with the verse text', r.shown === true, r);
            ctx.check('the focus moves into the card', r.focusIn === true, r);
            ctx.check('Escape closes the card and gives the focus back', r.closed === true && r.back === true, r);
          },
        },
      ],
    },
    {
      name: 'dossier: find and word card',
      steps: [
        {
          name: 'find in a dossier',
          async run(ctx) {
            const r = await ctx.page(`
              const q0 = await qa();
              await resetLayout({ book: 43, chapter: 1, verse: 1 });
              const pid = q0.open('dossier', { id: 'joh-1-1' }, { reuse: true });
              q0.activate(pid);
              await waitFor(() => q0.element(pid)?.querySelector('.ds-term-head'), 15000, 'dossier key terms');
              await settle();
              ${DOSSIER}
              // The first key term's lemma without accents and breathings (λόγος → λογος).
              const lemma = el.querySelector('.ds-term-head .ds-lemma')?.textContent?.trim() || 'λόγος';
              const bare = lemma.normalize('NFD').replace(/\\p{M}/gu, '');
              const input = await openFind(el, el.querySelector('.ds-scroll') || el);
              setValue(input, bare);
              const found = await waitFor(() => /\\d/.test(count(el)) && count(el), 5000, 'match count').catch(() => count(el));
              key(input, 'Escape', { code: 'Escape' });
              await sleep(300);
              return { lemma, bare, found, closed: !el.querySelector('.find-bar') };
            `);
            ctx.check('a key term typed without accents is found in the dossier', /\d/.test(r.found), r);
            ctx.check('Escape closes the find bar', r.closed === true, r);
          },
        },
        {
          name: 'word and dossier cards',
          async run(ctx) {
            const r = await ctx.page(`
              ${DOSSIER}
              const term = el.querySelector('.ds-term-head[data-instant^="word:"]');
              if (!term) return { term: false };
              await altEnter(term);
              const lemma = await waitFor(() => card()?.classList.contains('rh-word') && !card().querySelector('.rh-loading') && card().querySelector('.rh-ref')?.textContent, 8000, 'word card').catch(() => '');
              const strong = card()?.querySelector('.rh-sub')?.textContent || '';
              key(document.activeElement, 'Escape', { code: 'Escape' });
              await sleep(300);
              const related = el.querySelector('[data-instant^="dossier:"]');
              let dossier = null;
              if (related) {
                await altEnter(related);
                dossier = await waitFor(() => card()?.classList.contains('rh-dossier') && card().querySelector('.rh-text p')?.textContent, 5000, 'dossier card').catch(() => '');
                key(document.activeElement, 'Escape', { code: 'Escape' });
                await sleep(300);
              }
              await resetLayout();
              return { term: true, lemma, strong, related: !!related, dossier };
            `);
            ctx.check('a key term carries a word card', r.term === true, r);
            ctx.check('the word card shows the lemma and its Strong number', r.lemma !== '' && /[GH]\s?\d+/.test(r.strong), r);
            ctx.check('a related dossier shows its question', !r.related || (typeof r.dossier === 'string' && r.dossier.length > 0), r);
          },
        },
      ],
    },
  ],
};
