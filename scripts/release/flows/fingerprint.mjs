/**
 * Author citation fingerprint (FEATURES B11): on the author page (entity panel) the Old/New
 * Testament split, most-cited chapters and passages with counts, references per decade, and
 * "Compare with…" a second author.
 *
 *  - fingerprint: `author_fingerprint` for Fausto Sozzini is bounded (≤ 66 books, ≤ 20 chapters,
 *    ≤ 50 passages) and carries no text field; the author page shows the split, the first 15
 *    passages with their counts and the decades.
 *  - passage → reader: clicking a passage moves the panel's link group there, a reader shows it.
 *  - count → works: clicking a count lists the citing works (titles only), as many as
 *    `author_passage_works` reports.
 *  - compare: choosing a second author shows the passages both cite and those only one cites;
 *    the numbers equal `author_compare`; ending the comparison removes it.
 *  - refused: unknown authors, the same author twice and passages outside the canon.
 *
 * Only counts, references and titles reach the runner — never work text.
 */
const AUTHOR = 'Fausto Sozzini';

/** Page snippet: the entity panel `el` showing the fingerprint of AUTHOR. */
const PAGE = `
  const q = await qa();
  const entityPanel = () => q.panels().find((p) => p.kind === 'entity');
  const panel = await waitFor(entityPanel, 15000, 'entity panel');
  const el = await waitFor(() => { const e = q.element(panel.id); return e && e.querySelector('.fp-passages') && e; }, 30000, 'fingerprint on the author page');
`;

/** Keys holding strings anywhere in a JSON value. */
const STRING_KEYS = `
  const stringKeys = (v, out = new Set()) => {
    if (Array.isArray(v)) v.forEach((x) => stringKeys(x, out));
    else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) { if (typeof x === 'string') out.add(k); stringKeys(x, out); }
    return out;
  };
`;

