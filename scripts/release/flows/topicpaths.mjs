/**
 * Own topic paths (feature A7) in the topics panel.
 *
 *  - list: the topics panel lists the user's own paths below the curated ones.
 *  - add a station: typing "John 3:16" (English) or "Joh 3,16" (German UI) in the add form of an own
 *    path stores a Bible station; the page shows it.
 *  - walk: "Walk the path" shows station 1 with the progress ("1 of n", progress bar) and moves link
 *    group A to its passage; Next moves to station 2 and the link group along; Finish ends the walk.
 *  - duplicate: a curated path ("trinity") duplicated to edit is stored with origin, its passages and
 *    the located work passages (references only: slug, language, block id); the panel opens it.
 *  - reorder and undo: moving a station down changes the stored order; Edit › Undo restores it; a
 *    removed station comes back with Undo as well.
 *  - palette action: "Add Current Location to Topic Path…" with a reader active hands its passage to
 *    the topics panel; choosing the path adds it.
 *  - refused: SQL-like or smuggled text fields, unknown kinds, passages outside the canon, too many
 *    stations; nothing is stored.
 *
 * Only references and the flow's own titles reach the runner — never work text.
 */
const TITLE = 'QA topic path';

const PRE = `
  const q = await qa();
  const el = () => { const p = q.panels().find((x) => x.kind === 'topics'); return p ? q.element(p.id) : null; };
  const panel = () => q.panels().find((x) => x.kind === 'topics');
  const stored = async () => (await invoke('topicpath_list')).find((p) => p.title === ${JSON.stringify(TITLE)}) ?? null;
  const full = async (id) => invoke('topicpath_get', { id });
  const undo = () => appUndo();
  const S = window.__qaTopic ?? (window.__qaTopic = {});
`;

