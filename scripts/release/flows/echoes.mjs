/**
 * Echoes in the library (FEATURES B21b): for a paragraph of a work (or a note selection), similar
 * paragraphs of other authors' works.
 *
 *  - bounded over IPC: `work_echoes` returns at most 20 echoes per call (a larger limit is clamped),
 *    never the same work or its author, excerpts of at most 300 characters, at most two per work,
 *    at most 30 over all pages; unknown paragraphs, a paragraph of another work, unknown scopes and
 *    selections over 2,000 characters are refused.
 *  - margin button: the work reader's echo button on a paragraph opens the echoes panel with
 *    excerpt cards grouped by author and the source work named.
 *  - timeline: "Timeline" orders the echoes before / after the year of the source work.
 *  - open beside: an echo's source opens the other work at that paragraph in a work panel of its
 *    own; the source work panel stays where it was.
 *  - note selection: the panel with a selection asks `text_echoes` and shows cards, no author choice.
 *
 * No text of a work is ever returned to the runner: only counts, ids, lengths and flags.
 */
const QUESTION = 'Is Jesus Christ God by nature?';

/** Page snippet: the echoes panel `el` (after waiting for it) and helpers on its cards. */
const ECHOES = `
  const q = await qa();
  const echoesPanel = () => q.panels().find((p) => p.kind === 'echoes');
  const panel = await waitFor(echoesPanel, 15000, 'echoes panel');
  const el = await waitFor(() => q.element(panel.id), 10000, 'echoes panel element');
  const cards = () => [...el.querySelectorAll('.ech-card')];
  const cardsLoaded = () => waitFor(() => !el.querySelector('.ech-skeleton') && (cards().length > 0 || el.querySelector('.ech-explain')), 30000, 'echo cards');
`;

