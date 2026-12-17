/**
 * Cited answers with a scope (FEATURES B21, "ask this work"): the answer panel asks the whole
 * library or only one work, one author or the works a library filter shows.
 *
 *  - whole library: a question opened in the answer panel shows at most three excerpt cards, no
 *    scope chip, each card with its source.
 *  - ask this work: the work reader's "Ask this work" button opens the answer panel scoped to the
 *    work (chip with the work's title); a question asked there shows excerpts of that work only.
 *  - more stays in scope: "More excerpts" adds at most three cards, all from the same work.
 *  - remove the scope: the chip's button removes it; the question is asked again over the whole
 *    library and the panel params no longer carry a scope.
 *  - ask this author: the author page (entity panel) and the library's author heading open the
 *    answer panel scoped to the author; the open question is asked again, every card is by them.
 *  - invalid scopes are refused: unknown works and authors, too many works, impossible years
 *    (cited_answer with a scope; nothing is widened to the whole library).
 *
 * No text of a work is ever returned to the runner: only counts, ids and flags.
 */
const QUESTION = 'Is Jesus Christ God by nature?';

/** Page snippet: the answer panel `el` (after waiting for it) and helpers on its cards. */
const ANSWER = `
  const q = await qa();
  const answerPanel = () => q.panels().find((p) => p.kind === 'answer');
  const panel = await waitFor(answerPanel, 15000, 'answer panel');
  const el = await waitFor(() => q.element(panel.id), 10000, 'answer panel element');
  const cards = () => [...el.querySelectorAll('.ans-card')];
  const chip = () => el.querySelector('.ans-chip-text')?.textContent?.trim() ?? null;
  const works = () => cards().map((c) => c.querySelector('.ans-work')?.textContent?.trim() ?? '');
  const authors = () => cards().map((c) => c.querySelector('.ans-author')?.textContent?.trim() ?? '');
  const cardsLoaded = () => waitFor(() => !el.querySelector('.ans-skeleton') && (cards().length > 0 || el.querySelector('.ans-sec .ans-explain')), 30000, 'answer cards');
`;

