/**
 * Reading progress and coverage map (FEATURES A2) in the progress panel, as a reader uses it.
 * English UI (the flows start from it); the steps match classes, data and aria attributes and
 * compare with the stored readings (`reading_coverage`).
 *
 *  - mark: typing "Gen 1-3" and "Mark as read" stores one reading of each chapter; the grid shows
 *    them with counts and aria labels, the Old Testament total says 3 of 929.
 *  - grid: a click on John 3 opens it in the reader; in marking mode a click on Genesis 1 marks it
 *    unread, and Edit › Undo brings the reading back.
 *  - plan: ticking day 1 of "nt-90" with its chapters counts Matthew 1 as read (source plan);
 *    unticking removes it again.
 *  - automatic: with 10 seconds set in the panel, Psalm 117 open in the reader (short, its end in
 *    view) is marked automatically after ~10 s, once.
 *  - reset and refused: reset asks first, empties the progress, Undo brings it back; chapters
 *    outside the canon, more than the whole Bible in one action, a broken edition code, a broken
 *    time zone and too many plan days are refused and nothing is stored.
 *
 * Only references and counts reach the runner, never text.
 */
const PRE = `
  const q = await qa();
  const panel = () => q.panels().find((x) => x.kind === 'progress');
  const el = () => { const p = panel(); return p ? q.element(p.id) : null; };
  const cov = async (query = {}) => invoke('reading_coverage', { query: { from: null, to: null, version: null, tzOffsetMin: 0, ...query } });
  const count = async (book, chapter) => ((await cov()).chapters.find((c) => c.book === book && c.chapter === chapter) || { count: 0 }).count;
  const cell = (book, chapter) => el()?.querySelector('[data-book="' + book + '"] [data-chapter="' + chapter + '"]');
  const undo = () => appUndo();
  const openPanel = async () => {
    q.open('progress', {}, { reuse: true });
    return waitFor(() => el()?.querySelector('.progress-summary') && el(), 15000, 'progress panel');
  };
`;

