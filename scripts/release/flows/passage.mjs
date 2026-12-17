/**
 * Panels around the passage of a link group: the passage guide, the context rail as a panel,
 * Instant Details and the word list. English UI (the flows start from it); the steps match classes
 * and aria attributes and compare with the IPC commands behind each panel.
 *
 *  - guide: John 1:1 shows the free editions of `passage_text`, the original words and the Socinian
 *    passages of `guide_work_refs`; a section folds and opens again; an original word opens the
 *    word study with its Strong number; the chapter scope shows one edition of John 1; the
 *    "Context rail" link opens the context panel; too many or non-free editions are refused.
 *  - context: John 1:1 lists the work passages, Racovian notes, catechism questions and dossiers of
 *    `context_for_verse`; "More passages" loads the next page; a passage opens its work; a chapter
 *    without a verse asks for one; a negative offset is refused.
 *  - instant: a click on a tagged word in the reader shows its lemma with the Strong number of the
 *    group's word and the count of `instant_word`; the pin keeps it while another word is clicked,
 *    unpinning follows again; "Word study" opens the word study; an unknown testament is refused.
 *  - wordlist: John 1 lists the lemmas of `word_list` (summary, rows); "at most N×" (N: the NT count
 *    of the chapter's rarest word) keeps only those words; an invalid filter is named and not applied; sorting by
 *    Strong number orders the rows; a lemma opens its word study; an unrecognised custom range is
 *    marked; a reversed range is refused.
 *
 * Only references, Strong numbers, edition codes and counts reach the runner (no passage or work text).
 */
const PRE = `
  const q = await qa();
  const panelOf = (kind) => q.panels().find((x) => x.kind === kind);
  const el = (kind) => { const p = panelOf(kind); return p ? q.element(p.id) : null; };
  const fails = async (cmd, args) => { try { await invoke(cmd, args); return false; } catch { return true; } };
  const num = (s) => { const m = String(s ?? '').replace(/[,.\\u00a0\\u202f]/g, '').match(/\\d+/); return m ? Number(m[0]) : null; };
  const section = (root, title) => [...root.querySelectorAll('.gd-sec')].find((s) => s.querySelector('.gd-sec-title')?.textContent.trim() === title) ?? null;
`;

const MAIN_VERSIONS = ['LUT1912', 'ELB1905', 'KJV', 'BSB', 'PLBG'];