export default {
  area: 'answer',
  covers: { panels: ['answer', 'entity'], mcp: [] },
  shallow: [],
  flows: [
    {
      name: 'ask this work, ask this author, remove the scope',
      steps: [
        {
          name: 'whole library',
          async run(ctx) {
            const r = await ctx.page(`
              const q0 = await qa();
              await resetLayout();
              window.__qaAnswerSeq = await logSeq();
              const whole = await invoke('cited_answer', { question: ${JSON.stringify(QUESTION)}, lang: 'en', version: null, cursor: 0, scope: { kind: 'all' } });
              const first = whole.excerpts[0];
              window.__qaAnswer = first ? { workId: first.workId, workTitle: first.workTitle, author: first.author } : null;
              q0.open('answer', { question: ${JSON.stringify(QUESTION)}, nav: Date.now() }, { reuse: true });
              ${ANSWER}
              await cardsLoaded();
              await settle();
              return {
                ipc: whole.excerpts.length, scopeWorks: whole.scopeWorks, maxLen: Math.max(0, ...whole.excerpts.map((e) => e.excerpt.text.length)),
                cards: cards().length, chip: chip(), sourced: cards().every((c) => !!c.querySelector('.ans-source .ans-work')), haveWork: !!window.__qaAnswer,
              };
            `);
            ctx.check('a question over the whole library has excerpts', r.ipc > 0 && r.haveWork, r);
            ctx.check('the whole library has no scope (cited_answer)', r.scopeWorks === null, r);
            ctx.check('at most three excerpts of at most 300 characters', r.cards > 0 && r.cards <= 3 && r.ipc <= 3 && r.maxLen <= 300, r);
            ctx.check('no scope chip without a scope', r.chip === null, r);
            ctx.check('every excerpt card names its source', r.sourced, r);
          },
        },
        {
          name: 'ask this work',
          async run(ctx) {
            const r = await ctx.page(`
              const q0 = await qa();
              const a = window.__qaAnswer;
              const wid = q0.open('work', { workId: a.workId, sectionId: null, blockId: null, nav: Date.now() }, { reuse: true });
              const wel = await waitFor(() => { const e = q0.element(wid); return e && e.querySelector('.work-ask') && e; }, 15000, 'work panel with "Ask this work"');
              await waitFor(() => (wel.querySelector('.work-crumb')?.textContent ?? '').trim().length > 0, 10000, 'work title');
              const title = wel.querySelector('.work-crumb').textContent.trim();
              const label = wel.querySelector('.work-ask').getAttribute('aria-label');
              click(wel.querySelector('.work-ask'));
              ${ANSWER}
              await waitFor(() => chip() === title, 10000, 'scope chip with the work title');
              const p = answerPanel();
              // A new question within the scope.
              const input = el.querySelector('.ans-ask input');
              setValue(input, 'Why did Christ die?');
              el.querySelector('form.ans-ask').requestSubmit();
              await waitFor(() => el.querySelector('.ans-title')?.textContent?.trim() === 'Why did Christ die?', 10000, 'new question');
              await cardsLoaded();
              await settle();
              const ipc = await invoke('cited_answer', { question: 'Why did Christ die?', lang: 'en', version: null, cursor: 0, scope: { kind: 'work', workId: a.workId } });
              return {
                label, sameTitle: title === a.workTitle, chip: chip() === title, scope: p.params.scope, workId: a.workId,
                cards: cards().length, onlyThisWork: works().every((w) => w === title),
                ipcScope: ipc.scopeWorks, ipcOnly: ipc.excerpts.every((e) => e.workId === a.workId), ipcN: ipc.excerpts.length, ipcMax: Math.max(0, ...ipc.excerpts.map((e) => e.excerpt.text.length)),
              };
            `);
            ctx.check('the work reader offers "Ask this work"', r.label === 'Ask this work', r);
            ctx.check('it opens the answer panel scoped to the work', r.scope?.kind === 'work' && r.scope?.workId === r.workId, r.scope);
            ctx.check('the scope chip shows the work title', r.chip && r.sameTitle, r);
            ctx.check('a question in the scope shows excerpts of that work only', r.cards > 0 && r.cards <= 3 && r.onlyThisWork, r);
            ctx.check('cited_answer with the work scope stays in the work and in the bounds', r.ipcScope === 1 && r.ipcOnly && r.ipcN <= 3 && r.ipcMax <= 300, r);
          },
        },
        {
          name: 'more stays in scope',
          async run(ctx) {
            const r = await ctx.page(`
              ${ANSWER}
              const before = cards().length;
              const more = el.querySelector('.ans-more');
              if (!more) return { before, after: before, offered: false, only: works().every((w) => w === chip()) };
              click(more);
              await waitFor(() => cards().length > before || !el.querySelector('.ans-more'), 30000, 'more excerpts');
              await settle();
              return { before, after: cards().length, offered: true, only: works().every((w) => w === chip()) };
            `);
            ctx.check('"More excerpts" adds at most three cards', r.after - r.before <= 3 && r.after >= r.before, r);
            ctx.check('all excerpts still come from the work', r.only, r);
          },
        },
        {
          name: 'remove the scope',
          async run(ctx) {
            const r = await ctx.page(`
              ${ANSWER}
              const btn = el.querySelector('.ans-chip button');
              const label = btn?.getAttribute('aria-label');
              click(btn);
              await waitFor(() => !el.querySelector('.ans-chip'), 10000, 'chip removed');
              await cardsLoaded();
              await settle();
              return { label, scope: answerPanel().params.scope ?? null, cards: cards().length, chip: chip() };
            `);
            ctx.check('the chip has a remove button', r.label === 'Remove the limit – ask the whole library', r);
            ctx.check('removing it clears the scope of the panel', r.scope === null && r.chip === null, r);
            ctx.check('the question is answered from the whole library again', r.cards > 0 && r.cards <= 3, r);
          },
        },
        {
          name: 'ask this author',
          async run(ctx) {
            const a = await ctx.page(`return window.__qaAnswer;`);
            if (!a?.author) {
              ctx.check('the first excerpt has an author (needed for this step)', false, a);
              return;
            }
            const r = await ctx.page(`
              const q0 = await qa();
              const a = window.__qaAnswer;
              const eid = q0.open('entity', { kind: 'author', id: a.author, nav: Date.now() }, { reuse: true });
              const eel = await waitFor(() => { const e = q0.element(eid); return e && e.querySelector('.en-ask') && e; }, 15000, 'author page with "Ask this author"');
              const label = (eel.querySelector('.en-ask').textContent || '').trim();
              click(eel.querySelector('.en-ask'));
              ${ANSWER}
              await waitFor(() => chip() === a.author, 10000, 'scope chip with the author');
              await waitFor(() => !el.querySelector('.ans-skeleton'), 30000, 'answer');
              await cardsLoaded();
              await settle();
              const fromPage = { label, scope: answerPanel().params.scope, cards: cards().length, byAuthor: authors().every((x) => x === a.author) };
              // The library's author heading does the same.
              const lid = q0.open('library', { lang: '', author: a.author, nav: Date.now() }, { reuse: true });
              const lel = await waitFor(() => { const e = q0.element(lid); return e && e.querySelector('.lib-ask') && e; }, 15000, 'library with "Ask this author"');
              const head = [...lel.querySelectorAll('.lib-author')].find((h) => (h.textContent || '').trim().startsWith(a.author));
              click(head?.querySelector('.lib-ask'));
              await sleep(300);
              const libScope = answerPanel().params.scope;
              const askAll = !!lel.querySelector('.lib-ask-all');
              await resetLayout();
              const errors = await logErrors(window.__qaAnswerSeq ?? 0);
              return { ...fromPage, libScope, askAll, errors };
            `);
            ctx.check('the author page offers "Ask this author"', r.label === 'Ask this author', r);
            ctx.check('it scopes the answer to the author', r.scope?.kind === 'author', r.scope);
            ctx.check('the open question is answered from the author only', r.cards > 0 && r.cards <= 3 && r.byAuthor, r);
            ctx.check('the library author heading scopes the answer to the author', r.libScope?.kind === 'author', r.libScope);
            ctx.check('a filtered library offers "Ask these works"', r.askAll, r);
            ctx.check('no window error, failed IPC call or panic while asking', r.errors.length === 0, r.errors);
          },
        },
        {
          name: 'invalid scopes are refused',
          async run(ctx) {
            const r = await ctx.page(`
              const ask = async (scope) => { try { await invoke('cited_answer', { question: ${JSON.stringify(QUESTION)}, lang: 'en', version: null, cursor: 0, scope }); return false; } catch { return true; } };
              return {
                unknownWork: await ask({ kind: 'work', workId: 999999999 }),
                unknownAuthor: await ask({ kind: 'author', author: 'No Such Author 4711' }),
                tooMany: await ask({ kind: 'works', workIds: Array.from({ length: 51 }, (_, i) => i + 1) }),
                empty: await ask({ kind: 'works', workIds: [] }),
                years: await ask({ kind: 'years', from: 1700, to: 1600 }),
                notAScope: await ask({ kind: 'sql', where: '1=1' }),
              };
            `);
            ctx.check('an unknown work is refused', r.unknownWork, r);
            ctx.check('an unknown author is refused', r.unknownAuthor, r);
            ctx.check('more than 50 works are refused', r.tooMany, r);
            ctx.check('an empty list of works is refused', r.empty, r);
            ctx.check('an impossible time range is refused', r.years, r);
            ctx.check('anything but a known scope shape is refused', r.notAScope, r);
          },
        },
      ],
    },
  ],
};
