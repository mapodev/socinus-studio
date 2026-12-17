/**
 * Task starts with checklists (FEATURES L05) from the start page.
 *
 *  - sermon from the start page: "Prepare a sermon" with "John 3:16" lays out reader, sermon
 *    editor, cross-references and word study, moves group A to John 3:16 and shows the checklist
 *    with "Sermon text opened" ticked and the other steps open.
 *  - checklist ticks: looking at the cross-references ticks their step by itself; a step ticked
 *    by hand stays ticked; the count follows (3 of 4).
 *  - doctrine from the start page: "Research a doctrine or dispute" with "Trinity" replaces the
 *    layout with search (on "Trinity"), dossiers and notes and the checklist with the new task,
 *    "Topic searched" ticked; a passage that is none is refused with a message first.
 *  - fold and close: the checklist folds to its title line and closes for good with ×; the
 *    layout stays.
 */

/** Page snippet: opens the start page and starts task `id` with `input`; returns the panels. */
const START = (id, input) => `
  const q = await qa();
  const home = q.open('home', {}, { reuse: true });
  const el = await waitFor(() => { const e = q.element(home); return e?.querySelector('.home-task[data-task="${id}"]') && e; }, 10000, 'task starts on the start page');
  click(el.querySelector('.home-task[data-task="${id}"]'));
  const form = await waitFor(() => el.querySelector('form.home-task-form[data-task="${id}"]'), 5000, 'task form');
  const field = form.querySelector('input');
  if (field) setValue(field, ${JSON.stringify(input)});
  click(form.querySelector('button[type="submit"]'));
`;

const CHECKLIST = `
  const list = () => document.querySelector('.task-checklist');
  const ticked = (step) => !!list()?.querySelector('li.task-step[data-step="' + step + '"] input')?.checked;
  const steps = () => [...(list()?.querySelectorAll('li.task-step') ?? [])].map((li) => li.dataset.step + ':' + (li.querySelector('input').checked ? 1 : 0));
`;

export default {
  area: 'tasks',
  covers: { panels: ['home'], mcp: [] },
  shallow: [],
  flows: [
    {
      name: 'start tasks, tick their checklists',
      steps: [
        {
          name: 'sermon from the start page',
          async run(ctx) {
            const r = await ctx.page(`
              await resetLayout();
              ${START('sermon', 'John 3:16')}
              await waitFor(() => q.panels().some((p) => p.kind === 'sermon'), 10000, 'sermon layout');
              ${CHECKLIST}
              await waitFor(list, 5000, 'checklist').catch(() => null);
              await settle();
              return {
                kinds: q.panels().map((p) => p.kind),
                active: q.panels().find((p) => p.active)?.kind,
                passage: q.passage('A'),
                title: list()?.querySelector('.task-checklist-title')?.textContent ?? '',
                steps: steps(),
              };
            `, 30000);
            ctx.check('the sermon layout has reader, sermon editor, cross-references and word study', JSON.stringify(r.kinds) === JSON.stringify(['reader', 'sermon', 'crossrefs', 'wordstudy']), r);
            ctx.check('the reader is in front', r.active === 'reader', r);
            ctx.check('group A is on John 3:16', r.passage.book === 43 && r.passage.chapter === 3 && r.passage.verse === 16, r);
            ctx.check('the checklist names the task and its passage', /Prepare a sermon/.test(r.title) && /John 3:16/.test(r.title), r);
            ctx.check('"Sermon text opened" is ticked, the other steps are open', JSON.stringify(r.steps) === JSON.stringify(['passage:1', 'crossrefs:0', 'word:0', 'outline:0']), r);
          },
        },
        {
          name: 'checklist ticks',
          async run(ctx) {
            const r = await ctx.page(`
              const q = await qa();
              ${CHECKLIST}
              q.activate(q.panels().find((p) => p.kind === 'crossrefs').id);
              const auto = await waitFor(() => ticked('crossrefs'), 5000, 'cross-references ticked').then(() => true).catch(() => false);
              click(list().querySelector('li.task-step[data-step="outline"] input'));
              const manual = await waitFor(() => ticked('outline'), 5000, 'outline ticked').then(() => true).catch(() => false);
              q.activate(q.panels().find((p) => p.kind === 'reader').id);
              await settle();
              return { auto, manual, steps: steps(), progress: list()?.querySelector('.task-checklist-progress')?.textContent ?? '' };
            `);
            ctx.check('looking at the cross-references ticks their step by itself', r.auto === true, r);
            ctx.check('a step ticked by hand is ticked', r.manual === true, r);
            ctx.check('ticks stay and the count follows', JSON.stringify(r.steps) === JSON.stringify(['passage:1', 'crossrefs:1', 'word:0', 'outline:1']) && r.progress === '3 of 4', r);
          },
        },
        {
          name: 'doctrine from the start page',
          async run(ctx) {
            const r = await ctx.page(`
              ${START('doctrine', 'x')}
              const refused = await waitFor(() => el.querySelector('.home-task-error'), 5000, 'input refused').then((e) => e.textContent).catch(() => '');
              const form2 = el.querySelector('form.home-task-form');
              setValue(form2.querySelector('input'), 'Trinity');
              click(form2.querySelector('button[type="submit"]'));
              await waitFor(() => q.panels().some((p) => p.kind === 'dossier'), 10000, 'doctrine layout');
              ${CHECKLIST}
              await waitFor(() => /doctrine/.test(list()?.querySelector('.task-checklist-title')?.textContent ?? ''), 5000, 'new checklist').catch(() => null);
              await settle();
              return {
                refused,
                kinds: q.panels().map((p) => p.kind),
                query: q.panels().find((p) => p.kind === 'search')?.params.query,
                title: list()?.querySelector('.task-checklist-title')?.textContent ?? '',
                steps: steps(),
              };
            `, 30000);
            ctx.check('a topic too short is refused with a message', /topic/.test(r.refused), r);
            ctx.check('the doctrine layout has search, dossiers and notes', JSON.stringify(r.kinds) === JSON.stringify(['search', 'dossier', 'notes']), r);
            ctx.check('the search is on the topic', r.query === 'Trinity', r);
            ctx.check('the checklist is the new task', /Research a doctrine or dispute/.test(r.title) && /Trinity/.test(r.title), r);
            ctx.check('"Topic searched" is ticked, the other steps are open', JSON.stringify(r.steps) === JSON.stringify(['search:1', 'dossier:0', 'source:0', 'note:0']), r);
          },
        },
        {
          name: 'fold and close',
          async run(ctx) {
            const r = await ctx.page(`
              const q = await qa();
              ${CHECKLIST}
              click(list().querySelector('button[aria-label="Fold checklist"]'));
              await settle(3000);
              const folded = list()?.querySelectorAll('li.task-step').length ?? -1;
              click(list().querySelector('button[aria-label="Close checklist"]'));
              const closed = await waitFor(() => !list(), 5000, 'checklist closed').then(() => true).catch(() => false);
              const kinds = q.panels().map((p) => p.kind);
              await resetLayout();
              return { folded, closed, kinds };
            `);
            ctx.check('folding hides the steps', r.folded === 0, r);
            ctx.check('× closes the checklist', r.closed === true, r);
            ctx.check('the layout stays', r.kinds.includes('dossier'), r);
          },
        },
      ],
    },
  ],
};
