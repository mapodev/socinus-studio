/**
 * Textual criticism of the Greek NT: the witness view (NA ↔ TR differences, key passages) and the
 * construction finder. English UI (the flows start from it); the steps match classes and aria
 * attributes and compare with the IPC commands behind the panels.
 *
 *  - witnesses: the panel follows group A into John 3; the differing verses of `witness_verses`
 *    are counted and listed, the Greek chapter of `witness_chapter` is shown; the kind filter
 *    "NA only" narrows the list; "Key passages" lists every key passage and one opens its book and
 *    moves the group; Old Testament books are refused.
 *  - constructions: Granville Sharp over the whole NT lists the hits of `construction_run` with
 *    Tit 2:13 among them; excluding a hit and including all again; a group chip filters; the scope
 *    "Titus" runs again; a hit moves group A; another preset runs; unknown presets are refused.
 *
 * Only references, counts and preset ids reach the runner (no Greek text).
 */
const PRE = `
  const q = await qa();
  const panelOf = (kind) => q.panels().find((x) => x.kind === kind);
  const el = (kind) => { const p = panelOf(kind); return p ? q.element(p.id) : null; };
  const params = (kind) => panelOf(kind)?.params ?? {};
  const fails = async (cmd, args) => { try { await invoke(cmd, args); return false; } catch { return true; } };
  const pair = (s) => { const m = /(\\d+) of (\\d+)/.exec(String(s ?? '').replace(/[,\\u00a0\\u202f]/g, '')); return m ? [Number(m[1]), Number(m[2])] : null; };
`;

