/**
 * Open-data study views: Bible atlas, Gospel synopsis, topical concordance (Nave) and the OT
 * quotations in the NT, as a reader uses them next to the Bible. English UI (the flows start from
 * it); the steps match classes, data and aria attributes and compare with the IPC commands.
 *
 *  - atlas: Matthew 2:1 in group A lists the places of `atlas_places_at` and marks them on the map;
 *    a place shows the verses of `atlas_place`, one of them moves group A; the search finds a
 *    Bible and a Socinian place (its note card), a nonsense search has no entries; the layer
 *    switches hide the markers; a passage outside the canon is refused, an unknown place is none.
 *  - synopsis: Matthew 3:13 selects its Robertson section (one row per `harmony_sections`
 *    section), the parallel columns with marked words; "Mark differences" off removes the marks;
 *    the filter and the Christology switch narrow the list; the Kings harmony lists Crockett's
 *    sections; an unknown harmony is refused.
 *  - topical: John 3:16 lists its topics (`nave_topics_at`); a search lists `nave_search`'s
 *    topics, a topic shows its references grouped, a reference moves group A; no hits say so; an
 *    over-long search and a passage outside the canon are refused.
 *  - quotes: Matthew 2:6 lists the quotations of Matthew 2 and selects the one on its verse,
 *    three columns (Hebrew, LXX, NT) with the verdict; the translations switch shows the
 *    translations; another row selects its quotation; a passage outside the canon is refused.
 *
 * Only references, place names, topic names, ids and counts reach the runner.
 */
const PRE = `
  const q = await qa();
  const panelOf = (kind) => q.panels().find((x) => x.kind === kind);
  const el = (kind) => { const p = panelOf(kind); return p ? q.element(p.id) : null; };
  const params = (kind) => panelOf(kind)?.params ?? {};
  const fails = async (cmd, args) => { try { await invoke(cmd, args); return false; } catch { return true; } };
  const canonOf = (p) => p.book * 1000000 + p.chapter * 1000 + (p.verse ?? 0);
`;

