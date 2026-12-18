/**
 * Bible quiz (FEATURES N25/A9) in the quiz panel, as a study-group host uses it. English UI (the
 * flows start from it); the steps match classes and aria attributes and compare with the stored
 * quiz.
 *
 *  - list: a quiz made through `quiz_create` is listed with its number of questions.
 *  - generate: typing "Rom 8" and Generate (KJV) stores drafts of the four generated kinds, each on a
 *    verse of Romans 8 with that verse's KJV text; the builder shows them.
 *  - present: Present opens the presenter; Next shows question 1 with the countdown running; Reveal
 *    shows the answer; +1 and the key "2" (the question's points to team 2) count points;
 *    → moves on; Black and Scores toggle; the presenter closes.
 *  - unsaved changes (owner decision 2026-12-17, no autosave): editing the title marks the quiz
 *    "Not saved" and enables Save; the quit and close round's answers for a window that asks
 *    (`app_quit_hold`, `app_quit_cancel`) exist and change nothing outside a round (the app keeps
 *    running); Save clears the mark and stores the title. The native "Quit without saving?"
 *    question itself is not driven (it runs out of process), so no quit or close is started here.
 *  - delete and undo: deleting the quiz in the list and Edit › Undo bring it back.
 *  - refused: verse text under an unknown edition, a smuggled field, a non-generated kind, a work or
 *    unknown edition as generator source, too many questions; nothing is stored.
 *
 * Only references, the flow's own titles and free Bible text (KJV) reach the runner.
 */
const TITLE = 'QA Bible quiz';

const PRE = `
  const q = await qa();
  const S = window.__qaQuiz ?? (window.__qaQuiz = {});
  const panel = () => q.panels().find((x) => x.kind === 'quiz');
  const el = () => { const p = panel(); return p ? q.element(p.id) : null; };
  const stored = async () => invoke('quiz_get', { id: S.id });
  const undo = () => appUndo();
`;