export default {
  area: 'topicpaths',
  covers: { panels: ['topics'], mcp: [] },
  shallow: [],
  flows: [
    {
      name: 'own topic paths: build, walk, duplicate, undo',
      steps: [
        {
          name: 'an own path is listed',
          async run(ctx) {
            const r = await ctx.page(`
              const q0 = await qa();
              await resetLayout();
              window.__qaTopicSeq = await logSeq();
              for (const p of await invoke('topicpath_list')) if (p.title === ${JSON.stringify(TITLE)} || p.origin === 'trinity') await invoke('topicpath_delete', { id: p.id });
              const created = await invoke('topicpath_create', { input: { title: ${JSON.stringify(TITLE)}, intro: 'QA', stations: [{ kind: 'bible', range: [45008028, 45008028], comment: 'QA comment', question: 'QA question' }] } });
              ${PRE}
              S.id = created.id;
              q.open('topics', {}, { reuse: true });
              await waitFor(() => el()?.querySelector('.topic-own-list li[data-own="' + created.id + '"]'), 10000, 'own path listed');
              await settle();
              const curated = el().querySelectorAll('.topic-list:not(.topic-own-list) > li').length;
              return { id: created.id, stations: created.stations.length, curated, listed: !!el().querySelector('[data-own="' + created.id + '"]') };
            `);
            ctx.check('the path is stored with its station', r.id > 0 && r.stations === 1, r);
            ctx.check('the list shows the six curated paths and the own one', r.curated === 6 && r.listed, r);
          },
        },
        {
          name: 'add a Bible station in the form',
          async run(ctx) {
            const r = await ctx.page(`
              ${PRE}
              click(el().querySelector('.topic-own-list li[data-own="' + S.id + '"] button'));
              const form = await waitFor(() => el().querySelector('form.topic-add'), 10000, 'add form');
              const lang = q.settings().uiLang;
              setValue(form.querySelector('input'), lang === 'de' ? 'Joh 3,16' : lang === 'pl' ? 'J 3,16' : 'John 3:16');
              await sleep(100);
              click(form.querySelector('button[type="submit"]'));
              const p = await waitFor(async () => { const x = await full(S.id); return x.stations.length === 2 && x; }, 10000, 'stored station');
              await waitFor(() => el().querySelectorAll('.topic-own-station').length === 2, 10000, 'two stations shown');
              return { ranges: p.stations.map((s) => s.range), shown: el().querySelectorAll('.topic-own-station').length };
            `);
            ctx.check('the typed passage is stored as a Bible station', JSON.stringify(r.ranges) === JSON.stringify([[45008028, 45008028], [43003016, 43003016]]), r);
            ctx.check('the page shows both stations', r.shown === 2, r);
          },
        },
        {
          name: 'walk the path; the link group moves along',
          async run(ctx) {
            const r = await ctx.page(`
              ${PRE}
              click(el().querySelector('.topic-walk-start'));
              await waitFor(() => el().querySelector('.topic-walk[data-step="0"]'), 10000, 'walk at station 1');
              await sleep(300);
              const first = q.passage('A');
              const bar1 = el().querySelector('.topic-walk-bar').getAttribute('aria-valuenow');
              const text1 = el().querySelector('.topic-walk-progress-text').textContent;
              const question = !!el().querySelector('.topic-question-box');
              click(el().querySelector('.topic-walk-nav .topic-primary'));
              await waitFor(() => el().querySelector('.topic-walk[data-step="1"]'), 10000, 'walk at station 2');
              await sleep(300);
              const second = q.passage('A');
              const reader = q.panels().some((x) => x.kind === 'reader');
              click(el().querySelector('.topic-walk-nav .topic-primary'));
              await waitFor(() => !el().querySelector('.topic-walk'), 10000, 'walk finished');
              return { first, second, bar1, text1, question, reader, step: panel().params.step ?? null };
            `);
            ctx.check('station 1 moves the link group to Romans 8:28', r.first.book === 45 && r.first.chapter === 8 && r.first.verse === 28, r);
            ctx.check('the progress shows station 1 of 2', r.bar1 === '1' && /1\D+2/.test(r.text1), r);
            ctx.check('the question for reflection is shown', r.question, r);
            ctx.check('Next moves the link group to John 3:16 and a reader shows it', r.second.book === 43 && r.second.chapter === 3 && r.second.verse === 16 && r.reader, r);
            ctx.check('Finish ends the walk', r.step === null, r);
          },
        },
        {
          name: 'duplicate a curated path to edit',
          async run(ctx) {
            const r = await ctx.page(`
              ${PRE}
              q.updateParams(panel().id, { own: null, pathId: 'trinity', step: null });
              const dup = await waitFor(() => { const b = el()?.querySelector('.topic-duplicate'); return b && !b.disabled && b; }, 15000, 'duplicate button');
              click(dup);
              const copy = await waitFor(async () => (await invoke('topicpath_list')).find((p) => p.origin === 'trinity'), 10000, 'stored copy');
              const p = await full(copy.id);
              S.copy = copy.id;
              await waitFor(() => panel().params.own === copy.id, 10000, 'copy opened');
              const work = p.stations.filter((s) => s.kind === 'work');
              const keys = [...new Set(p.stations.flatMap((s) => Object.keys(s)))].sort();
              const workKeys = [...new Set(work.flatMap((s) => Object.keys(s.work)))].sort();
              return { stations: p.stations.length, bible: p.stations.filter((s) => s.kind === 'bible').length, work: work.length, keys, workKeys };
            `);
            ctx.check('the copy has the passages and the located work passages', r.bible === 30 && r.work >= 1 && r.work <= 15, r);
            ctx.check('stations hold references and own text only', JSON.stringify(r.keys) === JSON.stringify(['comment', 'id', 'kind', 'question', 'range', 'target', 'title', 'work']) && JSON.stringify(r.workKeys) === JSON.stringify(['blockId', 'lang', 'workSlug']), r);
          },
        },
        {
          name: 'reorder and remove, both undone',
          async run(ctx) {
            const r = await ctx.page(`
              ${PRE}
              q.updateParams(panel().id, { own: S.id, pathId: null, step: null });
              await waitFor(() => el().querySelectorAll('.topic-own-station').length === 2, 10000, 'own path page');
              const before = (await full(S.id)).stations.map((s) => s.id);
              click(el().querySelector('.topic-own-station .topic-station-tools button:nth-child(2)'));
              const after = await waitFor(async () => { const x = (await full(S.id)).stations.map((s) => s.id); return x[0] !== before[0] && x; }, 10000, 'reordered');
              await undo();
              const undone = await waitFor(async () => { const x = (await full(S.id)).stations.map((s) => s.id); return x[0] === before[0] && x; }, 10000, 'order undone').catch(() => null);
              click(el().querySelector('.topic-own-station .topic-remove-station'));
              const removed = await waitFor(async () => (await full(S.id)).stations.length === 1, 10000, 'removed').catch(() => false);
              await undo();
              const back = await waitFor(async () => (await full(S.id)).stations.length === 2, 10000, 'removal undone').catch(() => false);
              return { before, after, undone, removed, back };
            `);
            ctx.check('moving down swaps the stored order', r.after && r.after[0] === r.before[1] && r.after[1] === r.before[0], r);
            ctx.check('Undo restores the order', JSON.stringify(r.undone) === JSON.stringify(r.before), r);
            ctx.check('a removed station comes back with Undo', r.removed === true && r.back === true, r);
          },
        },
        {
          name: 'the palette action adds the reader passage',
          async run(ctx) {
            const r = await ctx.page(`
              ${PRE}
              const ok = q.actions().includes('topicpath-add-here');
              q.setPassage('A', { book: 19, chapter: 23 });
              q.open('reader', {}, { reuse: true });
              const reader = await waitFor(() => q.panels().find((x) => x.kind === 'reader'), 10000, 'reader');
              q.activate(reader.id);
              await sleep(200);
              q.run('topicpath-add-here');
              const bar = await waitFor(() => el()?.querySelector('.topic-pending'), 10000, 'add bar');
              const select = bar.querySelector('select');
              await waitFor(() => [...select.options].some((o) => o.value === String(S.id)), 10000, 'own path offered');
              setValue(select, String(S.id));
              await sleep(100);
              click(bar.querySelector('.topic-primary'));
              const p = await waitFor(async () => { const x = await full(S.id); return x.stations.length === 3 && x; }, 10000, 'station added');
              // The bar closes once the stored station has come back to the panel (onDone after the IPC).
              const gone = await waitFor(() => !el()?.querySelector('.topic-pending'), 5000, 'bar closed').then(() => true).catch(() => false);
              return { ok, last: p.stations[2].range, gone };
            `);
            ctx.check('the action is registered', r.ok, r);
            ctx.check('the reader chapter (Psalm 23) is added as the last station', JSON.stringify(r.last) === JSON.stringify([19023000, 19023999]), r);
            ctx.check('the bar closes', r.gone, r);
          },
        },
        {
          name: 'invalid input is refused',
          async run(ctx) {
            const r = await ctx.page(`
              ${PRE}
              // the run so far (refused calls below are expected failures)
              const errors = await logErrors(window.__qaTopicSeq ?? 0);
              const fails = async (cmd, args) => { try { await invoke(cmd, args); return false; } catch { return true; } };
              const st = (s) => ({ input: { title: 'QA bad', stations: [s] } });
              const many = Array.from({ length: 201 }, () => ({ kind: 'bible', range: [43003016, 43003016] }));
              const res = {
                sql: await fails('topicpath_create', { input: { title: "x'); DROP TABLE topic_path; --", stations: [{ kind: 'sql', target: 'DROP TABLE topic_path' }] } }),
                smuggled: await fails('topicpath_create', st({ kind: 'work', work: { workSlug: 'x', lang: 'de', blockId: 1, text: 'Werktext' } })),
                canon: await fails('topicpath_create', st({ kind: 'bible', range: [67001001, 67001001] })),
                dossier: await fails('topicpath_create', st({ kind: 'dossier', target: '../../etc' })),
                note: await fails('topicpath_create', st({ kind: 'note', target: '999999999' })),
                many: await fails('topicpath_create', { input: { title: 'QA bad', stations: many } }),
                missing: await fails('topicpath_get', { id: 987654321 }),
                order: await fails('topicpath_reorder', { pathId: S.id, ids: [1, 2, 3] }),
              };
              res.none = !(await invoke('topicpath_list')).some((p) => p.title === 'QA bad');
              for (const id of [S.id, S.copy]) if (id) await invoke('topicpath_delete', { id });
              await resetLayout();
              res.errors = errors;
              return res;
            `);
            ctx.check('SQL-like input and unknown kinds are refused', r.sql, r);
            ctx.check('a smuggled text field is refused', r.smuggled, r);
            ctx.check('passages outside the canon, bad dossiers and missing notes are refused', r.canon && r.dossier && r.note, r);
            ctx.check('more than 200 stations are refused', r.many, r);
            ctx.check('unknown paths and incomplete orders are refused', r.missing && r.order, r);
            ctx.check('nothing invalid was stored', r.none, r);
            ctx.check('no window error, failed IPC call or panic before the refusals', r.errors.length === 0, r.errors);
          },
        },
      ],
    },
  ],
};
