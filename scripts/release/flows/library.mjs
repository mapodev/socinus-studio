/**
 * Library, persons & history, and the interpretation timeline: the panels that lead from the
 * catalogue and the movement's history into the works. English UI (the flows start from it); the
 * steps match classes, data and aria attributes and compare with the IPC commands and the bundled
 * history data (src/panels/persons/history.json).
 *
 *  - library: "All languages" counts every work of `list_works`; an author filter shows only that
 *    author's works under one heading; a card opens its work in the work panel; a search without
 *    hits says so; unknown works are refused.
 *  - persons: the list has every person of the history data; a person page shows the places and
 *    events, its works open in the work panel, a place chip opens the map with the people of that
 *    place; the timeline and map tabs list every event and place; an unknown person falls back to
 *    the list.
 *  - timeline: John 1:1 shows the bands of `verse_timeline` (Church Fathers, Socinian voices,
 *    dossiers); a voice opens its work at the block; the band follows group A; a verse outside the
 *    canon has empty bands.
 *
 * Only ids, references, person/place ids and counts reach the runner (no work text, no excerpt).
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HISTORY = JSON.parse(readFileSync(join(dirname(fileURLToPath(import.meta.url)), '../../../src/panels/persons/history.json'), 'utf8'));

const PRE = `
  const q = await qa();
  const panelOf = (kind) => q.panels().find((x) => x.kind === kind);
  const el = (kind) => { const p = panelOf(kind); return p ? q.element(p.id) : null; };
  const params = (kind) => panelOf(kind)?.params ?? {};
  const fails = async (cmd, args) => { try { await invoke(cmd, args); return false; } catch { return true; } };
  const num = (s) => { const m = String(s ?? '').replace(/[,.\\u00a0\\u202f]/g, '').match(/\\d+/); return m ? Number(m[0]) : null; };
`;

const SOZZINI = HISTORY.persons.find((p) => p.id === 'sozzini');

export default {
  area: 'library',
  covers: { panels: ['library', 'persons', 'timeline'], mcp: [] },
  shallow: [],
  flows: [
    {
      name: 'library: catalogue, filters, open a work',
      steps: [
        {
          name: 'every work, one author',
          async run(ctx) {
            const r = await ctx.page(`
              await resetLayout();
              ${PRE}
              window.__qaLibSeq = await logSeq();
              q.open('library', {}, { reuse: true });
              const works = await invoke('list_works');
              const root = await waitFor(() => el('library')?.querySelector('.lib-filters') && el('library'), 15000, 'library');
              const [langSel, authorSel] = root.querySelectorAll('.lib-filters select');
              setValue(langSel, '');
              const all = await waitFor(() => num(root.querySelector('.lib-count')?.textContent) === works.length && works.length, 10000, 'all works').catch(() => num(root.querySelector('.lib-count')?.textContent));
              // The author with the most works.
              const by = new Map();
              for (const w of works) if (w.author) by.set(w.author, (by.get(w.author) ?? 0) + 1);
              const [author, n] = [...by.entries()].sort((a, b) => b[1] - a[1])[0];
              setValue(authorSel, author);
              await waitFor(() => num(root.querySelector('.lib-count')?.textContent) === n, 10000, 'author filter');
              const cards = await waitFor(() => root.querySelectorAll('.lib-card').length === n && root.querySelectorAll('.lib-card'), 10000, 'author cards').catch(() => root.querySelectorAll('.lib-card'));
              const ids = works.filter((w) => w.author === author).map((w) => w.id);
              return {
                works: works.length, all, n, cards: cards.length,
                headings: root.querySelectorAll('.lib-group .lib-author').length,
                heading: root.querySelector('.lib-group .lib-author-link')?.textContent.trim() === author,
                langs: [...langSel.options].map((o) => o.value).filter(Boolean),
                ids,
              };
            `);
            ctx.check('"All languages" counts every work of list_works', r.works >= 100 && r.all === r.works, { works: r.works, all: r.all });
            ctx.check('an author filter shows only that author’s works under one heading', r.n > 1 && r.cards === r.n && r.headings === 1 && r.heading, { n: r.n, cards: r.cards, headings: r.headings, heading: r.heading });
            ctx.check('the language filter offers the languages of the works', r.langs.includes('de') && r.langs.includes('en'), r.langs);
            ctx.shared.libraryAuthorWorks = r.ids;
          },
        },
        {
          name: 'a card opens its work, a search without hits',
          async run(ctx) {
            const r = await ctx.page(`
              ${PRE}
              const root = el('library');
              click(root.querySelector('.lib-card'));
              const work = await waitFor(() => panelOf('work')?.params.workId, 10000, 'work panel').catch(() => null);
              const shown = await waitFor(() => el('work')?.innerText.trim().length > 0, 15000, 'work shown').then(() => true).catch(() => false);
              q.activate(panelOf('library').id);
              setValue(root.querySelectorAll('.lib-filters select')[1], '');
              setValue(root.querySelector('.lib-filters input[type="search"]'), 'zzqxzzqx');
              const none = await waitFor(() => num(root.querySelector('.lib-count')?.textContent) === 0 && /No works found\\./.test(root.textContent), 5000, 'no works').then(() => true).catch(() => false);
              setValue(root.querySelector('.lib-filters input[type="search"]'), '');
              return { work, shown, none, crashed: !!el('work')?.querySelector('.panel-crashed') };
            `);
            ctx.check('a card opens its work in the work panel', ctx.shared.libraryAuthorWorks?.includes(r.work) && r.shown && !r.crashed, { work: r.work, shown: r.shown });
            ctx.check('a search without hits says so and counts 0', r.none, r);
          },
        },
        {
          name: 'refused input',
          async run(ctx) {
            const r = await ctx.page(`
              ${PRE}
              const errors = await logErrors(window.__qaLibSeq ?? 0);
              const res = {
                toc: await fails('get_work_toc', { workId: 987654321 }),
                section: await fails('get_work_section', { workId: 987654321, sectionId: null, blockId: null }),
              };
              await resetLayout();
              return { errors, ...res };
            `);
            ctx.check('unknown works are refused', r.toc && r.section, r);
            ctx.check('no window error, failed IPC call or panic before the refusals', r.errors.length === 0, r.errors);
          },
        },
      ],
    },
    {
      name: 'persons & history: people, places, timeline, map',
      steps: [
        {
          name: 'the list and a person page',
          async run(ctx) {
            const r = await ctx.page(`
              await resetLayout();
              ${PRE}
              window.__qaPersonsSeq = await logSeq();
              q.open('persons', {}, { reuse: true });
              const root = await waitFor(() => el('persons')?.querySelector('.person-list') && el('persons'), 10000, 'person list');
              const list = [...root.querySelectorAll('.person-list button[data-person]')].map((b) => b.getAttribute('data-person'));
              click(root.querySelector('.person-list button[data-person="sozzini"]'));
              const page = await waitFor(() => root.querySelector('article.person-page[data-person="sozzini"]'), 5000, 'person page');
              const works = await waitFor(() => page.querySelectorAll('.person-works li').length > 0 && page.querySelectorAll('.person-works li').length, 15000, 'works of the person').catch(() => 0);
              const placeChips = page.querySelector('svg.history-map')?.closest('section')?.querySelector(':scope > .person-chips');
              return {
                list,
                param: params('persons').personId,
                places: placeChips ? placeChips.querySelectorAll('.person-chip').length : 0,
                events: page.querySelectorAll('.history-events > li').length,
                works,
                dates: page.querySelectorAll('.person-dates dd').length,
              };
            `);
            const events = HISTORY.timeline.filter((e) => e.persons.includes('sozzini')).length;
            ctx.check('the list has every person of the history data', JSON.stringify(r.list) === JSON.stringify(HISTORY.persons.map((p) => p.id)), r.list);
            ctx.check('a person page shows dates, places and events', r.param === 'sozzini' && r.dates === 2 && r.places === SOZZINI.places.length && r.events === events, { ...r, wantEvents: events });
            ctx.check('the person’s works in Studio are listed', r.works > 0, r.works);
          },
        },
        {
          name: 'a work and a place from the person page',
          async run(ctx) {
            const r = await ctx.page(`
              ${PRE}
              const root = el('persons');
              click(root.querySelector('.person-works li button'));
              const work = await waitFor(() => panelOf('work')?.params.workId, 10000, 'work panel').catch(() => null);
              q.activate(panelOf('persons').id);
              const page = await waitFor(() => root.querySelector('article.person-page'), 5000, 'person page');
              const rakow = page.querySelector('svg.history-map')?.closest('section')?.querySelectorAll(':scope > .person-chips .person-chip');
              const chip = [...(rakow ?? [])].find((b) => /Rak/.test(b.textContent)) ?? rakow?.[0];
              click(chip);
              const place = await waitFor(() => params('persons').view === 'map' && params('persons').placeId, 5000, 'map at the place').catch(() => null);
              const info = await waitFor(() => root.querySelector('.place-info'), 5000, 'place info').catch(() => null);
              return { work, place, people: info ? [...info.querySelectorAll(':scope > .person-chips .person-chip')].length : -1 };
            `);
            const at = HISTORY.persons.filter((p) => p.places.includes(r.place)).length;
            ctx.check('a work of the person opens in the work panel', typeof r.work === 'number', r);
            ctx.check('a place opens the map with the people of that place', SOZZINI.places.includes(r.place) && r.people === at, { ...r, want: at });
          },
        },
        {
          name: 'timeline and map tabs, unknown person',
          async run(ctx) {
            const r = await ctx.page(`
              ${PRE}
              const root = el('persons');
              q.updateParams(panelOf('persons').id, { personId: null, placeId: null, view: 'persons' });
              const tabs = await waitFor(() => root.querySelectorAll('.history-tabs [role="tab"]').length === 3 && [...root.querySelectorAll('.history-tabs [role="tab"]')], 5000, 'tabs');
              click(tabs[1]);
              const events = await waitFor(() => tabs[1].getAttribute('aria-selected') === 'true' && root.querySelectorAll('.history-events > li').length, 5000, 'timeline').catch(() => 0);
              click(tabs[2]);
              const places = await waitFor(() => tabs[2].getAttribute('aria-selected') === 'true' && root.querySelectorAll('svg.history-map g.map-place').length, 5000, 'map').catch(() => 0);
              const choose = /Choose a place on the map/.test(root.textContent);
              q.updateParams(panelOf('persons').id, { personId: 'no-such-person', view: 'persons' });
              const fallback = await waitFor(() => !root.querySelector('article.person-page') && root.querySelector('.person-list'), 5000, 'list again').then(() => true).catch(() => false);
              const errors = await logErrors(window.__qaPersonsSeq ?? 0);
              await resetLayout();
              return { events, places, choose, fallback, errors };
            `);
            ctx.check('the timeline tab lists every event', r.events === HISTORY.timeline.length, r);
            ctx.check('the map tab has every place and asks to choose one', r.places === HISTORY.places.length && r.choose, r);
            ctx.check('an unknown person falls back to the list', r.fallback, r);
            ctx.check('no window error, failed IPC call or panic', r.errors.length === 0, r.errors);
          },
        },
      ],
    },
    {
      name: 'interpretation timeline: bands of a verse, a voice opens its work',
      steps: [
        {
          name: 'the bands of John 1:1',
          async run(ctx) {
            const r = await ctx.page(`
              await resetLayout({ book: 43, chapter: 1, verse: 1 });
              ${PRE}
              window.__qaTlSeq = await logSeq();
              q.open('timeline', {}, { reuse: true });
              const root = await waitFor(() => el('timeline')?.querySelector('.tl-bands') && el('timeline'), 30000, 'bands');
              const d = await invoke('verse_timeline', { canonId: 43001001, uiLang: 'en' });
              await settle(5000);
              return {
                verse: root.querySelector('.tl-verse')?.textContent.trim(),
                bands: root.querySelectorAll('.tl-bands > .tl-band').length,
                voices: root.querySelectorAll('.tl-voices > li').length, wantVoices: d.voices.length, voicesTotal: d.voicesTotal,
                cites: root.querySelectorAll('.tl-cite').length, wantCites: d.fathers.length, fathersAvailable: d.fathersAvailable,
                dossiers: root.querySelectorAll('.tl-dossier').length, wantDossiers: d.dossiers.length,
              };
            `);
            ctx.check('the panel names John 1:1 and shows three bands', r.verse === 'John 1:1' && r.bands === 3, r);
            ctx.check('the Socinian voices of verse_timeline are listed', r.voicesTotal > 0 && r.voices === r.wantVoices, r);
            ctx.check('the Church Fathers and dossiers of verse_timeline are listed', r.cites === r.wantCites && r.dossiers === r.wantDossiers && (!r.fathersAvailable || r.cites > 0), r);
          },
        },
        {
          name: 'a voice opens its work, the band follows the group',
          async run(ctx) {
            const r = await ctx.page(`
              ${PRE}
              const root = el('timeline');
              const d = await invoke('verse_timeline', { canonId: 43001001, uiLang: 'en' });
              click(root.querySelector('.tl-voices .tl-voice'));
              const work = await waitFor(() => panelOf('work')?.params.workId != null && panelOf('work').params, 10000, 'work panel').catch(() => null);
              const ok = !!work && d.voices.some((v) => v.workId === work.workId && v.blockId === work.blockId);
              q.activate(panelOf('timeline').id);
              q.setPassage('A', { book: 45, chapter: 8, verse: 28 });
              const moved = await waitFor(() => root.querySelector('.tl-verse')?.textContent.trim() === 'Rom 8:28', 10000, 'Rom 8:28').then(() => true).catch(() => false);
              return { ok, moved };
            `);
            ctx.check('a voice opens its work at the cited block', r.ok, r);
            ctx.check('the timeline follows group A', r.moved, r);
          },
        },
        {
          name: 'a verse outside the canon',
          async run(ctx) {
            const r = await ctx.page(`
              ${PRE}
              const errors = await logErrors(window.__qaTlSeq ?? 0);
              const d = await invoke('verse_timeline', { canonId: 67001001, uiLang: 'en' }).catch(() => null);
              await resetLayout();
              return { errors, empty: d === null || (d.voicesTotal === 0 && d.fathersTotal === 0 && d.dossiers.length === 0) };
            `);
            ctx.check('a verse outside the canon has empty bands', r.empty, r);
            ctx.check('no window error, failed IPC call or panic', r.errors.length === 0, r.errors);
          },
        },
      ],
    },
  ],
};