export default {
  area: 'echoes',
  covers: { panels: ['echoes'], mcp: [] },
  shallow: [],
  flows: [
    {
      name: 'echoes of a paragraph: bounded, by author, on the timeline, opened beside',
      steps: [
        {
          name: 'bounded over IPC',
          async run(ctx) {
            const r = await ctx.page(`
              await qa();
              await resetLayout();
              const a = await invoke('cited_answer', { question: ${JSON.stringify(QUESTION)}, lang: 'en', version: null, cursor: 0, scope: { kind: 'all' } });
              const src = a.excerpts[0];
              if (!src) return { haveSource: false };
              const work = (await invoke('list_works')).find((w) => w.id === src.workId);
              window.__qaEcho = { workId: src.workId, blockId: src.blockId, title: work?.title ?? null };
              const ask = (args) => invoke('work_echoes', { workId: src.workId, blockId: src.blockId, scope: { kind: 'all' }, sameAuthor: false, cursor: 0, limit: 20, ...args });
              const first = await ask({ limit: 50 });
              const all = [];
              let cursor = 0;
              for (let i = 0; i < 10; i++) {
                const page = await ask({ cursor });
                all.push(...page.echoes);
                if (page.next == null) break;
                cursor = page.next;
              }
              const works = (await invoke('list_works'));
              const info = new Map(works.map((w) => [w.id, w]));
              const perWork = {};
              for (const e of all) perWork[e.workId] = (perWork[e.workId] ?? 0) + 1;
              const refused = async (cmd, args) => { try { await invoke(cmd, args); return false; } catch { return true; } };
              const other = works.find((w) => w.id !== src.workId)?.id ?? 0;
              return {
                haveSource: true,
                first: first.echoes.length, sourceOk: first.source?.workId === src.workId && first.source?.blockId === src.blockId,
                total: all.length, unique: new Set(all.map((e) => e.blockId)).size === all.length,
                maxLen: Math.max(0, ...all.map((e) => e.excerpt.text.length)),
                maxPerWork: Math.max(0, ...Object.values(perWork)),
                otherWorks: all.every((e) => info.get(e.workId)?.slug !== work?.slug),
                otherAuthors: !work?.author || all.every((e) => e.author !== work.author),
                scores: all.every((e) => e.score >= 0 && e.score <= 1),
                unknownBlock: await refused('work_echoes', { workId: src.workId, blockId: 2147483646, scope: { kind: 'all' }, sameAuthor: false, cursor: 0, limit: 10 }),
                otherWork: await refused('work_echoes', { workId: other, blockId: src.blockId, scope: { kind: 'all' }, sameAuthor: false, cursor: 0, limit: 10 }),
                badScope: await refused('work_echoes', { workId: src.workId, blockId: src.blockId, scope: { kind: 'work', workId: 999999999 }, sameAuthor: false, cursor: 0, limit: 10 }),
                notAScope: await refused('work_echoes', { workId: src.workId, blockId: src.blockId, scope: { kind: 'sql', where: '1=1' }, sameAuthor: false, cursor: 0, limit: 10 }),
                longSelection: await refused('text_echoes', { text: 'grace '.repeat(400), lang: 'en', scope: { kind: 'all' }, cursor: 0, limit: 10 }),
                // The refusals above are expected failures: the error check of the last step starts after them.
                seq: (window.__qaEchoSeq = await logSeq()),
              };
            `);
            ctx.check('a paragraph of a cited answer is the source (needed for the flow)', r.haveSource, r);
            if (!r.haveSource) return;
            ctx.check('work_echoes names its source and finds echoes', r.sourceOk && r.first > 0, r);
            ctx.check('at most 20 echoes per call, even when more are asked for', r.first <= 20, r);
            ctx.check('at most 30 echoes over all pages, none twice', r.total <= 30 && r.unique, r);
            ctx.check('excerpts of at most 300 characters, at most two per work', r.maxLen <= 300 && r.maxPerWork <= 2, r);
            ctx.check('never the same work (any language) or its author', r.otherWorks && r.otherAuthors, r);
            ctx.check('similarities lie between 0 and 1', r.scores, r);
            ctx.check('unknown paragraphs and paragraphs of another work are refused', r.unknownBlock && r.otherWork, r);
            ctx.check('unknown scopes and scope shapes are refused', r.badScope && r.notAScope, r);
            ctx.check('a selection over 2,000 characters is refused', r.longSelection, r);
          },
        },
        {
          name: 'margin button opens the echoes panel',
          async run(ctx) {
            const r = await ctx.page(`
              const q0 = await qa();
              const s = window.__qaEcho;
              const wid = q0.open('work', { workId: s.workId, sectionId: null, blockId: s.blockId, nav: Date.now() }, { reuse: true });
              window.__qaEchoSource = wid;
              const wel = await waitFor(() => q0.element(wid), 15000, 'work panel');
              const row = await waitFor(() => wel.querySelector('#' + CSS.escape(wid + '-b' + s.blockId)), 20000, 'the source paragraph');
              const btn = row.querySelector('.wb-echo-btn');
              const label = btn?.getAttribute('aria-label');
              click(btn);
              ${ECHOES}
              await cardsLoaded();
              await settle();
              return {
                label, params: echoesPanel().params, cards: cards().length,
                groups: el.querySelectorAll('.ech-author').length,
                sourced: cards().every((c) => !!c.querySelector('.ech-source .ech-work')),
                sourceTitle: (el.querySelector('.ech-of-work')?.textContent ?? '').trim(), title: s.title,
              };
            `);
            ctx.check('a paragraph offers "Echoes in the library" in the margin', r.label === 'Echoes in the library', r);
            ctx.check('it opens the echoes panel for that paragraph', r.params.workId != null && r.params.blockId != null, r.params);
            ctx.check('at most ten echo cards on the first page, grouped by author', r.cards > 0 && r.cards <= 10 && r.groups > 0 && r.groups <= r.cards, r);
            ctx.check('every echo names its source', r.sourced, r);
            ctx.check('the panel names the source work', r.sourceTitle === r.title, r);
          },
        },
        {
          name: 'timeline',
          async run(ctx) {
            const r = await ctx.page(`
              ${ECHOES}
              const before = cards().length;
              const radio = [...el.querySelectorAll('.ech-order-btn')].find((b) => b.textContent.trim() === 'Timeline');
              click(radio);
              await waitFor(() => echoesPanel().params.order === 'timeline', 5000, 'timeline order');
              await settle();
              const eras = [...el.querySelectorAll('.ech-era')].map((e) => e.dataset.era);
              return { checked: radio?.getAttribute('aria-checked'), eras, cards: cards().length, before };
            `);
            ctx.check('"Timeline" is chosen', r.checked === 'true', r);
            ctx.check('echoes are split before / after the source year (or by year)', r.eras.length > 0 && r.eras.every((e) => ['before', 'same', 'after', 'undated', 'all'].includes(e)), r);
            ctx.check('the order changes nothing but the order', r.cards === r.before, r);
          },
        },
        {
          name: 'open an echo beside the source',
          async run(ctx) {
            const r = await ctx.page(`
              ${ECHOES}
              const source = window.__qaEchoSource;
              const card = cards()[0];
              const blockId = Number(card.dataset.block);
              click(card.querySelector('.ech-source'));
              const target = await waitFor(() => q.panels().find((p) => p.kind === 'work' && p.id !== source && p.params.blockId === blockId), 15000, 'the echo in a work panel');
              const tel = await waitFor(() => q.element(target.id)?.querySelector('#' + CSS.escape(target.id + '-b' + blockId)), 20000, 'the echo paragraph');
              const src = q.panels().find((p) => p.id === source);
              return { opened: !!tel, sourceKept: src?.params.workId === window.__qaEcho.workId, linked: echoesPanel().params.linked === target.id };
            `);
            ctx.check('an echo opens the other work at its paragraph in a panel of its own', r.opened, r);
            ctx.check('the source work panel keeps its work', r.sourceKept, r);
            ctx.check('the echoes panel keeps using that panel', r.linked, r);
          },
        },
        {
          name: 'a note selection',
          async run(ctx) {
            const r = await ctx.page(`
              const q0 = await qa();
              q0.open('echoes', { workId: null, blockId: null, text: 'Christ died for our sins and was raised by God from the dead.', lang: 'en', nav: Date.now() }, { reuse: true });
              ${ECHOES}
              await waitFor(() => (el.querySelector('.ech-of-text')?.textContent ?? '').length > 0, 10000, 'selection shown');
              await cardsLoaded();
              await settle();
              // Read the panel before resetLayout closes it (a closed panel has no cards left).
              const shown = { cards: cards().length, authorChoice: !!el.querySelector('.ech-same input') };
              const ipc = await invoke('text_echoes', { text: 'Christ died for our sins and was raised by God from the dead.', lang: 'en', scope: { kind: 'all' }, cursor: 0, limit: 10 });
              await resetLayout();
              const errors = await logErrors(window.__qaEchoSeq ?? 0);
              return {
                ...shown,
                ipc: ipc.echoes.length, ipcSource: ipc.source, ipcMax: Math.max(0, ...ipc.echoes.map((e) => e.excerpt.text.length)), errors,
              };
            `);
            ctx.check('a selection shows echo cards', r.cards > 0 && r.cards <= 10, r);
            ctx.check('a selection has no author choice', !r.authorChoice, r);
            ctx.check('text_echoes stays in the bounds', r.ipc > 0 && r.ipc <= 10 && r.ipcSource === null && r.ipcMax <= 300, r);
            ctx.check('no window error, failed IPC call or panic', r.errors.length === 0, r.errors);
          },
        },
      ],
    },
  ],
};