export default {
  area: 'textcrit',
  covers: { panels: ['witnesses', 'constructions'], mcp: [] },
  shallow: [],
  flows: [
    {
      name: 'witnesses: differing verses, Greek chapter, key passages',
      steps: [
        {
          name: 'John 3 from group A',
          async run(ctx) {
            const r = await ctx.page(`
              await resetLayout({ book: 43, chapter: 3, verse: 16 });
              ${PRE}
              window.__qaWitnessSeq = await logSeq();
              q.open('witnesses', {}, { reuse: true });
              const root = await waitFor(() => el('witnesses')?.querySelector('.tc-split') && el('witnesses'), 10000, 'witness view');
              const verses = await invoke('witness_verses', { book: 43 });
              const chapter = await invoke('witness_chapter', { book: 43, chapter: 3 });
              await waitFor(() => pair(root.querySelector('.tc-list-head')?.textContent)?.[1] === verses.length && root.querySelectorAll('.tc-chapter .tc-verse').length === chapter.length, 30000, 'loaded').catch(() => null);
              return {
                params: { book: params('witnesses').book, canon: params('witnesses').canon },
                head: pair(root.querySelector('.tc-list-head')?.textContent), verses: verses.length,
                rows: root.querySelectorAll('.tc-list .tc-row').length,
                title: root.querySelector('.tc-title')?.textContent.trim(),
                chapter: root.querySelectorAll('.tc-chapter .tc-verse').length, wantChapter: chapter.length,
                selected: !!root.querySelector('#tc-v43003016.selected'),
                book: root.querySelector('.panel-header .tc-select, .tc-select')?.value,
              };
            `, 60000);
            ctx.check('the panel follows group A into John 3:16', r.params.book === 43 && r.params.canon === 43003016 && r.book === '43' && r.selected, r);
            ctx.check('the differing verses of witness_verses are counted and listed', r.verses > 0 && r.head?.[0] === r.verses && r.head[1] === r.verses && r.rows === r.verses, r);
            ctx.check('the Greek chapter of witness_chapter is shown', r.title === 'Greek text John 3' && r.chapter === r.wantChapter && r.chapter > 0, r);
          },
        },
        {
          name: 'kind filter and key passages',
          async run(ctx) {
            const r = await ctx.page(`
              ${PRE}
              const root = el('witnesses');
              const all = root.querySelectorAll('.tc-list .tc-row').length;
              const kindButtons = [...root.querySelectorAll('.tc-toolbar .tc-segmented')[1]?.querySelectorAll('button') ?? []];
              const na = kindButtons.find((b) => /NA only/.test(b.textContent));
              click(na);
              // The kind is in the params before the list renders again: wait for the list itself.
              const narrowed = await waitFor(() => { const h = pair(root.querySelector('.tc-list-head')?.textContent); return params('witnesses').kind === 'na' && h && h[0] < h[1] && h[0] === root.querySelectorAll('.tc-list .tc-row').length && h; }, 5000, 'NA only').catch(() => pair(root.querySelector('.tc-list-head')?.textContent));
              const rows = root.querySelectorAll('.tc-list .tc-row').length;
              const pressed = na?.getAttribute('aria-pressed');
              click(kindButtons.find((b) => /All differences/.test(b.textContent)));
              await waitFor(() => params('witnesses').kind === 'all', 5000, 'all differences');
              const modeButtons = [...root.querySelectorAll('.tc-toolbar .tc-segmented')[0].querySelectorAll('button')];
              const key = modeButtons.find((b) => /^Key passages/.test(b.textContent.trim()));
              const n = Number((/\\((\\d+)\\)/.exec(key?.textContent ?? '') ?? [])[1]);
              click(key);
              const kp = await waitFor(() => params('witnesses').mode === 'key' && root.querySelectorAll('.tc-list .tc-kp-row').length, 5000, 'key passages').catch(() => 0);
              const row = [...root.querySelectorAll('.tc-list .tc-kp-row')].find((b) => /^1 John 5/.test(b.querySelector('.tc-row-ref')?.textContent.trim() ?? '')) ?? root.querySelector('.tc-list .tc-kp-row');
              click(row);
              const moved = await waitFor(() => { const p = params('witnesses'); const a = q.passage('A'); return p.canon && a && a.book === Math.floor(p.canon / 1e6) && p.book === a.book && p; }, 10000, 'key passage opened').catch(() => null);
              const active = await waitFor(() => row.classList.contains('active'), 5000, 'active row').then(() => true).catch(() => false);
              q.updateParams(panelOf('witnesses').id, { ...params('witnesses'), mode: 'verses' });
              return { all, narrowed, rows, pressed, n, kp, moved: moved ? { book: moved.book, canon: moved.canon } : null, active };
            `, 60000);
            ctx.check('"NA only" narrows the list', Array.isArray(r.narrowed) && r.narrowed[0] === r.rows && r.rows < r.all && r.pressed === 'true', r);
            ctx.check('"Key passages" lists every key passage', r.n > 20 && r.kp === r.n, r);
            ctx.check('a key passage opens its book and moves group A', r.moved !== null && r.active, r);
          },
        },
        {
          name: 'refused input',
          async run(ctx) {
            const r = await ctx.page(`
              ${PRE}
              const errors = await logErrors(window.__qaWitnessSeq ?? 0);
              const res = {
                ot: await fails('witness_verses', { book: 1 }),
                chapter: await fails('witness_chapter', { book: 67, chapter: 1 }),
              };
              await resetLayout();
              return { errors, ...res };
            `);
            ctx.check('books outside the New Testament are refused', r.ot && r.chapter, r);
            ctx.check('no window error, failed IPC call or panic before the refusals', r.errors.length === 0, r.errors);
          },
        },
      ],
    },
    {
      name: 'construction finder: presets, hits, exclusions, scope',
      steps: [
        {
          name: 'Granville Sharp over the NT',
          async run(ctx) {
            const r = await ctx.page(`
              await resetLayout();
              ${PRE}
              window.__qaConstructionSeq = await logSeq();
              q.open('constructions', { preset: 'sharp' }, { reuse: true });
              const root = await waitFor(() => el('constructions')?.querySelector('.tc-controls') && el('constructions'), 10000, 'construction finder');
              const res = await invoke('construction_run', { preset: 'sharp', basis: 'na', options: { broad: false }, book: null });
              await waitFor(() => pair(root.querySelector('.tc-results-head strong')?.textContent)?.[1] === res.total && root.querySelectorAll('.tc-hits .tc-hit').length > 0, 60000, 'hits');
              const refs = [...root.querySelectorAll('.tc-hits .tc-hit > .tc-ref')].map((b) => b.textContent.trim());
              return {
                head: pair(root.querySelector('.tc-results-head strong')?.textContent), total: res.total,
                rows: root.querySelectorAll('.tc-hits .tc-hit').length, wantRows: Math.min(300, res.hits.length),
                titus: res.hits.some((h) => h.canonId === 56002013) && refs.some((x) => /^Titus 2:13|^Tit 2:13/.test(x)),
                rule: !!root.querySelector('.tc-explain h3'),
              };
            `, 90000);
            ctx.check('the hits of construction_run are counted and listed', r.total > 0 && r.head?.[1] === r.total && r.rows === r.wantRows, r);
            ctx.check('Tit 2:13 is among the hits, the rule is explained', r.titus && r.rule, r);
          },
        },
        {
          name: 'exclude, group filter, scope, a hit moves the group',
          async run(ctx) {
            const r = await ctx.page(`
              ${PRE}
              const root = el('constructions');
              const rows = () => root.querySelectorAll('.tc-hits .tc-hit').length;
              const shown = () => pair(root.querySelector('.tc-results-head strong')?.textContent)?.[0];
              const before = shown();
              click(root.querySelector('.tc-hits .tc-hit .tc-hit-x'));
              const excluded = await waitFor(() => shown() === before - 1 && /1 excluded/.test(root.querySelector('.tc-results-head').textContent), 5000, 'excluded').then(() => true).catch(() => false);
              click([...root.querySelectorAll('.tc-results-head .tc-link')].find((b) => /Include all again/.test(b.textContent)));
              const included = await waitFor(() => shown() === before, 5000, 'included').then(() => true).catch(() => false);
              const chip = root.querySelectorAll('.tc-chips button')[1];
              const n = Number(chip?.querySelector('.tc-n')?.textContent);
              click(chip);
              const grouped = await waitFor(() => shown() === n && rows() === Math.min(300, n), 5000, 'group filter').then(() => true).catch(() => false);
              click(root.querySelectorAll('.tc-chips button')[0]);
              const res = await invoke('construction_run', { preset: 'sharp', basis: 'na', options: { broad: false }, book: 56 });
              setValue(root.querySelectorAll('.tc-controls select.tc-select')[1], '56');
              const scoped = await waitFor(() => panelOf('constructions').params.book === 56 && pair(root.querySelector('.tc-results-head strong')?.textContent)?.[1] === res.total, 30000, 'Titus').then(() => true).catch(() => false);
              click(root.querySelector('.tc-hits .tc-hit > .tc-ref'));
              const a = q.passage('A');
              const moved = !!a && a.book === Math.floor(res.hits[0].canonId / 1e6) && a.chapter === Math.floor(res.hits[0].canonId % 1e6 / 1000);
              const ego = await invoke('construction_run', { preset: 'ego-eimi', basis: 'na', options: { broad: false }, book: null });
              setValue(root.querySelectorAll('.tc-controls select.tc-select')[1], '');
              await waitFor(() => panelOf('constructions').params.book == null, 5000, 'whole NT again');
              setValue(root.querySelectorAll('.tc-controls select.tc-select')[0], 'ego-eimi');
              const preset = await waitFor(() => panelOf('constructions').params.preset === 'ego-eimi' && pair(root.querySelector('.tc-results-head strong')?.textContent)?.[1] === ego.total, 60000, 'ἐγώ εἰμι').then(() => true).catch(() => false);
              return { excluded, included, n, grouped, scoped, titus: res.total, moved, preset, ego: ego.total };
            `, 150000);
            ctx.check('a hit is excluded and included again', r.excluded && r.included, r);
            ctx.check('a group chip shows only its hits', r.n > 0 && r.grouped, r);
            ctx.check('the scope "Titus" runs the preset on that book', r.scoped && r.titus > 0, r);
            ctx.check('a hit moves group A to its verse', r.moved, r);
            ctx.check('another preset runs and shows its hits', r.preset && r.ego > 0, r);
          },
        },
        {
          name: 'refused input',
          async run(ctx) {
            const r = await ctx.page(`
              ${PRE}
              const errors = await logErrors(window.__qaConstructionSeq ?? 0);
              const res = {
                preset: await fails('construction_run', { preset: 'no-such-preset', basis: 'na', options: null, book: null }),
                basis: await fails('construction_run', { preset: 'sharp', basis: 'vulgate', options: null, book: null }),
              };
              await resetLayout();
              return { errors, ...res };
            `);
            ctx.check('unknown presets and text bases are refused', r.preset && r.basis, r);
            ctx.check('no window error, failed IPC call or panic before the refusals', r.errors.length === 0, r.errors);
          },
        },
      ],
    },
  ],
};