export default {
  area: 'quiz',
  covers: { panels: ['quiz'], mcp: [] },
  shallow: [],
  flows: [
    {
      name: 'bible quiz: build, generate, present, undo',
      steps: [
        {
          name: 'a quiz is listed',
          async run(ctx) {
            const r = await ctx.page(`
              await resetLayout();
              ${PRE}
              window.__qaQuizSeq = await logSeq();
              for (const x of await invoke('quiz_list')) if (x.title === ${JSON.stringify(TITLE)}) await invoke('quiz_delete', { id: x.id });
              const created = await invoke('quiz_create', { input: { title: ${JSON.stringify(TITLE)}, body: { version: 'KJV', lang: 'en', seconds: 30, teams: ['Red', 'Blue'], questions: [] } } });
              S.id = created.id;
              q.open('quiz', {}, { reuse: true });
              const li = await waitFor(() => el()?.querySelector('.quiz-list li[data-quiz="' + created.id + '"]'), 10000, 'quiz listed');
              return { id: created.id, text: li.textContent };
            `);
            ctx.check('the quiz is stored', r.id > 0, r);
            ctx.check('the list shows it with its number of questions', r.text.includes('QA Bible quiz') && r.text.includes('Questions: 0'), r);
          },
        },
        {
          name: 'generate drafts from a passage',
          async run(ctx) {
            const r = await ctx.page(`
              ${PRE}
              click(el().querySelector('.quiz-list li[data-quiz="' + S.id + '"] .quiz-link'));
              const input = await waitFor(() => el().querySelector('.quiz-gen-passage'), 10000, 'generator');
              setValue(input, 'Rom 8');
              const count = el().querySelector('.quiz-gen-count');
              setValue(count, '8');
              await sleep(150);
              click(el().querySelector('.quiz-gen-run'));
              const quiz = await waitFor(async () => { const x = await stored(); return x.body.questions.length > 0 && x; }, 20000, 'stored drafts');
              await waitFor(() => el().querySelectorAll('.quiz-question').length === quiz.body.questions.length, 10000, 'drafts shown');
              const qs = quiz.body.questions;
              const verses = {};
              const ch = await invoke('get_chapter', { version: 'KJV', book: 45, chapter: 8 });
              for (const x of qs) {
                const v = ch.find((row) => row.canonId === x.range[0]);
                verses[x.id] = v ? v.text.split(/\\s+/).join(' ') : null;
              }
              return {
                n: qs.length,
                version: quiz.body.version,
                kinds: [...new Set(qs.map((x) => x.kind))].sort(),
                inRom8: qs.every((x) => x.range && x.range[0] >= 45008001 && x.range[1] <= 45008999),
                sameText: qs.every((x) => x.verse === verses[x.id]),
                keys: [...new Set(qs.flatMap((x) => Object.keys(x)))].sort(),
                shown: el().querySelectorAll('.quiz-question').length,
              };
            `);
            ctx.check('drafts of the four generated kinds are stored', r.n === 8 && JSON.stringify(r.kinds) === JSON.stringify(['book', 'gap', 'reference', 'trueFalse']), r);
            ctx.check('each is on a verse of Romans 8 with its KJV text', r.version === 'KJV' && r.inRom8 && r.sameText, r);
            ctx.check('questions hold only the quiz fields', JSON.stringify(r.keys) === JSON.stringify(['answer', 'id', 'kind', 'note', 'options', 'points', 'prompt', 'range', 'verse']), r);
            ctx.check('the builder shows them', r.shown === 8, r);
          },
        },
        {
          name: 'present: countdown, reveal, points, keys',
          async run(ctx) {
            const r = await ctx.page(`
              ${PRE}
              click(el().querySelector('.quiz-present'));
              const root = await waitFor(() => el().querySelector('.quiz-presenter'), 10000, 'presenter');
              const phase = () => el().querySelector('.quiz-presenter')?.getAttribute('data-phase');
              const title = phase();
              click(el().querySelector('.quiz-next'));
              await waitFor(() => phase() === 'question', 5000, 'question');
              const clock1 = el().querySelector('[role="timer"]')?.textContent;
              await sleep(2300);
              const clock2 = el().querySelector('[role="timer"]')?.textContent;
              click(el().querySelector('.quiz-reveal'));
              await waitFor(() => phase() === 'answer', 5000, 'answer');
              click(el().querySelector('tr[data-team="0"] .quiz-plus'));
              root.focus();
              window.dispatchEvent(new KeyboardEvent('keydown', { key: '2', bubbles: true }));
              await sleep(200);
              const scores = [...el().querySelectorAll('.quiz-score')].map((c) => c.textContent);
              window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
              await waitFor(() => phase() === 'verse' || phase() === 'question', 5000, 'moved on');
              const after = phase();
              click(el().querySelector('.quiz-scores'));
              // The pressed state renders after the click event (React flushes in a microtask).
              const board = await waitFor(() => el().querySelector('.quiz-scores')?.getAttribute('aria-pressed') === 'true', 3000, 'score board')
                .then(() => 'true').catch(() => el().querySelector('.quiz-scores')?.getAttribute('aria-pressed') ?? null);
              click(el().querySelector('.quiz-close'));
              await waitFor(() => !el().querySelector('.quiz-presenter'), 5000, 'presenter closed');
              return { title, clock1, clock2, scores, after, board };
            `);
            ctx.check('the presenter starts at the title', r.title === 'title', r);
            ctx.check('question 1 shows a running countdown', r.clock1 === '0:30' && r.clock2 !== '0:30' && /^0:2\d$/.test(r.clock2 ?? ''), r);
            ctx.check('+1 and the key 2 count points for the teams', JSON.stringify(r.scores) === JSON.stringify(['1', '1']), r);
            ctx.check('→ moves on to the verse or the next question', r.after === 'verse' || r.after === 'question', r);
            ctx.check('Scores toggles the score board', r.board === 'true', r);
          },
        },
        {
          name: 'unsaved changes are marked; the quit answers exist',
          async run(ctx) {
            const r = await ctx.page(`
              ${PRE}
              const ed = await waitFor(() => el().querySelector('.quiz-editor'), 10000, 'builder');
              const save = () => ed.querySelector('.quiz-save');
              const before = { dirty: !!ed.querySelector('.quiz-dirty'), saveDisabled: save().disabled };
              setValue(ed.querySelector('.quiz-title-input'), ${JSON.stringify(TITLE + ' (edited)')});
              await waitFor(() => ed.querySelector('.quiz-dirty'), 5000, 'not saved mark');
              const edited = { dirty: !!ed.querySelector('.quiz-dirty'), saveDisabled: save().disabled };
              const answers = {};
              for (const cmd of ['app_quit_hold', 'app_quit_cancel']) {
                try { await invoke(cmd); answers[cmd] = 'ok'; } catch (e) { answers[cmd] = String(e); }
              }
              const alive = (await invoke('quiz_list')).some((x) => x.id === S.id);
              click(save());
              await waitFor(async () => (await stored()).title === ${JSON.stringify(TITLE + ' (edited)')}, 10000, 'saved title');
              await waitFor(() => !ed.querySelector('.quiz-dirty'), 5000, 'mark gone');
              const saved = { dirty: !!ed.querySelector('.quiz-dirty'), saveDisabled: save().disabled };
              await invoke('quiz_update', { id: S.id, input: { title: ${JSON.stringify(TITLE)}, body: (await stored()).body } });
              return { before, edited, answers, alive, saved };
            `);
            ctx.check('a saved quiz shows no mark and Save is disabled', !r.before.dirty && r.before.saveDisabled, r);
            ctx.check('editing the title marks it "Not saved" and enables Save', r.edited.dirty && !r.edited.saveDisabled, r);
            ctx.check('app_quit_hold and app_quit_cancel answer outside a round without effect', r.answers.app_quit_hold === 'ok' && r.answers.app_quit_cancel === 'ok' && r.alive, r);
            ctx.check('Save stores the title and clears the mark', !r.saved.dirty && r.saved.saveDisabled, r);
          },
        },
        {
          name: 'delete and undo',
          async run(ctx) {
            const r = await ctx.page(`
              ${PRE}
              click(el().querySelector('.quiz-editor .quiz-link'));
              const li = await waitFor(() => el().querySelector('.quiz-list li[data-quiz="' + S.id + '"]'), 10000, 'list');
              click(li.querySelector('.quiz-delete'));
              click(await waitFor(() => li.querySelector('.quiz-danger'), 5000, 'confirm'));
              const gone = await waitFor(async () => !(await invoke('quiz_list')).some((x) => x.id === S.id), 10000, 'deleted').catch(() => false);
              await undo();
              const back = await waitFor(async () => (await invoke('quiz_list')).find((x) => x.id === S.id), 10000, 'undone').catch(() => null);
              return { gone, back: back ? back.questions : null };
            `);
            ctx.check('the quiz is deleted', r.gone === true, r);
            ctx.check('Edit › Undo brings it back with its questions', r.back === 8, r);
          },
        },
        {
          name: 'invalid input is refused',
          async run(ctx) {
            const r = await ctx.page(`
              ${PRE}
              const errors = await logErrors(window.__qaQuizSeq ?? 0);
              const fails = async (cmd, args) => { try { await invoke(cmd, args); return false; } catch { return true; } };
              const question = (patch) => ({ id: 'a', kind: 'choice', prompt: 'p', options: ['a', 'b'], answer: 0, range: null, verse: '', points: 1, note: '', ...patch });
              const body = (patch) => ({ version: '', lang: 'en', seconds: 0, teams: [], questions: [question({})], ...patch });
              const gen = (patch) => ({ request: { version: 'KJV', ranges: [[45008000, 45008999]], kinds: ['gap'], count: 5, lang: 'en', seed: 1, ...patch } });
              const res = {
                verse: await fails('quiz_create', { input: { title: 'QA bad', body: body({ version: 'NOPE', questions: [question({ verse: 'text' })] }) } }),
                noEdition: await fails('quiz_create', { input: { title: 'QA bad', body: body({ questions: [question({ verse: 'text' })] }) } }),
                smuggled: await fails('quiz_create', { input: { title: 'QA bad', body: { ...body({}), workText: 'protected' } } }),
                kind: await fails('quiz_create', { input: { title: 'QA bad', body: body({ questions: [question({ kind: 'essay' })] }) } }),
                many: await fails('quiz_create', { input: { title: 'QA bad', body: body({ questions: Array.from({ length: 201 }, (_, i) => question({ id: 'q' + i })) }) } }),
                genWork: await fails('quiz_generate', gen({ version: 'RAKOW' })),
                genModule: await fails('quiz_generate', gen({ version: 'M_LXXG' })),
                genKind: await fails('quiz_generate', gen({ kinds: ['choice'] })),
                genCount: await fails('quiz_generate', gen({ count: 500 })),
                genCanon: await fails('quiz_generate', gen({ ranges: [[67001001, 67001001]] })),
              };
              res.none = !(await invoke('quiz_list')).some((x) => x.title === 'QA bad');
              if (S.id) await invoke('quiz_delete', { id: S.id }).catch(() => undefined);
              await resetLayout();
              res.errors = errors;
              return res;
            `);
            ctx.check('verse text needs a known free edition', r.verse && r.noEdition, r);
            ctx.check('smuggled fields and unknown kinds are refused', r.smuggled && r.kind, r);
            ctx.check('more than 200 questions are refused', r.many, r);
            ctx.check('the generator takes only free Bibles, its kinds, its bounds and the canon', r.genWork && r.genModule && r.genKind && r.genCount && r.genCanon, r);
            ctx.check('nothing invalid was stored', r.none, r);
            ctx.check('no window error, failed IPC call or panic before the refusals', r.errors.length === 0, r.errors);
          },
        },
      ],
    },
  ],
};