export default {
  area: 'passage',
  covers: { panels: ['guide', 'context', 'instant', 'wordlist'], mcp: [] },
  shallow: [],
  flows: [
    {
      name: 'passage guide: editions, original words, Socinian passages, scope',
      steps: [
        {
          name: 'John 1:1',
          async run(ctx) {
            const r = await ctx.page(`
              await resetLayout({ book: 43, chapter: 1, verse: 1 });
              ${PRE}
              window.__qaGuideSeq = await logSeq();
              q.open('guide', {}, { reuse: true });
              const root = await waitFor(() => el('guide')?.querySelector('.gd-body') && el('guide'), 15000, 'guide');
              // Sections folded in an earlier run stay folded (localStorage): open them all.
              for (const h of root.querySelectorAll('.gd-sec-head[aria-expanded="false"]')) click(h);
              const texts = await invoke('passage_text', { versions: ${JSON.stringify(MAIN_VERSIONS)}, canonFrom: 43001001, canonTo: 43001001 });
              const original = await invoke('guide_original', { canonFrom: 43001001, canonTo: 43001001, lang: 'en' });
              const langs = await invoke('guide_ref_langs');
              const refs = langs.includes('en') ? await invoke('guide_work_refs', { canonFrom: 43001001, canonTo: 43001001, lang: 'en', offset: 0, limit: 40 }) : null;
              await waitFor(() => root.querySelectorAll('.gd-version').length === texts.length && root.querySelectorAll('.gd-ow').length > 0, 15000, 'texts and words').catch(() => null);
              if (refs) await waitFor(() => root.querySelectorAll('.gd-hit').length === refs.hits.length, 15000, 'Socinian passages').catch(() => null);
              const orig = section(root, 'Original text');
              const soc = section(root, 'What do the Socinians say?');
              return {
                passage: root.querySelector('.gd-passage')?.textContent.trim(),
                codes: [...root.querySelectorAll('.gd-version .gd-vcode')].map((c) => c.textContent.trim()),
                want: texts.map((x) => x.version),
                words: root.querySelectorAll('.gd-ow').length, wantWords: original.words.length,
                origCount: num(orig?.querySelector('.gd-sec-count')?.textContent),
                indexed: !!refs, hits: root.querySelectorAll('.gd-hit').length, wantHits: refs?.hits.length ?? 0, total: refs?.total ?? 0,
                socCount: num(soc?.querySelector('.gd-sec-count')?.textContent),
              };
            `, 60000);
            ctx.check('the guide names John 1:1 and shows the free editions of passage_text', r.passage === 'John 1:1' && r.codes.length > 0 && JSON.stringify(r.codes) === JSON.stringify(r.want), r);
            ctx.check('the original words of guide_original are listed and counted', r.words > 0 && r.words <= r.wantWords && r.origCount === r.wantWords, r);
            ctx.check('the Socinian passages of guide_work_refs are listed and counted', r.indexed && r.total > 0 && r.hits === r.wantHits && r.socCount === r.total, r);
          },
        },
        {
          name: 'fold a section, a word opens the word study, chapter scope, link',
          async run(ctx) {
            const r = await ctx.page(`
              ${PRE}
              const root = el('guide');
              const head = section(root, 'Original text').querySelector('.gd-sec-head');
              click(head);
              const folded = await waitFor(() => head.getAttribute('aria-expanded') === 'false' && root.querySelectorAll('.gd-ow').length === 0, 5000, 'folded').then(() => true).catch(() => false);
              click(head);
              const opened = await waitFor(() => head.getAttribute('aria-expanded') === 'true' && root.querySelectorAll('.gd-ow').length > 0, 5000, 'open').then(() => true).catch(() => false);
              const word = [...root.querySelectorAll('.gd-ow:not([disabled])')].find((b) => b.querySelector('.gd-ow-strong'));
              const strong = word?.querySelector('.gd-ow-strong')?.textContent.trim();
              click(word);
              const study = await waitFor(() => panelOf('wordstudy'), 10000, 'word study').then(() => true).catch(() => false);
              const w = q.word('A');
              q.activate(panelOf('guide').id);
              click(root.querySelectorAll('.gd-seg [role="radio"]')[1]);
              const chapter = await waitFor(() => { const p = root.querySelector('.gd-passage')?.textContent.trim(); return p && p !== 'John 1:1' && p; }, 10000, 'chapter scope').catch(() => null);
              const editions = await waitFor(() => root.querySelectorAll('.gd-version').length === 1 && 1, 15000, 'one edition').catch(() => root.querySelectorAll('.gd-version').length);
              const checked = root.querySelectorAll('.gd-seg [role="radio"]')[1].getAttribute('aria-checked');
              const link = [...root.querySelectorAll('.gd-links .gd-link')].find((b) => /Context rail/.test(b.textContent));
              click(link);
              const context = await waitFor(() => panelOf('context'), 5000, 'context panel').then(() => true).catch(() => false);
              return { folded, opened, strong, study, word: w ? (w.testament === 'OT' ? 'H' : 'G') + w.strong : null, chapter, editions, checked, context };
            `, 60000);
            ctx.check('a section folds and opens again', r.folded && r.opened, r);
            ctx.check('an original word opens the word study with its Strong number', r.study && !!r.strong && r.word === r.strong, r);
            ctx.check('the chapter scope shows John 1 in one edition', /^John 1\b/.test(r.chapter ?? '') && r.editions === 1 && r.checked === 'true', r);
            ctx.check('"Context rail" opens the context panel', r.context, r);
          },
        },
        {
          name: 'refused input',
          async run(ctx) {
            const r = await ctx.page(`
              ${PRE}
              const errors = await logErrors(window.__qaGuideSeq ?? 0);
              const res = {
                many: await fails('passage_text', { versions: ['KJV', 'BSB', 'LUT1912', 'ELB1905', 'PLBG', 'KJV', 'BSB'], canonFrom: 43001001, canonTo: 43001001 }),
                unknown: await fails('passage_text', { versions: ['NO-SUCH-EDITION'], canonFrom: 43001001, canonTo: 43001001 }),
              };
              await resetLayout();
              return { errors, ...res };
            `);
            ctx.check('more than six editions and unknown editions are refused', r.many && r.unknown, r);
            ctx.check('no window error, failed IPC call or panic before the refusals', r.errors.length === 0, r.errors);
          },
        },
      ],
    },
    {
      name: 'context panel: what the works say on a verse',
      steps: [
        {
          name: 'John 1:1',
          async run(ctx) {
            const r = await ctx.page(`
              await resetLayout({ book: 43, chapter: 1, verse: 1 });
              ${PRE}
              window.__qaContextSeq = await logSeq();
              q.open('context', {}, { reuse: true });
              const root = await waitFor(() => el('context')?.querySelector('.cx-rail') && el('context'), 10000, 'context rail');
              const d = await invoke('context_for_verse', { canonId: 43001001, uiLang: 'en' });
              await waitFor(() => root.querySelector('.cx-verse')?.textContent.trim() === 'John 1:1' && root.querySelector('.cx-rail').getAttribute('aria-busy') === 'false' && root.querySelectorAll('.cx-sec').length > 0, 30000, 'loaded');
              return {
                hits: root.querySelectorAll('.cx-hit').length, wantHits: d.passages.hits.length, total: d.passages.total,
                summary: root.querySelector('.cx-summary')?.textContent.trim() ?? '', works: d.passages.works,
                notes: root.querySelectorAll('.cx-notes > li').length, wantNotes: d.rntNotes.length,
                questions: root.querySelectorAll('.cx-question').length, wantQuestions: d.catechism.questions.length,
                dossiers: root.querySelectorAll('.cx-dossier').length, wantDossiers: d.dossiers.length,
              };
            `, 60000);
            ctx.check('the work passages of context_for_verse are listed', r.total > 0 && r.hits === r.wantHits && r.summary === `${r.total} passages in ${r.works} works`, r);
            ctx.check('the Racovian notes, catechism questions and dossiers are listed', r.notes === r.wantNotes && r.questions === r.wantQuestions && r.dossiers === r.wantDossiers && r.dossiers > 0, r);
          },
        },
        {
          name: 'more passages, open a work, a chapter',
          async run(ctx) {
            const r = await ctx.page(`
              ${PRE}
              const root = el('context');
              const d = await invoke('context_for_verse', { canonId: 43001001, uiLang: 'en' });
              const before = root.querySelectorAll('.cx-hit').length;
              const more = root.querySelector('.cx-more .cx-link');
              let after = before;
              if (more) {
                click(more);
                after = await waitFor(() => root.querySelectorAll('.cx-hit').length > before && root.querySelectorAll('.cx-hit').length, 15000, 'more passages').catch(() => before);
              }
              click(root.querySelector('.cx-hit'));
              const work = await waitFor(() => panelOf('work')?.params.workId, 10000, 'work panel').catch(() => null);
              q.activate(panelOf('context').id);
              q.setPassage('A', { book: 43, chapter: 2 });
              const pick = await waitFor(() => /Click a verse number/.test(root.querySelector('.cx-explain')?.textContent ?? ''), 10000, 'pick a verse').then(() => true).catch(() => false);
              return { before, after, more: !!more, total: d.passages.total, work, first: d.passages.hits[0]?.workId, pick };
            `, 60000);
            ctx.check('"More passages" loads the next page', !r.more ? r.before === r.total : r.after > r.before && r.after <= r.total, r);
            ctx.check('a passage opens its work', r.work !== null && r.work === r.first, r);
            ctx.check('a chapter without a verse asks for one', r.pick, r);
          },
        },
        {
          name: 'refused input',
          async run(ctx) {
            const r = await ctx.page(`
              ${PRE}
              const errors = await logErrors(window.__qaContextSeq ?? 0);
              const res = {
                offset: await fails('context_passages', { canonId: 43001001, lang: 'en', offset: -1, limit: 5 }),
                verse: await fails('context_for_verse', { canonId: 'John 1:1', uiLang: 'en' }),
              };
              await resetLayout();
              return { errors, ...res };
            `);
            ctx.check('a negative offset and a verse that is no number are refused', r.offset && r.verse, r);
            ctx.check('no window error, failed IPC call or panic before the refusals', r.errors.length === 0, r.errors);
          },
        },
      ],
    },
    {
      name: 'Instant Details: a clicked word, pin, word study',
      steps: [
        {
          name: 'click a word in the reader',
          async run(ctx) {
            const r = await ctx.page(`
              const readerId = await resetLayout({ book: 43, chapter: 3, verse: 16 });
              ${PRE}
              window.__qaInstantSeq = await logSeq();
              // Earlier flows click reader words: the panel shows the last one (kept on purpose) and
              // the group word, so both are forgotten for the empty state.
              q.setWord('A', null);
              q.resetWordHover();
              q.open('instant', {}, { reuse: true, position: 'right' });
              const root = await waitFor(() => el('instant')?.querySelector('.id-scroll') && el('instant'), 10000, 'instant panel');
              const empty = /Hover over a word/.test(root.textContent);
              const reader = q.element(readerId);
              const words = await waitFor(() => reader.querySelectorAll('.w.linked[data-tok]').length > 1 && [...reader.querySelectorAll('.w.linked[data-tok]')], 15000, 'tagged words').catch(() => []);
              if (words.length < 2) return { tagged: false, empty };
              click(words[0]);
              const w = await waitFor(() => q.word('A'), 5000, 'group word').catch(() => null);
              await waitFor(() => root.querySelector('.id-word') && root.getAttribute('aria-busy') !== 'true' && root.querySelector('.id-scroll').getAttribute('aria-busy') === 'false', 15000, 'details');
              const strongs = [...root.querySelectorAll('.id-word .id-strong')].map((s) => s.textContent.trim());
              const want = w ? (w.testament === 'OT' ? 'H' : 'G') + w.strong : null;
              const card = [...root.querySelectorAll('.id-word')].find((a) => a.querySelector('.id-strong')?.textContent.trim() === want);
              const info = w ? await invoke('instant_word', { testament: w.testament, number: w.strong, srcWordId: null, canonId: null, lang: 'en' }) : null;
              window.__qaInstantWords = words.length;
              return {
                tagged: true, empty, want, strongs,
                badge: root.querySelector('.id-word .id-badge')?.textContent.trim(),
                count: card?.querySelector('.id-count')?.textContent.trim() ?? null,
                wantCount: info?.occurrences != null ? info.occurrences.toLocaleString('en') + '× in the ' + info.testament : null,
              };
            `, 60000);
            ctx.check('without a word the panel says how to choose one', r.empty, r);
            ctx.check('the reader has tagged words', r.tagged, r);
            ctx.check('the clicked word is shown with its Strong number and marked "clicked"', !!r.want && r.strongs?.includes(r.want) && r.badge === 'clicked', r);
            ctx.check('its count is the one of instant_word', r.count === r.wantCount, r);
          },
        },
        {
          name: 'pin, another word, unpin, word study',
          async run(ctx) {
            const r = await ctx.page(`
              ${PRE}
              const root = el('instant');
              const reader = q.element(q.panels().find((p) => p.kind === 'reader').id);
              const strongs = () => [...root.querySelectorAll('.id-word .id-strong')].map((s) => s.textContent.trim()).join(' ');
              const first = strongs();
              const pin = root.querySelector('.id-pin');
              click(pin);
              const pinned = pin.getAttribute('aria-pressed') === 'true' || await waitFor(() => root.querySelector('.id-pin')?.getAttribute('aria-pressed') === 'true', 3000, 'pinned').then(() => true).catch(() => false);
              // Another word with another Strong number than the first one.
              const words = [...reader.querySelectorAll('.w.linked[data-tok]')];
              let other = null;
              for (const w of words.slice(1)) {
                click(w);
                const now = q.word('A');
                if (now && !first.split(' ').includes((now.testament === 'OT' ? 'H' : 'G') + now.strong)) { other = (now.testament === 'OT' ? 'H' : 'G') + now.strong; break; }
              }
              await sleep(300);
              const kept = strongs() === first;
              click(root.querySelector('.id-pin'));
              const follows = await waitFor(() => root.querySelector('.id-pin')?.getAttribute('aria-pressed') === 'false' && strongs().split(' ').includes(other), 10000, 'follows again').then(() => true).catch(() => false);
              click(root.querySelector('.id-word .id-actions .id-btn'));
              const study = await waitFor(() => panelOf('wordstudy')?.params.strong, 10000, 'word study').catch(() => null);
              return { pinned, other, kept, follows, study, shown: strongs() };
            `, 60000);
            ctx.check('the pin keeps the word while another word is clicked', r.pinned && r.other !== null && r.kept, r);
            ctx.check('unpinned, the panel follows the clicked word again', r.follows, r);
            ctx.check('"Word study" opens the word study of the shown word', typeof r.study === 'number' && r.shown.split(' ').some((s) => s.slice(1) === String(r.study)), r);
          },
        },
        {
          name: 'refused input',
          async run(ctx) {
            const r = await ctx.page(`
              ${PRE}
              const errors = await logErrors(window.__qaInstantSeq ?? 0);
              const res = {
                testament: await fails('instant_word', { testament: 'XX', number: 26, srcWordId: null, canonId: null, lang: 'en' }),
                unknown: await invoke('instant_word', { testament: 'NT', number: 99999, srcWordId: null, canonId: null, lang: 'en' }).then((w) => w === null, () => true),
              };
              await resetLayout();
              return { errors, ...res };
            `);
            ctx.check('an unknown testament is refused, an unknown number has no entry', r.testament && r.unknown, r);
            ctx.check('no window error, failed IPC call or panic before the refusals', r.errors.length === 0, r.errors);
          },
        },
      ],
    },
    {
      name: 'word list: lemmas of a chapter, filters, sorting',
      steps: [
        {
          name: 'John 1',
          async run(ctx) {
            const r = await ctx.page(`
              await resetLayout({ book: 43, chapter: 1, verse: 1 });
              ${PRE}
              window.__qaWordListSeq = await logSeq();
              q.open('wordlist', {}, { reuse: true });
              const root = await waitFor(() => el('wordlist')?.querySelector('.wl-bar') && el('wordlist'), 10000, 'word list');
              const list = await invoke('word_list', { request: { canonFrom: 43001001, canonTo: 43001999, maxTotal: null, minCount: null, lang: 'en' } });
              await waitFor(() => root.querySelectorAll('.wl-table tbody tr').length === Math.min(500, list.entries.length), 15000, 'rows').catch(() => null);
              const sum = root.querySelector('.wl-sum')?.textContent.trim() ?? '';
              // Thousands separators out ("1,234 lemmas, 5,678 words"), the comma between the two counts stays.
              const m = /^(\\d+) lemmas, (\\d+) words/.exec(sum.replace(/(\\d)[,\\u00a0\\u202f](?=\\d)/g, '$1'));
              return {
                scope: root.querySelector('.wl-bar select').value,
                label: root.querySelector('.panel-header .wl-small, .wl-small')?.textContent.trim(),
                lemmas: m ? Number(m[1]) : null, words: m ? Number(m[2]) : null, want: [list.lemmas, list.words],
                rows: root.querySelectorAll('.wl-table tbody tr').length, entries: list.entries.length,
              };
            `, 60000);
            ctx.check('the chapter of the group is the range', r.scope === 'chapter' && r.label === 'John 1', r);
            ctx.check('the summary and rows match word_list', r.lemmas === r.want[0] && r.words === r.want[1] && r.rows === Math.min(500, r.entries) && r.rows > 50, r);
          },
        },
        {
          name: 'filters, sorting, a lemma opens its word study',
          async run(ctx) {
            const r = await ctx.page(`
              ${PRE}
              const root = el('wordlist');
              const [maxInput, minInput] = root.querySelectorAll('.wl-bar input[type="number"]');
              const rows = () => [...root.querySelectorAll('.wl-table tbody tr')];
              const totals = () => rows().map((tr) => Number(tr.querySelectorAll('td.num')[1]?.textContent.replace(/\\D/g, '')));
              // The rarest words of the chapter (John 1 has no word that occurs only once in the NT).
              const all = await invoke('word_list', { request: { canonFrom: 43001001, canonTo: 43001999, maxTotal: null, minCount: null, lang: 'en' } });
              const limit = Math.min(...all.entries.map((e) => e.total));
              const rare = await invoke('word_list', { request: { canonFrom: 43001001, canonTo: 43001999, maxTotal: limit, minCount: null, lang: 'en' } });
              setValue(maxInput, String(limit));
              await waitFor(() => rows().length === rare.entries.length && /after filter/.test(root.querySelector('.wl-sum').textContent), 15000, 'rare-word filter').catch(() => null);
              const filtered = { limit, rows: rows().length, want: rare.entries.length, max: Math.max(0, ...totals()), sum: /after filter/.test(root.querySelector('.wl-sum').textContent) };
              setValue(maxInput, '');
              setValue(minInput, '0');
              const invalid = await waitFor(() => /whole number from 1/.test(root.querySelector('.wl-msg.error')?.textContent ?? '') && minInput.getAttribute('aria-invalid') === 'true', 5000, 'invalid filter').then(() => true).catch(() => false);
              setValue(minInput, '');
              await waitFor(() => !root.querySelector('.wl-msg.error') && !/after filter/.test(root.querySelector('.wl-sum').textContent), 15000, 'unfiltered').catch(() => null);
              setValue(root.querySelectorAll('.wl-bar select')[1], 'strong');
              await sleep(300);
              const strongs = rows().slice(0, 30).map((tr) => Number(tr.querySelector('.wl-strong')?.textContent.replace(/\\D/g, '')));
              const sorted = strongs.length > 1 && strongs.every((s, i) => i === 0 || strongs[i - 1] <= s);
              const row = rows()[3];
              const want = row.querySelector('.wl-strong').textContent.trim();
              click(row.querySelector('.wl-lemma'));
              const study = await waitFor(() => panelOf('wordstudy'), 10000, 'word study').then(() => true).catch(() => false);
              const w = q.word('A');
              return { filtered, invalid, sorted, want, study, word: w ? (w.testament === 'OT' ? 'H' : 'G') + w.strong : null };
            `, 60000);
            ctx.check('"at most N×" keeps only the words that occur at most N times in the testament', r.filtered.rows === r.filtered.want && r.filtered.rows > 0 && r.filtered.max === r.filtered.limit && r.filtered.sum, r.filtered);
            ctx.check('an invalid filter is named and not applied', r.invalid, r);
            ctx.check('sorting by Strong number orders the rows', r.sorted, r);
            ctx.check('a lemma opens its word study', r.study && r.word === r.want, r);
          },
        },
        {
          name: 'custom range and refused input',
          async run(ctx) {
            const r = await ctx.page(`
              ${PRE}
              q.activate(panelOf('wordlist').id);
              const root = el('wordlist');
              setValue(root.querySelector('.wl-bar select'), 'custom');
              const input = await waitFor(() => root.querySelector('.wl-bar input[type="text"]'), 5000, 'custom range');
              setValue(input, 'Xyzzy 99');
              const marked = await waitFor(() => input.getAttribute('aria-invalid') === 'true', 3000, 'marked').then(() => true).catch(() => false);
              setValue(input, 'Rom 8');
              const list = await invoke('word_list', { request: { canonFrom: 45008000, canonTo: 45008999, maxTotal: null, minCount: null, lang: 'en' } });
              const custom = await waitFor(() => input.getAttribute('aria-invalid') === 'false' && /^Rom 8/.test(root.querySelector('.wl-small')?.textContent.trim() ?? '') && root.querySelectorAll('.wl-table tbody tr').length === Math.min(500, list.entries.length), 15000, 'Romans 8').then(() => true).catch(() => false);
              const errors = await logErrors(window.__qaWordListSeq ?? 0);
              const res = {
                reversed: await fails('word_list', { request: { canonFrom: 43002000, canonTo: 43001000, maxTotal: null, minCount: null, lang: 'en' } }),
                outside: await fails('word_list', { request: { canonFrom: 1, canonTo: 99999999, maxTotal: null, minCount: null, lang: 'en' } }),
              };
              await resetLayout();
              return { marked, custom, errors, ...res };
            `, 60000);
            ctx.check('an unrecognised custom range is marked', r.marked, r);
            ctx.check('a custom range lists its lemmas', r.custom, r);
            ctx.check('reversed ranges and ranges outside the canon are refused', r.reversed && r.outside, r);
            ctx.check('no window error, failed IPC call or panic before the refusals', r.errors.length === 0, r.errors);
          },
        },
      ],
    },
  ],
};
