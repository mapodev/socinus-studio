/**
 * Word panels: lexicon, word study and the edition comparison, as a reader uses them next to the
 * Bible. English UI (the flows start from it); the steps match classes and aria attributes and
 * compare with what the IPC commands return. A click on a word in the reader sets the word of link
 * group A; the flows set it the same way (`qa().setWord`).
 *
 *  - lexicon: G26 in group A shows its lemma (as `lexicon_entry` has it), the Strong number and a
 *    gloss; a passage link of the definition moves group A; "Open word study" opens the word study
 *    at G26; an unknown number says there is no entry; a broken testament is refused.
 *  - word study: G26 shows the figures of `word_study` (occurrences, verses, books); a bar of the
 *    book chart filters the concordance to that book (chip, fewer passages), the chip clears it; a
 *    concordance row moves group A to its verse; sections fold (aria-expanded); a broken testament
 *    is refused.
 *  - compare: John 3:16 lists every edition `reader_compare` returns, KJV with the text of
 *    `get_chapter`; RNT 1630 ↔ Luther 1912 differences are marked; group A at Romans 8:28 moves the
 *    heading; "List differences" opens the report (A ≠ B, summary); a passage outside the canon has
 *    no editions and a range is capped at 40 verses.
 *
 * Only references, Strong numbers, counts and free Bible text (KJV) reach the runner.
 */
const PRE = `
  const q = await qa();
  const panelOf = (kind) => q.panels().find((x) => x.kind === kind);
  const el = (kind) => { const p = panelOf(kind); return p ? q.element(p.id) : null; };
  const undo = () => { document.activeElement?.blur?.(); q.run('edit-undo'); };
  const fails = async (cmd, args) => { try { await invoke(cmd, args); return false; } catch { return true; } };
`;