export default {
  area: 'openviews',
  covers: { panels: ['atlas', 'synopsis', 'topical', 'quotes'], mcp: [] },
  shallow: [],
  flows: [
    {
      name: 'atlas: places of a passage, place verses, search, layers',
      steps: [
        {
          name: 'the places of Matthew 2:1',
          async run(ctx) {
            const r = await ctx.page(`
              await resetLayout({ book: 40, chapter: 2, verse: 1 });
              ${PRE}
              window.__qaAtlasSeq = await logSeq();
              q.open('atlas', {}, { reuse: true });
              const hits = await invoke('atlas_places_at', { canonFrom: 40002001, canonTo: 40002001 });
              const card = await waitFor(() => [...(el('atlas')?.querySelectorAll('.ov-side .ov-card') ?? [])].find((c) => /^Places in /.test(c.querySelector('.ov-card-title')?.textContent ?? '')), 20000, 'places card');
              await waitFor(() => card.querySelectorAll('.ov-list .ov-row').length === hits.length, 10000, 'place rows').catch(() => null);
              // The map data loads on its own, after the list on a busy machine.
              const placed = hits.filter((h) => h.lon != null && h.lat != null).length;
              await waitFor(() => el('atlas').querySelectorAll('circle.atlas-place.hit').length === placed, 15000, 'places on the map').catch(() => null);
              return {
                hits: hits.length, names: hits.map((h) => h.name),
                rows: [...card.querySelectorAll('.ov-list .ov-row .ov-row-main')].map((x) => x.textContent.trim()),
                title: card.querySelector('.ov-card-title').textContent.trim(),
                marked: el('atlas').querySelectorAll('circle.atlas-place.hit').length,
                withCoords: placed,
              };
            `);
            ctx.check('Matthew 2:1 has places', r.hits > 0, r);
            ctx.check('the card lists the places of atlas_places_at', /Matt 2:1/.test(r.title) && JSON.stringify(r.rows) === JSON.stringify(r.names), r);
            ctx.check('the map marks the places that have a position', r.marked === r.withCoords, r);
          },
        },
        {
          name: 'a place lists its verses, a verse moves the group',
          async run(ctx) {
            const r = await ctx.page(`
              ${PRE}
              const root = el('atlas');
              const card = [...root.querySelectorAll('.ov-side .ov-card')].find((c) => /^Places in /.test(c.querySelector('.ov-card-title')?.textContent ?? ''));
              const hits = await invoke('atlas_places_at', { canonFrom: 40002001, canonTo: 40002001 });
              click(card.querySelector('.ov-list .ov-row'));
              await waitFor(() => params('atlas').place === hits[0].id, 5000, 'place chosen');
              const detail = await invoke('atlas_place', { id: hits[0].id });
              const title = await waitFor(() => [...root.querySelectorAll('.ov-side .ov-card .ov-card-title')].find((h) => h.textContent.trim() === detail.name), 10000, 'detail card').catch(() => null);
              const box = title?.closest('.ov-card');
              const refs = box ? box.querySelectorAll('.ov-refs .ov-ref').length : 0;
              const first = box?.querySelector('.ov-refs .ov-ref');
              if (first) click(first);
              const moved = await waitFor(() => canonOf(q.passage('A')) === detail.canonIds[0], 5000, 'group A at the verse').then(() => true).catch(() => false);
              return { place: params('atlas').place, id: hits[0].id, title: !!title, refs, want: Math.min(80, detail.canonIds.length), moved };
            `);
            ctx.check('a click on a place chooses it', r.place === r.id, r);
            ctx.check('the place lists the verses of atlas_place', r.title && r.refs === r.want && r.refs > 0, r);
            ctx.check('a verse of the place moves group A', r.moved, r);
          },
        },
        {
          name: 'search and layers',
          async run(ctx) {
            const r = await ctx.page(`
              ${PRE}
              const root = el('atlas');
              const search = root.querySelector('.ov-search');
              setValue(search, 'Bethlehem');
              const bible = await waitFor(() => [...root.querySelectorAll('.ov-side .ov-list .ov-row')].find((b) => b.querySelector('.atlas-dot.bible') && /Bethlehem/.test(b.textContent)), 5000, 'Bethlehem').then(() => true).catch(() => false);
              const soc = await invoke('atlas_socinian', { lang: 'en' });
              setValue(search, soc[0]?.name ?? 'Rak');
              const row = await waitFor(() => [...root.querySelectorAll('.ov-side .ov-list .ov-row')].find((b) => b.querySelector('.atlas-dot.socinian')), 5000, 'Socinian place').catch(() => null);
              if (row) click(row);
              const chosen = await waitFor(() => params('atlas').socinian === soc[0]?.id, 5000, 'Socinian place chosen').then(() => true).catch(() => false);
              setValue(search, 'zzqxzzqx');
              const none = await waitFor(() => /No entries\\./.test(root.querySelector('.ov-side')?.textContent ?? ''), 5000, 'no entries').then(() => true).catch(() => false);
              setValue(search, '');
              const note = await waitFor(() => [...root.querySelectorAll('.ov-side .ov-card')].find((c) => c.querySelector('.ov-card-title')?.textContent.trim() === soc[0]?.name && c.querySelector('.ov-note')), 5000, 'Socinian card').then(() => true).catch(() => false);
              const before = { soc: root.querySelectorAll('rect.atlas-socinian').length, bible: root.querySelectorAll('circle.atlas-place').length };
              const [bibleBox, socBox] = root.querySelectorAll('.ov-toolbar .ov-check input');
              click(socBox);
              await waitFor(() => params('atlas').socinianLayer === false, 5000, 'layer off');
              click(bibleBox);
              await waitFor(() => params('atlas').bible === false, 5000, 'Bible layer off');
              await sleep(200);
              const after = { soc: root.querySelectorAll('rect.atlas-socinian').length, bible: root.querySelectorAll('circle.atlas-place').length };
              click(socBox);
              click(bibleBox);
              return { bible, socinian: soc.length, chosen, none, note, before, after };
            `);
            ctx.check('the search finds a Bible place', r.bible, r);
            ctx.check('the search finds a Socinian place and shows its note', r.socinian > 0 && r.chosen && r.note, r);
            ctx.check('a search without hits says so', r.none, r);
            ctx.check('the layer switches hide the markers', r.before.soc > 0 && r.before.bible > 0 && r.after.soc === 0 && r.after.bible === 0, r);
          },
        },
        {
          name: 'refused input',
          async run(ctx) {
            const r = await ctx.page(`
              ${PRE}
              const errors = await logErrors(window.__qaAtlasSeq ?? 0);
              const res = {
                outside: await fails('atlas_places_at', { canonFrom: 67001001, canonTo: 67001002 }),
                below: await fails('atlas_places_at', { canonFrom: 999, canonTo: 1000 }),
                unknown: await invoke('atlas_place', { id: 'no-such-place' }).then((x) => x === null, () => true),
              };
              await resetLayout();
              return { errors, ...res };
            `);
            ctx.check('a passage outside the canon is refused', r.outside && r.below, r);
            ctx.check('an unknown place is none', r.unknown, r);
            ctx.check('no window error, failed IPC call or panic before the refusals', r.errors.length === 0, r.errors);
          },
        },
      ],
    },
    {
      name: 'synopsis: sections, parallel columns, marks, filters',
      steps: [
        {
          name: 'Matthew 3:13 selects its section',
          async run(ctx) {
            const r = await ctx.page(`
              await resetLayout({ book: 40, chapter: 3, verse: 13 });
              ${PRE}
              window.__qaSynSeq = await logSeq();
              q.open('synopsis', { version: 'KJV' }, { reuse: true });
              const sections = await invoke('harmony_sections', { harmony: 'robertson-harmony' });
              const root = await waitFor(() => el('synopsis')?.querySelectorAll('.ov-nav .ov-row').length === sections.length && el('synopsis'), 20000, 'section rows');
              const hit = sections.find((s) => s.refs.some((x) => x.from <= 40003013 && 40003013 <= x.to));
              await waitFor(() => typeof params('synopsis').section === 'number', 10000, 'section chosen');
              const cols = await waitFor(() => { const c = root.querySelectorAll('.ov-detail .ov-column'); return c.length >= 2 && [...c].filter((x) => x.querySelector('.ov-verse')).length >= 2 && c; }, 20000, 'column texts');
              await settle(5000);
              return {
                n: sections.length,
                section: params('synopsis').section,
                expected: hit ? hit.id : null,
                active: root.querySelector('.ov-nav .ov-row.active .ov-row-no')?.textContent.trim(),
                title: root.querySelector('.ov-detail .ov-title')?.textContent.trim().split(' · ')[0],
                cols: cols.length,
                verses: root.querySelectorAll('.ov-detail .ov-verse').length,
                marks: root.querySelectorAll('.ov-detail mark.ov-diff').length,
              };
            `);
            ctx.check('one row per section of harmony_sections', r.n > 100, { n: r.n });
            ctx.check('the verse selects a section and shows it', typeof r.section === 'number' && r.section === r.expected && /^Section \d+/.test(r.title ?? ''), r);
            ctx.check('the parallels stand side by side with their verses', r.cols >= 2 && r.verses > 0, r);
            ctx.check('words found in no other column are marked', r.marks > 0, r);
          },
        },
        {
          name: 'marks, filter, Christology, Kings harmony',
          async run(ctx) {
            const r = await ctx.page(`
              ${PRE}
              const root = el('synopsis');
              const rows = () => root.querySelectorAll('.ov-nav .ov-row').length;
              const all = rows();
              const [marksBox, christBox] = root.querySelectorAll('.ov-toolbar .ov-check input');
              click(marksBox);
              const unmarked = await waitFor(() => params('synopsis').marks === false && root.querySelectorAll('mark.ov-diff').length === 0, 5000, 'marks off').then(() => true).catch(() => false);
              click(marksBox);
              const filter = root.querySelector('.ov-nav .ov-search');
              setValue(filter, 'zzqxzzqx');
              const none = await waitFor(() => rows() === 0, 5000, 'filtered').then(() => true).catch(() => false);
              setValue(filter, '');
              await waitFor(() => rows() === all, 5000, 'filter cleared');
              click(christBox);
              const christ = await waitFor(() => { const n = rows(); return params('synopsis').christology === true && n > 0 && n < all && n; }, 5000, 'Christology').catch(() => null);
              const starred = root.querySelectorAll('.ov-nav .ov-row .ov-star').length;
              click(christBox);
              const kings = await invoke('harmony_sections', { harmony: 'crockett-harmony' });
              const btn = [...root.querySelectorAll('.ov-segmented button')].find((b) => /Kings/.test(b.textContent));
              click(btn);
              const k = await waitFor(() => params('synopsis').harmony === 'crockett-harmony' && rows() === kings.length && rows(), 15000, 'Kings sections').catch(() => null);
              return { all, unmarked, none, christ, starred, kings: kings.length, k, pressed: btn?.getAttribute('aria-pressed') };
            `);
            ctx.check('"Mark differences" off removes the marks', r.unmarked, r);
            ctx.check('the filter narrows the list, a nonsense filter empties it', r.none, r);
            ctx.check('the Christology switch lists only the marked sections', r.christ !== null && r.christ === r.starred, r);
            ctx.check('the Kings harmony lists Crockett’s sections', r.kings > 100 && r.k === r.kings && r.pressed === 'true', r);
          },
        },
        {
          name: 'refused input',
          async run(ctx) {
            const r = await ctx.page(`
              ${PRE}
              const errors = await logErrors(window.__qaSynSeq ?? 0);
              const bad = await fails('harmony_sections', { harmony: 'no-such-harmony' });
              const sql = await fails('harmony_sections', { harmony: "robertson-harmony' OR 1=1 --" });
              await resetLayout();
              return { errors, bad, sql };
            `);
            ctx.check('an unknown harmony is refused', r.bad && r.sql, r);
            ctx.check('no window error, failed IPC call or panic before the refusals', r.errors.length === 0, r.errors);
          },
        },
      ],
    },
    {
      name: 'topical concordance: topics of a verse, search, references',
      steps: [
        {
          name: 'topics of John 3:16 and a search',
          async run(ctx) {
            const r = await ctx.page(`
              await resetLayout({ book: 43, chapter: 3, verse: 16 });
              ${PRE}
              window.__qaNaveSeq = await logSeq();
              q.open('topical', {}, { reuse: true });
              const at = await invoke('nave_topics_at', { canonFrom: 43003016, canonTo: 43003016 });
              const root = await waitFor(() => el('topical')?.querySelectorAll('.ov-nav .ov-row').length === at.length && at.length > 0 && el('topical'), 15000, 'topics of the verse');
              const heading = root.querySelector('.ov-nav .ov-part')?.textContent.trim();
              const found = await invoke('nave_search', { query: 'Faith', limit: 50 });
              setValue(root.querySelector('.ov-nav .ov-search'), 'Faith');
              await waitFor(() => { const names = [...root.querySelectorAll('.ov-nav .ov-row .ov-row-main')].map((x) => x.textContent.trim()); return JSON.stringify(names) === JSON.stringify(found.map((h) => h.topic)); }, 10000, 'search hits');
              return { at: at.length, heading, found: found.length, rows: root.querySelectorAll('.ov-nav .ov-row').length };
            `);
            ctx.check('John 3:16 lists the topics of nave_topics_at', r.at > 0 && /^Topics of John 3:16/.test(r.heading ?? ''), r);
            ctx.check('a search lists the topics of nave_search', r.found > 0 && r.rows === r.found, r);
          },
        },
        {
          name: 'a topic and its references',
          async run(ctx) {
            const r = await ctx.page(`
              ${PRE}
              const root = el('topical');
              const found = await invoke('nave_search', { query: 'Faith', limit: 50 });
              click(root.querySelector('.ov-nav .ov-row'));
              await waitFor(() => params('topical').topic === found[0].id, 5000, 'topic chosen');
              const topic = await invoke('nave_topic', { id: found[0].id, uiLang: 'en' });
              const want = topic.groups.reduce((n, g) => n + g.refs.length, 0);
              await waitFor(() => root.querySelector('.ov-detail .ov-title')?.textContent.trim() === topic.topic && root.querySelectorAll('.ov-detail .ov-refs .ov-ref').length === want, 10000, 'topic shown');
              const first = topic.groups.find((g) => g.refs.length > 0)?.refs[0];
              click(root.querySelector('.ov-detail .ov-refs .ov-ref'));
              const moved = await waitFor(() => first && canonOf(q.passage('A')) === first[0], 5000, 'group A moved').then(() => true).catch(() => false);
              setValue(root.querySelector('.ov-nav .ov-search'), 'zzqxzzqx');
              const none = await waitFor(() => /No entries\\./.test(root.querySelector('.ov-nav')?.textContent ?? ''), 5000, 'no hits').then(() => true).catch(() => false);
              return { refs: root.querySelectorAll('.ov-detail .ov-refs .ov-ref').length, want, groups: root.querySelectorAll('.ov-detail .ov-group').length, wantGroups: topic.groups.length, moved, none };
            `);
            ctx.check('a topic shows its references grouped as nave_topic has them', r.want > 0 && r.refs === r.want && r.groups === r.wantGroups, r);
            ctx.check('a reference moves group A', r.moved, r);
            ctx.check('a search without hits says so', r.none, r);
          },
        },
        {
          name: 'refused input',
          async run(ctx) {
            const r = await ctx.page(`
              ${PRE}
              const errors = await logErrors(window.__qaNaveSeq ?? 0);
              const res = {
                long: await fails('nave_search', { query: 'x'.repeat(101), limit: 10 }),
                outside: await fails('nave_topics_at', { canonFrom: 67001001, canonTo: 67001001 }),
                unknown: await invoke('nave_topic', { id: -1, uiLang: 'en' }).then((x) => x === null, () => true),
              };
              await resetLayout();
              return { errors, ...res };
            `);
            ctx.check('an over-long search and a passage outside the canon are refused', r.long && r.outside, r);
            ctx.check('an unknown topic is none', r.unknown, r);
            ctx.check('no window error, failed IPC call or panic before the refusals', r.errors.length === 0, r.errors);
          },
        },
      ],
    },
    {
      name: 'OT quotations: the quotations of a chapter, columns, translations',
      steps: [
        {
          name: 'Matthew 2:6 selects its quotation',
          async run(ctx) {
            const r = await ctx.page(`
              await resetLayout({ book: 40, chapter: 2, verse: 6 });
              ${PRE}
              window.__qaQuotesSeq = await logSeq();
              q.open('quotes', {}, { reuse: true });
              const all = await invoke('ot_quotes', { canonFrom: null, canonTo: null });
              const touches = (x, a, b) => [...x.ntRefs, ...x.otRefs].some(([f, t]) => f <= b && t >= a);
              const chapter = all.filter((x) => touches(x, 40002000, 40002999));
              const verse = all.find((x) => touches(x, 40002006, 40002006));
              const root = await waitFor(() => el('quotes')?.querySelectorAll('.ov-nav .ov-row').length === chapter.length && el('quotes'), 15000, 'quotations of the chapter');
              await waitFor(() => params('quotes').quote === verse?.id, 10000, 'quotation of the verse').catch(() => null);
              const cols = await waitFor(() => root.querySelectorAll('.ov-detail .ov-column').length === 3 && root.querySelectorAll('.ov-detail .ov-column .ov-verse').length > 0, 20000, 'columns').then(() => true).catch(() => false);
              return {
                all: all.length, chapter: chapter.length, part: root.querySelector('.ov-nav .ov-part')?.textContent.trim(),
                chosen: params('quotes').quote, verse: verse?.id ?? null, cols,
                verdict: !!root.querySelector('.ov-detail .ov-verdict'),
                title: /←/.test(root.querySelector('.ov-detail .ov-title')?.textContent ?? ''),
              };
            `);
            ctx.check('the quotations of Matthew 2 are listed', r.all > 100 && r.chapter > 0 && /^Quotations in /.test(r.part ?? ''), r);
            ctx.check('the verse selects its quotation', r.verse !== null && r.chosen === r.verse && r.title, r);
            ctx.check('Hebrew, LXX and NT stand side by side with the verdict', r.cols && r.verdict, r);
          },
        },
        {
          name: 'translations and another quotation',
          async run(ctx) {
            const r = await ctx.page(`
              ${PRE}
              const root = el('quotes');
              const [, transBox] = root.querySelectorAll('.ov-toolbar .ov-check input');
              click(transBox);
              const trans = await waitFor(() => params('quotes').translations === true && !root.querySelector('.ov-detail .ov-verdict') && [...root.querySelectorAll('.ov-column-head .muted')].some((x) => x.textContent.trim() === 'M_LXXE'), 10000, 'translations').then(() => true).catch(() => false);
              click(transBox);
              const before = params('quotes').quote;
              const other = [...root.querySelectorAll('.ov-nav .ov-row')].find((b) => !b.classList.contains('active'));
              if (other) click(other);
              const changed = other ? await waitFor(() => params('quotes').quote !== before, 5000, 'other quotation').then(() => true).catch(() => false) : null;
              return { trans, rows: root.querySelectorAll('.ov-nav .ov-row').length, changed };
            `);
            ctx.check('the translations switch shows the translations without a verdict', r.trans, r);
            ctx.check('another row selects its quotation', r.rows < 2 || r.changed === true, r);
          },
        },
        {
          name: 'refused input',
          async run(ctx) {
            const r = await ctx.page(`
              ${PRE}
              const errors = await logErrors(window.__qaQuotesSeq ?? 0);
              const outside = await fails('ot_quotes', { canonFrom: 67001001, canonTo: 67001002 });
              await resetLayout();
              return { errors, outside };
            `);
            ctx.check('a passage outside the canon is refused', r.outside, r);
            ctx.check('no window error, failed IPC call or panic before the refusals', r.errors.length === 0, r.errors);
          },
        },
      ],
    },
  ],
};