export default {
  area: 'fingerprint',
  covers: { panels: ['entity'], mcp: [] },
  shallow: [],
  flows: [
    {
      name: 'author citation fingerprint and compare two authors',
      steps: [
        {
          name: 'fingerprint on the author page',
          async run(ctx) {
            const r = await ctx.page(`
              ${STRING_KEYS}
              const q0 = await qa();
              await resetLayout();
              window.__qaFpSeq = await logSeq();
              const fp = await invoke('author_fingerprint', { name: ${JSON.stringify(AUTHOR)} });
              window.__qaFp = { first: fp.passages[0] };
              q0.open('entity', { kind: 'author', id: ${JSON.stringify(AUTHOR)}, nav: Date.now() }, { reuse: true });
              ${PAGE}
              await settle();
              return {
                works: fp.works, total: fp.totalRefs, split: fp.otRefs + fp.ntRefs,
                books: fp.books.length, chapters: fp.chapters.length, passages: fp.passages.length,
                keys: [...stringKeys(fp)].sort(),
                rows: el.querySelectorAll('.fp-passages > li').length,
                bar: el.querySelector('.fp-testaments')?.getAttribute('aria-label') ?? null,
                decades: el.querySelectorAll('.fp-decade').length, ipcDecades: fp.decades.length,
                firstCount: el.querySelector('.fp-count')?.textContent ?? null,
                firstExpected: fp.passages[0] ? fp.passages[0].refs + '× in ' + fp.passages[0].works + ' works' : null,
              };
            `);
            ctx.check('the author has a fingerprint', r.works > 0 && r.total > 0 && r.passages > 0, r);
            ctx.check('Old and New Testament add up to all references', r.split === r.total, r);
            ctx.check('the lists are bounded (66 books, 20 chapters, 50 passages)', r.books <= 66 && r.chapters <= 20 && r.passages <= 50, r);
            ctx.check('only names, titles and language codes are strings (no text)', r.keys.every((k) => k === 'name'), r.keys);
            ctx.check('the page shows the testament split', /^Old Testament \d+ %, New Testament \d+ %$/.test(r.bar ?? ''), r);
            ctx.check('the page lists the first 15 passages', r.rows === Math.min(15, r.passages), r);
            ctx.check('the first count is the one of author_fingerprint', r.firstCount === r.firstExpected, r);
            ctx.check('one column per decade', r.decades === r.ipcDecades, r);
          },
        },
        {
          name: 'a passage opens in the reader',
          async run(ctx) {
            const r = await ctx.page(`
              ${PAGE}
              const group = entityPanel().params.group ?? 'A';
              const first = window.__qaFp.first;
              click(el.querySelector('.fp-ref'));
              await sleep(300);
              const p = q.passage(group);
              const book = Math.floor(first.canonFrom / 1000000), chapter = Math.floor(first.canonFrom / 1000) % 1000;
              const reader = q.panels().find((x) => x.kind === 'reader');
              return { p, book, chapter, reader: !!reader };
            `);
            ctx.check('the link group moved to the passage', r.p.book === r.book && r.p.chapter === Math.max(1, r.chapter), r);
            ctx.check('a reader is open', r.reader, r);
          },
        },
        {
          name: 'a count lists the citing works',
          async run(ctx) {
            const r = await ctx.page(`
              ${STRING_KEYS}
              ${PAGE}
              const first = window.__qaFp.first;
              const pw = await invoke('author_passage_works', { name: ${JSON.stringify(AUTHOR)}, canonFrom: first.canonFrom, canonTo: first.canonTo, lang: 'en' });
              click(el.querySelector('.fp-count'));
              const list = await waitFor(() => el.querySelector('.fp-passages > li .fp-works li'), 15000, 'citing works');
              await settle();
              const items = [...el.querySelectorAll('.fp-passages > li:first-child .fp-works li button')].map((b) => (b.textContent || '').trim());
              return { total: pw.total, works: pw.works.length, expected: first.works, items, titles: pw.works.map((w) => w.title), keys: [...stringKeys(pw)].sort(), list: !!list };
            `);
            ctx.check('author_passage_works counts the works of the fingerprint', r.total === r.expected && r.works <= 50, r);
            ctx.check('the list shows the work titles', r.items.length === r.works && r.items.every((t, i) => t === r.titles[i]), r);
            ctx.check('only titles and language codes are strings', r.keys.every((k) => k === 'title' || k === 'lang'), r.keys);
          },
        },
        {
          name: 'compare with a second author',
          async run(ctx) {
            const r = await ctx.page(`
              ${PAGE}
              const select = el.querySelector('.fp-pick select');
              await waitFor(() => select.options.length > 1, 10000, 'authors to compare with');
              const other = [...select.options].map((o) => o.value).find((v) => v && v !== ${JSON.stringify(AUTHOR)});
              const cmp = await invoke('author_compare', { a: ${JSON.stringify(AUTHOR)}, b: other });
              setValue(select, other);
              await waitFor(() => el.querySelector('.fp-cmp'), 30000, 'comparison');
              await settle();
              const summary = (el.querySelector('.fp-cmp-summary')?.textContent ?? '').trim();
              const sharedRows = el.querySelectorAll('.fp-table tbody tr').length;
              const result = {
                other, summary, sharedRows,
                shared: cmp.sharedCount, onlyA: cmp.onlyACount, onlyB: cmp.onlyBCount, listed: cmp.shared.length,
                bounded: cmp.shared.length <= 50 && cmp.onlyA.length <= 50 && cmp.onlyB.length <= 50 && cmp.books.length <= 66,
                sim: cmp.bookSimilarity,
              };
              click(el.querySelector('.fp-pick .icon-btn'));
              await waitFor(() => !el.querySelector('.fp-cmp'), 5000, 'comparison closed');
              result.closed = true;
              await resetLayout();
              result.errors = await logErrors(window.__qaFpSeq ?? 0);
              return result;
            `);
            ctx.check('a second author is offered', !!r.other, r);
            ctx.check('the summary has the numbers of author_compare', r.summary.startsWith(`Cited by both: ${r.shared} · only by ${AUTHOR}: ${r.onlyA} · only by ${r.other}: ${r.onlyB}`), r);
            ctx.check('one table row per listed shared passage', r.sharedRows === r.listed, r);
            ctx.check('the comparison is bounded', r.bounded && r.sim >= 0 && r.sim <= 1, r);
            ctx.check('ending the comparison removes it', r.closed, r);
            ctx.check('no window error, failed IPC call or panic', r.errors.length === 0, r.errors);
          },
        },
        {
          name: 'invalid requests are refused',
          async run(ctx) {
            const r = await ctx.page(`
              const fails = async (cmd, args) => { try { await invoke(cmd, args); return false; } catch { return true; } };
              return {
                unknown: await fails('author_fingerprint', { name: 'No Such Author 4711' }),
                sql: await fails('author_fingerprint', { name: "' OR 1=1 --" }),
                same: await fails('author_compare', { a: ${JSON.stringify(AUTHOR)}, b: ${JSON.stringify(AUTHOR)} }),
                unknownB: await fails('author_compare', { a: ${JSON.stringify(AUTHOR)}, b: 'No Such Author 4711' }),
                passage: await fails('author_passage_works', { name: ${JSON.stringify(AUTHOR)}, canonFrom: 67001001, canonTo: 67001001, lang: 'en' }),
              };
            `);
            ctx.check('an unknown author is refused', r.unknown && r.sql, r);
            ctx.check('comparing an author with itself or an unknown author is refused', r.same && r.unknownB, r);
            ctx.check('a passage outside the canon is refused', r.passage, r);
          },
        },
      ],
    },
  ],
};