export default {
  area: 'words',
  covers: { panels: ['lexicon', 'wordstudy', 'compare'], mcp: [] },
  shallow: [],
  flows: [
    {
      name: 'lexicon: entry, links, word study, unknown numbers',
      steps: [
        {
          name: 'the entry of the group word',
          async run(ctx) {
            const r = await ctx.page(`
              await resetLayout({ book: 43, chapter: 3, verse: 16 });
              ${PRE}
              window.__qaWordsSeq = await logSeq();
              q.setWord('A', { testament: 'NT', strong: 26 });
              q.open('lexicon', {}, { reuse: true });
              const lemma = await waitFor(() => el('lexicon')?.querySelector('.lx-lemma'), 15000, 'lexicon entry');
              const entry = await invoke('lexicon_entry', { testament: 'NT', number: 26, lang: 'en' });
              return {
                lemma: lemma.textContent.trim(),
                expected: (entry?.lemma ?? '').trim(),
                strong: el('lexicon').querySelector('.lx-meta .strong-no')?.textContent.trim(),
                gloss: (el('lexicon').querySelector('.lx-gloss')?.textContent ?? '').trim().length,
                lang: lemma.getAttribute('lang'),
                links: el('lexicon').querySelectorAll('.lx-link.passage').length,
              };
            `);
            ctx.check('the lexicon shows the lemma of G26 as lexicon_entry has it', r.lemma !== '' && r.lemma === r.expected && r.lang === 'grc', r);
            ctx.check('with the Strong number and a gloss', r.strong === 'G26' && r.gloss > 0, r);
          },
        },
        {
          name: 'definition links and the word study button',
          async run(ctx) {
            const r = await ctx.page(`
              ${PRE}
              q.setPassage('A', { book: 1, chapter: 1, verse: 1 });
              const link = el('lexicon').querySelector('.lx-link.passage');
              let moved = null;
              if (link) {
                click(link);
                moved = await waitFor(() => q.passage('A').book !== 1 && q.passage('A'), 5000, 'group A moved').catch(() => null);
              }
              click(el('lexicon').querySelector('.lx-study-btn'));
              const head = await waitFor(() => el('wordstudy')?.querySelector('.ws-head-strong'), 15000, 'word study').catch(() => null);
              return { link: !!link, moved: moved ? moved.book : null, study: head ? head.textContent.trim() : null, group: panelOf('wordstudy')?.params.group ?? null };
            `);
            ctx.check('a passage link of the definition moves group A', !r.link || (r.moved !== null && r.moved !== 1), r);
            ctx.check('"Open word study" opens the word study of G26 in group A', r.study === 'G26' && r.group === 'A', r);
          },
        },
        {
          name: 'unknown numbers and refused input',
          async run(ctx) {
            const r = await ctx.page(`
              ${PRE}
              const errors = await logErrors(window.__qaWordsSeq ?? 0);
              // A background tab keeps its entry: the lexicon is shown again first.
              q.activate(panelOf('lexicon').id);
              await sleep(200);
              q.setWord('A', { testament: 'NT', strong: 99999 });
              const missing = await waitFor(() => /No lexicon entry for G99999/.test(el('lexicon')?.innerText ?? ''), 10000, 'not found').then(() => true).catch(() => false);
              const crashed = !!el('lexicon')?.querySelector('.panel-crashed');
              const res = {
                testament: await fails('lexicon_entry', { testament: 'XX', number: 26, lang: 'en' }),
                study: await fails('word_study', { testament: 'XX', number: 26 }),
              };
              q.setWord('A', null);
              return { errors, missing, crashed, ...res };
            `);
            ctx.check('an unknown Strong number says there is no entry', r.missing && !r.crashed, r);
            ctx.check('a broken testament is refused', r.testament && r.study, r);
            ctx.check('no window error, failed IPC call or panic before the refusals', r.errors.length === 0, r.errors);
          },
        },
      ],
    },
    {
      name: 'word study: figures, book filter, concordance',
      steps: [
        {
          name: 'the figures of word_study',
          async run(ctx) {
            const r = await ctx.page(`
              await resetLayout({ book: 43, chapter: 3, verse: 16 });
              ${PRE}
              window.__qaStudySeq = await logSeq();
              q.setWord('A', { testament: 'NT', strong: 26 });
              q.open('wordstudy', {}, { reuse: true });
              await waitFor(() => el('wordstudy')?.querySelectorAll('.ws-figures dd').length === 4, 20000, 'figures');
              const s = await invoke('word_study', { testament: 'NT', number: 26 });
              const dd = [...el('wordstudy').querySelectorAll('.ws-figures dd')].map((d) => d.textContent.trim());
              return { dd, want: [s.total, s.verses, s.books.length].map((n) => n.toLocaleString('en')), bars: el('wordstudy').querySelectorAll('.ws-chart .ws-bar').length, books: s.books.length };
            `);
            ctx.check('occurrences, verses and books are those of word_study', JSON.stringify(r.dd.slice(0, 3)) === JSON.stringify(r.want), r);
            ctx.check('the book chart has one bar per book', r.bars === r.books && r.books > 0, r);
          },
        },
        {
          name: 'a book bar filters the concordance',
          async run(ctx) {
            const r = await ctx.page(`
              ${PRE}
              const root = el('wordstudy');
              const count = () => { const m = (root.querySelector('.ws-kwic-count')?.textContent ?? '').replace(/[,.\\u00a0\\u202f]/g, '').match(/\\d+/); return m ? Number(m[0]) : null; };
              await waitFor(() => count() !== null, 20000, 'concordance count');
              const all = count();
              const bars = [...root.querySelectorAll('.ws-chart .ws-bar')];
              const bar = bars.find((b) => /^John\\b|^Jn\\b|^Joh/.test(b.getAttribute('aria-label') ?? '')) ?? bars[0];
              // An SVG <g>: no HTMLElement.click(), the click event itself.
              bar.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, view: window }));
              const chip = await waitFor(() => root.querySelector('.ws-kwic-controls .ws-chip'), 5000, 'book chip').catch(() => null);
              const filtered = await waitFor(() => { const n = count(); return n !== null && n !== all && n; }, 15000, 'filtered count').catch(() => null);
              const pressed = bar.getAttribute('aria-pressed');
              if (chip) click(chip);
              const back = await waitFor(() => !root.querySelector('.ws-kwic-controls .ws-chip') && count() === all, 15000, 'filter cleared').then(() => true).catch(() => false);
              return { all, filtered, pressed, chip: chip ? chip.textContent.trim().startsWith('only ') : false, back };
            `);
            ctx.check('the concordance counts passages', r.all > 0, r);
            ctx.check('a book bar filters the concordance to that book', r.pressed === 'true' && r.chip && r.filtered > 0 && r.filtered < r.all, r);
            ctx.check('the chip clears the filter again', r.back, r);
          },
        },
        {
          name: 'a concordance row moves the group, sections fold',
          async run(ctx) {
            const r = await ctx.page(`
              ${PRE}
              const root = el('wordstudy');
              q.setPassage('A', { book: 1, chapter: 1, verse: 1 });
              const row = await waitFor(() => root.querySelector('.ws-kwic-row:not(.placeholder)'), 15000, 'concordance row');
              click(row);
              const moved = await waitFor(() => q.passage('A').book >= 40 && q.passage('A'), 5000, 'group A moved').catch(() => null);
              const head = [...root.querySelectorAll('.ws-section-head button')].find((b) => b.textContent.includes('Distribution by book'));
              const open1 = head?.getAttribute('aria-expanded');
              if (head) click(head);
              await sleep(100);
              const open2 = head?.getAttribute('aria-expanded');
              const chartGone = !root.querySelector('.ws-chart');
              if (head) click(head);
              const errors = await logErrors(window.__qaStudySeq ?? 0);
              q.setWord('A', null);
              await resetLayout();
              return { moved: moved ? moved.book : null, open1, open2, chartGone, errors };
            `);
            ctx.check('a concordance row moves group A to a New Testament verse', r.moved !== null && r.moved >= 40, r);
            ctx.check('a section folds and unfolds (aria-expanded)', r.open1 === 'true' && r.open2 === 'false' && r.chartGone, r);
            ctx.check('no window error, failed IPC call or panic', r.errors.length === 0, r.errors);
          },
        },
      ],
    },
    {
      name: 'compare: editions of a verse, differences, report',
      steps: [
        {
          name: 'every edition of John 3:16',
          async run(ctx) {
            const r = await ctx.page(`
              await resetLayout({ book: 43, chapter: 3, verse: 16 });
              ${PRE}
              window.__qaCompareSeq = await logSeq();
              q.open('compare', {}, { reuse: true });
              const cols = await invoke('reader_compare', { canonFrom: 43003016, canonTo: 43003016 });
              await waitFor(() => el('compare')?.querySelectorAll('.cmp-row').length === cols.length, 20000, 'all editions');
              const root = el('compare');
              const codes = [...root.querySelectorAll('.cmp-row .cmp-code')].map((c) => c.firstChild?.textContent.trim());
              const kjvRow = [...root.querySelectorAll('.cmp-row')].find((r) => r.querySelector('.cmp-code')?.firstChild?.textContent.trim() === 'KJV');
              const ch = await invoke('get_chapter', { version: 'KJV', book: 43, chapter: 3 });
              const want = (ch.find((v) => v.canonId === 43003016)?.text ?? '').replace(/\\s+/g, ' ').trim();
              const shown = (kjvRow?.querySelector('.cmp-text')?.textContent ?? '').replace(/\\s+/g, ' ').trim();
              return {
                n: cols.length, codes, want: cols.map((c) => c.version).sort(),
                head: root.querySelector('.cmp-head')?.textContent.trim(),
                kjv: !!kjvRow && shown === want && want.length > 0, kjvShown: shown, kjvWant: want,
                rnt: codes.includes('RNT1630') && codes.includes('LUT1912'),
                diffs: root.querySelectorAll('.cmp-diff').length,
                legend: !!root.querySelector('.cmp-legend:not(.cmp-greek)'),
              };
            `);
            ctx.check('one row per edition reader_compare returns', r.n > 3 && JSON.stringify([...r.codes].sort()) === JSON.stringify(r.want), { n: r.n, codes: r.codes });
            ctx.check('the heading names John 3:16', /John 3:16/.test(r.head ?? ''), r.head);
            ctx.check('KJV shows the verse as the content package has it', r.kjv, { kjv: r.kjv });
            ctx.check('RNT 1630 ↔ Luther 1912 differences are marked', r.rnt && r.diffs > 0 && r.legend, { rnt: r.rnt, diffs: r.diffs, legend: r.legend });
          },
        },
        {
          name: 'the heading follows the group, the report lists differences',
          async run(ctx) {
            const r = await ctx.page(`
              ${PRE}
              q.setPassage('A', { book: 45, chapter: 8, verse: 28 });
              const root = el('compare');
              const head = await waitFor(() => /Rom 8:28/.test(root.querySelector('.cmp-head')?.textContent ?? '') && root.querySelector('.cmp-head').textContent.trim(), 10000, 'heading moved').catch(() => null);
              const btn = root.querySelector('.cmp-tools .cmp-rep-btn');
              click(btn);
              const report = await waitFor(() => root.querySelector('.cmp-report'), 10000, 'report').catch(() => null);
              const sum = report ? await waitFor(() => report.querySelector('.cmp-rep-sum'), 20000, 'summary').catch(() => null) : null;
              const selects = report ? [...report.querySelectorAll('.cmp-rep-bar select')] : [];
              const a = selects[0]?.value, b = selects[1]?.value;
              const summary = sum ? sum.textContent.trim() : null;
              const pressed = btn.getAttribute('aria-pressed');
              if (selects[1]) { setValue(selects[1], a); await sleep(200); }
              const same = report ? /Please choose two different editions/.test(report.textContent) : false;
              click(btn);
              const closed = await waitFor(() => !root.querySelector('.cmp-report'), 5000, 'report closed').then(() => true).catch(() => false);
              return { head, pressed, a, b, summary, same, closed };
            `);
            ctx.check('group A at Rom 8:28 moves the heading', r.head !== null, r);
            ctx.check('"List differences" opens the report for two editions with a summary', r.pressed === 'true' && r.a && r.b && r.a !== r.b && /\d+ of \d+ verses differ/.test(r.summary ?? ''), r);
            ctx.check('the same edition twice asks for two different ones', r.same, r);
            ctx.check('the button closes the report', r.closed, r);
          },
        },
        {
          name: 'outside the canon and capped ranges',
          async run(ctx) {
            const r = await ctx.page(`
              ${PRE}
              const errors = await logErrors(window.__qaCompareSeq ?? 0);
              const outside = await invoke('reader_compare', { canonFrom: 67001001, canonTo: 67001001 }).then((c) => c.length, () => -1);
              const long = await invoke('reader_compare', { canonFrom: 19119001, canonTo: 19119176 });
              const kjv = long.find((c) => c.version === 'KJV');
              await resetLayout();
              return { errors, outside, kjvVerses: kjv ? kjv.verses.length : null };
            `);
            ctx.check('a passage outside the canon has no editions', r.outside === 0 || r.outside === -1, r);
            ctx.check('a range is capped at 40 verses', r.kjvVerses === 40, r);
            ctx.check('no window error, failed IPC call or panic', r.errors.length === 0, r.errors);
          },
        },
      ],
    },
  ],
};