export default {
  area: 'progress',
  covers: { panels: ['progress'], mcp: [] },
  shallow: [],
  flows: [
    {
      name: 'reading progress: mark, coverage map, plans, automatic marks, reset',
      steps: [
        {
          name: 'mark typed passages',
          async run(ctx) {
            const r = await ctx.page(`
              await resetLayout();
              ${PRE}
              window.__qaProgressSeq = await logSeq();
              await invoke('reading_reset');
              await openPanel();
              setValue(el().querySelector('.progress-passage'), 'Gen 1-3');
              await sleep(100);
              click(el().querySelector('.progress-mark'));
              await waitFor(async () => (await count(1, 3)) === 1, 10000, 'stored');
              const c = await cov();
              await waitFor(() => cell(1, 1)?.getAttribute('data-count') === '1', 10000, 'grid updated');
              return {
                chapters: c.chapters.map((x) => [x.book, x.chapter, x.count]),
                total: c.total,
                level: cell(1, 1).getAttribute('data-level'),
                label: cell(1, 1).getAttribute('aria-label'),
                unread: cell(1, 4).getAttribute('aria-label'),
                ot: el().querySelector('.progress-ot .progress-meter-value')?.textContent,
                status: el().querySelector('[role="status"]')?.textContent,
              };
            `);
            ctx.check('one reading of each chapter is stored', JSON.stringify(r.chapters) === JSON.stringify([[1, 1, 1], [1, 2, 1], [1, 3, 1]]) && r.total === 3, r);
            ctx.check('the grid shows them with level and label', r.level === '1' && /Genesis 1: read 1×/.test(r.label) && /Genesis 4: unread/.test(r.unread), r);
            ctx.check('the Old Testament total counts them', (r.ot ?? '').startsWith('3 of 929 chapters read'), r);
            ctx.check('the panel says what it did', (r.status ?? '').includes('marked as read'), r);
          },
        },
        {
          name: 'open a chapter, marking mode and undo',
          async run(ctx) {
            const r = await ctx.page(`
              ${PRE}
              q.setPassage('A', { book: 1, chapter: 1 });
              click(cell(43, 3));
              await waitFor(() => q.passage('A').book === 43 && q.passage('A').chapter === 3, 10000, 'reader at John 3');
              const reader = q.panels().some((p) => p.kind === 'reader');
              await openPanel();
              click(el().querySelector('.progress-markmode'));
              // Marking mode renders after the click (React flushes in a microtask); a grid click
              // before that would still open the chapter instead of marking it.
              const pressed = await waitFor(() => el().querySelector('.progress-markmode')?.getAttribute('aria-pressed') === 'true', 3000, 'marking mode')
                .then(() => 'true').catch(() => el().querySelector('.progress-markmode')?.getAttribute('aria-pressed') ?? null);
              click(cell(1, 1));
              const gone = await waitFor(async () => (await count(1, 1)) === 0, 10000, 'unmarked').catch(() => false);
              await undo();
              const back = await waitFor(async () => (await count(1, 1)) === 1, 10000, 'undone').catch(() => false);
              click(el().querySelector('.progress-markmode'));
              return { reader, pressed, gone: !!gone, back: !!back };
            `);
            ctx.check('a click opens the chapter in the reader', r.reader, r);
            ctx.check('marking mode switches a chapter to unread', r.pressed === 'true' && r.gone, r);
            ctx.check('Edit › Undo brings the reading back', r.back, r);
          },
        },
        {
          name: 'reading plan days count',
          async run(ctx) {
            const r = await ctx.page(`
              ${PRE}
              const today = Math.floor(Date.now() / 86400000);
              await invoke('user_plan_start', { planId: 'nt-90', startDay: today });
              await invoke('user_plan_mark', { planId: 'nt-90', day: 1, done: true, chapters: [{ book: 40, chapter: 1 }] });
              const after = await count(40, 1);
              await invoke('user_plan_mark', { planId: 'nt-90', day: 1, done: false, chapters: null });
              const unticked = await count(40, 1);
              await invoke('user_plan_remove', { planId: 'nt-90' });
              return { after, unticked };
            `);
            ctx.check('a ticked plan day counts its chapters', r.after === 1, r);
            ctx.check('unticking removes them again', r.unticked === 0, r);
          },
        },
        {
          name: 'automatic mark in the reader',
          async run(ctx) {
            const r = await ctx.page(
              `
              ${PRE}
              await openPanel();
              const auto = el().querySelector('.progress-auto');
              if (!auto.checked) click(auto);
              setValue(el().querySelector('.progress-seconds'), '10');
              await sleep(200);
              const before = await count(19, 117);
              await resetLayout({ book: 19, chapter: 117 });
              const marked = await waitFor(async () => (await count(19, 117)) > before, 25000, 'automatic mark').catch(() => false);
              await sleep(2500);
              const after = await count(19, 117);
              return { before, marked: !!marked, after };
            `,
              60000,
            );
            ctx.check('Psalm 117 read to its end is marked automatically', r.marked, r);
            ctx.check('once per visit', r.after === r.before + 1, r);
          },
        },
        {
          name: 'reset and refused input',
          async run(ctx) {
            const r = await ctx.page(`
              ${PRE}
              const errors = await logErrors(window.__qaProgressSeq ?? 0);
              await openPanel();
              const total = (await cov()).total;
              click(el().querySelector('.progress-reset'));
              const asked = !!(await waitFor(() => el().querySelector('.progress-confirm'), 5000, 'confirm').catch(() => null));
              const stillThere = (await cov()).total;
              click(el().querySelector('.progress-danger'));
              const emptied = await waitFor(async () => (await cov()).total === 0, 10000, 'reset').catch(() => false);
              await undo();
              const back = await waitFor(async () => (await cov()).total === total, 10000, 'undone').catch(() => false);
              const fails = async (cmd, args) => { try { await invoke(cmd, args); return false; } catch { return true; } };
              const bible = [];
              for (let b = 1; b <= 66; b++) for (let c = 1; c <= 20; c++) bible.push({ book: b, chapter: c });
              const res = {
                canon: await fails('reading_mark', { chapters: [{ book: 67, chapter: 1 }], version: null }),
                chapter: await fails('reading_mark', { chapters: [{ book: 1, chapter: 51 }], version: null }),
                many: await fails('reading_mark', { chapters: bible, version: null }),
                edition: await fails('reading_mark', { chapters: [{ book: 1, chapter: 1 }], version: "KJV'; DROP TABLE reading_log; --" }),
                zone: await fails('reading_coverage', { query: { from: null, to: null, version: null, tzOffsetMin: 99999 } }),
                plans: await fails('reading_count_plans', { days: Array.from({ length: 5001 }, () => ({ planId: 'nt-90', day: 1, chapters: [] })) }),
                smuggled: await fails('reading_mark', { chapters: [{ book: 1, chapter: 1, text: 'In the beginning' }], version: null }),
              };
              res.unchanged = (await cov()).total === total;
              await invoke('reading_reset');
              await resetLayout();
              return { total, asked, stillThere, emptied: !!emptied, back: !!back, errors, ...res };
            `);
            ctx.check('reset asks first', r.asked && r.stillThere === r.total && r.total > 0, r);
            ctx.check('reset empties the progress and Undo brings it back', r.emptied && r.back, r);
            ctx.check('chapters outside the canon and more than the Bible are refused', r.canon && r.chapter && r.many, r);
            ctx.check('broken editions, time zones, smuggled fields and too many plan days are refused', r.edition && r.zone && r.plans && r.smuggled, r);
            ctx.check('nothing invalid was stored', r.unchanged, r);
            ctx.check('no window error, failed IPC call or panic before the refusals', r.errors.length === 0, r.errors);
          },
        },
      ],
    },
  ],
};
