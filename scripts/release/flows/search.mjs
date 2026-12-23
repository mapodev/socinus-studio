/**
 * Search: a word in the Bible, its results, the jump to a hit; a word in the works.
 *
 *  - word search: "begotten" in the KJV shows hits, the count matches the search command
 *    (search_bible), every row has a reference and its text.
 *  - jump to a hit: clicking the first hit sets link group A to its verse and the reader shows it.
 *  - search in the works: "Rechtfertigung" finds hits in the works tab.
 *  - one box: a row picked with the arrow keys stays picked while slower sources publish their
 *    results; a new query selects the first row again.
 */
const COUNT = `
  const count = () => { const s = el.querySelector('.search-status strong')?.textContent || ''; const m = s.replace(/[\\s.,\\u00a0\\u202f]/g, '').match(/\\d+/); return m ? Number(m[0]) : null; };
`;

export default {
  area: 'search',
  covers: { panels: ['search'], mcp: [] },
  shallow: [],
  flows: [
    {
      name: 'word search and jump',
      steps: [
        {
          name: 'word search',
          async run(ctx) {
            const r = await ctx.page(`
              const q = await qa();
              await resetLayout();
              const id = q.open('search', { tab: 'bible', version: 'KJV', query: '' }, { reuse: true });
              const el = await waitFor(() => q.element(id)?.querySelector('.search-input input') && q.element(id), 15000, 'search box');
              const input = el.querySelector('.search-input input');
              input.focus();
              setValue(input, 'begotten');
              ${COUNT}
              await waitFor(() => count() > 0 && el.querySelector('button.search-hit'), 15000, 'hits');
              await settle();
              const ipc = await invoke('search_bible', { version: 'KJV', query: { all: [[{ kind: 'term', text: 'begotten' }]], not: [], near: [] }, scope: {}, offset: 0, limit: 5, withStats: true });
              const rows = [...el.querySelectorAll('button.search-hit')].slice(0, 5).map((b) => ({ ref: b.querySelector('.ref')?.textContent?.trim() ?? '', txt: (b.querySelector('.txt')?.textContent ?? '').length }));
              return { count: count(), total: ipc.total, first: ipc.hits[0], rows };
            `);
            ctx.check('"begotten" in the KJV has hits', r.count > 10, r);
            ctx.check('the hit count is the count of the search command', r.count === r.total, { shown: r.count, ipc: r.total });
            ctx.check('every hit row shows a reference and its text', r.rows.length > 0 && r.rows.every((x) => /\d:\d/.test(x.ref) && x.txt > 0), r.rows);
            ctx.shared.firstHit = r.first;
          },
        },
        {
          name: 'jump to a hit',
          async run(ctx) {
            const r = await ctx.page(`
              const q = await qa();
              const s = q.panels().find((p) => p.kind === 'search');
              const el = q.element(s.id);
              const hit = el.querySelector('button.search-hit');
              const ref = hit.querySelector('.ref')?.textContent?.trim();
              click(hit);
              await sleep(300);
              const p = await waitFor(() => { const p = q.passage('A'); return p.verse ? p : null; }, 10000, 'passage of the hit');
              const canon = p.book * 1000000 + p.chapter * 1000 + p.verse;
              const reader = q.panels().find((x) => x.kind === 'reader');
              const shown = await waitFor(() => q.element(reader.id)?.querySelector('[data-canon="' + canon + '"]'), 10000, 'the verse in the reader').then(() => true).catch(() => false);
              return { ref, p, shown };
            `);
            const want = ctx.shared.firstHit ?? {};
            ctx.check('clicking the first hit sets link group A to its verse', r.p.book === want.book && r.p.chapter === want.chapter && r.p.verse === want.verse, { got: r.p, want });
            ctx.check('the reader shows the verse of the hit', r.shown === true, r);
          },
        },
      ],
    },
    {
      name: 'search in the works',
      steps: [
        {
          name: 'search in the works',
          async run(ctx) {
            const r = await ctx.page(`
              const q = await qa();
              await resetLayout();
              const id = q.open('search', { tab: 'works', query: '' }, { reuse: true });
              const el = await waitFor(() => q.element(id)?.querySelector('.search-input input') && q.element(id), 15000, 'search box');
              setValue(el.querySelector('.search-input input'), 'Rechtfertigung');
              ${COUNT}
              const n = await waitFor(() => count(), 20000, 'works hits').catch(() => null);
              await settle();
              const out = { n, tab: q.panels().find((p) => p.id === id)?.params?.tab, rows: el.querySelectorAll('button').length };
              await resetLayout();
              return out;
            `);
            ctx.check('"Rechtfertigung" has hits in the works', (r.n ?? 0) > 0, r);
          },
        },
      ],
    },
    {
      name: 'one box: a picked row stays picked while results arrive',
      steps: [
        {
          name: 'arrow down, then the slower sources publish; a new query starts at the top',
          async run(ctx) {
            const r = await ctx.page(`
              const q = await qa();
              q.run('palette');
              const input = await waitFor(() => document.querySelector('.palette-backdrop input'), 5000, 'palette');
              const active = () => document.querySelector('.palette-backdrop .palette-row.active .palette-label')?.textContent ?? null;
              const count = () => document.querySelectorAll('.palette-backdrop .palette-row').length;
              setValue(input, 'grace');
              await waitFor(() => count() >= 3, 8000, 'first results');
              key(input, 'ArrowDown');
              key(input, 'ArrowDown');
              await sleep(50);
              const picked = active();
              const before = count();
              // Search hits and other sources answer later and are merged into the list.
              await sleep(2500);
              const after = { active: active(), rows: count() };
              setValue(input, 'grace of');
              await sleep(400);
              const firstRow = document.querySelector('.palette-backdrop .palette-row')?.classList.contains('active') ?? false;
              q.run('palette');
              await waitFor(() => !document.querySelector('.palette-backdrop'), 5000, 'palette closed').catch(() => null);
              return { picked, before, after, firstRow };
            `);
            ctx.check('the picked row is still the picked one after the other sources published', r.picked != null && r.after.active === r.picked, r);
            ctx.check('a new query selects the first row again', r.firstRow === true, r);
          },
        },
      ],
    },
  ],
};
