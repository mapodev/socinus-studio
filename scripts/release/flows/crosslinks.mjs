/**
 * Own cross references and chains (feature A1) in the cross-references panel and the reader.
 *
 *  - link from the panel: "Link to…" in the "Mine" section of John 1:1 opens the dialog; a typed
 *    target (Gen 1:1 in the UI language), a type and a label are stored as one link. What is
 *    typed right after the dialog opened stays (its first open loads it lazily).
 *  - both ends: at Genesis 1:1 the same link is listed as coming from there, and the reader marks
 *    verse 1 with the own-link marker.
 *  - pick in a reader: with "Pick in a reader" on, the verse link group B moves to (Phil 2:6)
 *    becomes the target.
 *  - delete and undo: a link deleted in the panel comes back with Edit › Undo.
 *  - chain walk: a chain of three passages opened in the Chains tab is walked from its first
 *    passage; the reader's chain bar shows "1 of 3" and Next moves link group A to the second.
 *  - reorder and undo: moving the first passage down changes the stored order; Undo restores it.
 *  - refused: passages outside the canon or across books, links to themselves, unknown types,
 *    smuggled fields, too many passages, incomplete orders; nothing is stored.
 *
 * Only canon ids and the flow's own labels reach the runner — never edition or work text.
 */
const LABEL = 'QA link';
const CHAIN = 'QA chain';
const JOHN_1_1 = 43001001;
const GEN_1_1 = 1001001;
const PHIL_2_6 = 50002006;
const COR1_15_28 = 46015028;

const PRE = `
  const q = await qa();
  const panel = () => q.panels().find((x) => x.kind === 'crossrefs');
  const el = () => { const p = panel(); return p ? q.element(p.id) : null; };
  const dialog = () => document.querySelector('.xl-dialog');
  const at = async (c) => (await invoke('crosslink_at', { from: c, to: c })).links;
  const undo = () => appUndo();
  const S = window.__qaXl ?? (window.__qaXl = {});
  /** The dialog is app-wide (outside the panels): a step closes it also when it fails. */
  const closeDialog = async () => {
    const d = dialog();
    if (!d) return;
    click(d.querySelector('.xl-head .icon-btn'));
    await waitFor(() => !dialog(), 3000, 'dialog closed').catch(() => null);
  };
`;

export default {
  area: 'crosslinks',
  covers: { panels: ['crossrefs'], mcp: [] },
  shallow: [],
  flows: [
    {
      name: 'own cross references and chains: link, both ends, pick, walk, undo',
      steps: [
        {
          name: 'link John 1:1 to a typed passage from the panel',
          async run(ctx) {
            const r = await ctx.page(`
              const q0 = await qa();
              await resetLayout({ book: 43, chapter: 1, verse: 1 });
              window.__qaXlSeq = await logSeq();
              for (const c of [${JOHN_1_1}, ${GEN_1_1}, ${PHIL_2_6}]) for (const l of (await invoke('crosslink_at', { from: c, to: c })).links) await invoke('crosslink_delete', { id: l.id });
              for (const c of await invoke('chain_list')) if (c.title === ${JSON.stringify(CHAIN)}) await invoke('chain_delete', { id: c.id });
              ${PRE}
              const out = { stage: 'open' };
              try {
                const pid = q.open('crossrefs', { group: 'A' }, { reuse: true });
                q.activate(pid);
                const add = await waitFor(() => el()?.querySelector('.xl-mine .xl-add'), 15000, 'Link to… button');
                click(add);
                const d = await waitFor(dialog, 5000, 'link dialog');
                // Type at once, as a user may: the fields must keep it (no reset after mounting).
                out.stage = 'type';
                const lang = q.settings().uiLang;
                const typed = lang === 'de' ? '1Mo 1,1' : lang === 'pl' ? 'Rdz 1,1' : 'Gen 1:1';
                setValue(d.querySelector('.xl-to'), typed);
                setValue(d.querySelector('.xl-kind'), 'parallel');
                setValue(d.querySelector('.xl-labelinput'), ${JSON.stringify(LABEL)});
                await settle();
                const now = dialog();
                out.sameDialog = now === d;
                out.typedKept = !!now && now.querySelector('.xl-to').value === typed && now.querySelector('.xl-kind').value === 'parallel' && now.querySelector('.xl-labelinput').value === ${JSON.stringify(LABEL)};
                out.focusInDialog = !!now && now.contains(document.activeElement);
                out.hasFocus = document.hasFocus();
                out.stage = 'save';
                click(now?.querySelector('.xl-save') ?? null);
                // Stored, or the dialog says why not, or it closed without a link.
                const find = async () => (await at(${JOHN_1_1})).find((l) => l.label === ${JSON.stringify(LABEL)});
                const stored = await waitFor(async () => (await find()) || (dialog()?.querySelector('.xl-error') ? 'error' : null), 10000, 'stored link').catch(() => null);
                out.dialogError = !!dialog()?.querySelector('.xl-error');
                out.dialogOpen = !!dialog();
                if (!stored || stored === 'error') return out;
                out.stage = 'list';
                S.link = stored.id;
                Object.assign(out, { from: stored.from, to: stored.to, kind: stored.kind, keys: Object.keys(stored).sort() });
                out.shown = await waitFor(() => el().querySelector('.xl-item[data-xlink="' + stored.id + '"]'), 10000, 'link listed').then(() => true).catch(() => false);
                // The dialog closes once the save call has answered, which may come after the listing.
                out.closed = await waitFor(() => !dialog(), 5000, 'dialog closed').then(() => true).catch(() => false);
                out.stage = 'done';
                return out;
              } finally {
                if (out.stage !== 'done') await closeDialog();
              }
            `, 60000);
            const why = { stage: r.stage, sameDialog: r.sameDialog ?? null, typedKept: r.typedKept ?? null, dialogError: r.dialogError ?? null, dialogOpen: r.dialogOpen ?? null, focusInDialog: r.focusInDialog ?? null, hasFocus: r.hasFocus ?? null };
            ctx.check('what is typed right after "Link to…" opens stays in the dialog', r.typedKept === true, r, why);
            ctx.check('the link John 1:1 → Genesis 1:1 is stored with its type', JSON.stringify(r.from) === JSON.stringify([JOHN_1_1, JOHN_1_1]) && JSON.stringify(r.to) === JSON.stringify([GEN_1_1, GEN_1_1]) && r.kind === 'parallel', r, why);
            ctx.check('a link holds references and own text only', JSON.stringify(r.keys) === JSON.stringify(['createdAt', 'from', 'id', 'kind', 'label', 'note', 'to', 'updatedAt']), r, { stage: r.stage, keys: r.keys?.length ?? null });
            ctx.check('the panel lists it under "Mine" and the dialog closes', r.shown === true && r.closed === true, r, { stage: r.stage, shown: r.shown ?? null, closed: r.closed ?? null });
          },
        },
        {
          name: 'the link shows at the other end and in the reader',
          async run(ctx) {
            const r = await ctx.page(`
              ${PRE}
              q.setPassage('A', { book: 1, chapter: 1, verse: 1 });
              const row = await waitFor(() => el()?.querySelector('.xl-item[data-xlink="' + S.link + '"]'), 15000, 'link at Genesis 1:1');
              const incoming = !!row.querySelector('.xl-in');
              const rid = q.open('reader', { group: 'A' }, { reuse: true });
              q.activate(rid);
              const marker = await waitFor(() => q.element(rid)?.querySelector('.rd-verse[data-verse="1"] .rd-ownlink'), 15000, 'reader marker').catch(() => null);
              return { incoming, marker: !!marker, n: marker?.getAttribute('data-own') ?? null };
            `);
            ctx.check('at Genesis 1:1 the link is listed as coming from there', r.incoming, r);
            ctx.check('the reader marks verse 1 with one own link', r.marker && r.n === '1', r);
          },
        },
        {
          name: 'pick the target in another reader',
          async run(ctx) {
            const r = await ctx.page(`
              ${PRE}
              let done = false;
              try {
                q.activate(panel().id);
                click(await waitFor(() => el()?.querySelector('.xl-mine .xl-add'), 10000, 'Link to… button'));
                const d = await waitFor(dialog, 5000, 'link dialog');
                click(d.querySelector('.xl-pick'));
                await waitFor(() => d.querySelector('.xl-hint'), 5000, 'picking');
                q.setPassage('B', { book: 50, chapter: 2, verse: 6 });
                await waitFor(() => d.querySelector('.xl-to').value !== '', 5000, 'picked target');
                click(d.querySelector('.xl-save'));
                const stored = await waitFor(async () => (await at(${GEN_1_1})).find((l) => l.to[0] === ${PHIL_2_6}), 10000, 'picked link');
                done = true;
                return { from: stored.from, to: stored.to };
              } finally {
                if (!done) await closeDialog();
              }
            `);
            ctx.check('the verse picked in link group B is the target', JSON.stringify(r.from) === JSON.stringify([GEN_1_1, GEN_1_1]) && JSON.stringify(r.to) === JSON.stringify([PHIL_2_6, PHIL_2_6]), r);
          },
        },
        {
          name: 'delete a link and undo',
          async run(ctx) {
            const r = await ctx.page(`
              ${PRE}
              const row = await waitFor(() => el()?.querySelector('.xl-item[data-xlink="' + S.link + '"]'), 10000, 'link row');
              click(row.querySelector('.xl-delete'));
              const gone = await waitFor(async () => !(await at(${GEN_1_1})).some((l) => l.id === S.link), 10000, 'deleted').catch(() => false);
              await undo();
              const back = await waitFor(async () => (await at(${GEN_1_1})).some((l) => l.label === ${JSON.stringify(LABEL)}), 10000, 'restored').catch(() => false);
              return { gone, back };
            `);
            ctx.check('the link is deleted', r.gone === true, r);
            ctx.check('Undo brings it back', r.back === true, r);
          },
        },
        {
          name: 'walk a chain from the reader bar',
          async run(ctx) {
            const r = await ctx.page(`
              ${PRE}
              const c = await invoke('chain_create', { input: { title: ${JSON.stringify(CHAIN)}, members: [{ range: [${JOHN_1_1}, ${JOHN_1_1}] }, { range: [${PHIL_2_6}, ${PHIL_2_6}], note: 'QA note' }, { range: [${COR1_15_28}, ${COR1_15_28}] }] } });
              S.chain = c.id;
              q.updateParams(panel().id, { tab: 'chains', chain: c.id });
              await waitFor(() => el().querySelectorAll('.ch-member').length === 3, 10000, 'chain members');
              click(el().querySelector('.ch-walk'));
              await waitFor(() => q.passage('A').book === 43 && q.passage('A').verse === 1, 5000, 'walk start');
              const rid = q.panels().find((x) => x.kind === 'reader').id;
              q.activate(rid);
              const bar = await waitFor(() => q.element(rid)?.querySelector('.rd-chainbar[data-chain="' + c.id + '"]'), 10000, 'chain bar');
              const pos1 = bar.querySelector('.rd-chain-pos').textContent;
              click(bar.querySelector('.rd-chain-next'));
              await waitFor(() => q.passage('A').book === 50, 10000, 'next passage');
              const second = q.passage('A');
              const pos2 = await waitFor(() => { const t = q.element(rid)?.querySelector('.rd-chainbar .rd-chain-pos')?.textContent; return t && t !== pos1 && t; }, 10000, 'bar updated').catch(() => null);
              return { pos1, pos2, second };
            `);
            ctx.check('the chain bar shows passage 1 of 3', /1\D+3/.test(r.pos1), r);
            ctx.check('Next moves link group A to Philippians 2:6 and the bar to 2 of 3', r.second.book === 50 && r.second.chapter === 2 && r.second.verse === 6 && /2\D+3/.test(r.pos2 ?? ''), r);
          },
        },
        {
          name: 'reorder a chain and undo',
          async run(ctx) {
            const r = await ctx.page(`
              ${PRE}
              const full = async () => (await invoke('chain_get', { id: S.chain })).members.map((m) => m.id);
              const before = await full();
              q.activate(panel().id);
              click(await waitFor(() => el().querySelector('.ch-member .ch-down'), 10000, 'move down'));
              const after = await waitFor(async () => { const x = await full(); return x[0] !== before[0] && x; }, 10000, 'reordered');
              await undo();
              const undone = await waitFor(async () => { const x = await full(); return x[0] === before[0] && x; }, 10000, 'order undone').catch(() => null);
              const hits = await invoke('chain_at', { from: ${PHIL_2_6}, to: ${PHIL_2_6} });
              return { before, after, undone, place: hits.map((h) => [h.index, h.total]) };
            `);
            ctx.check('moving down swaps the stored order', r.after && r.after[0] === r.before[1] && r.after[1] === r.before[0], r);
            ctx.check('Undo restores the order', JSON.stringify(r.undone) === JSON.stringify(r.before), r);
            ctx.check('Philippians 2:6 is passage 2 of 3 again', JSON.stringify(r.place) === JSON.stringify([[1, 3]]), r);
          },
        },
        {
          name: 'invalid input is refused',
          async run(ctx) {
            const r = await ctx.page(`
              ${PRE}
              const errors = await logErrors(window.__qaXlSeq ?? 0);
              const fails = async (cmd, args) => { try { await invoke(cmd, args); return false; } catch { return true; } };
              const l = (from, to, extra = {}) => ({ input: { from, to, ...extra } });
              const many = Array.from({ length: 301 }, () => ({ range: [${JOHN_1_1}, ${JOHN_1_1}] }));
              const res = {
                canon: await fails('crosslink_create', l([67001001, 67001001], [${GEN_1_1}, ${GEN_1_1}])),
                books: await fails('crosslink_create', l([${GEN_1_1}, ${JOHN_1_1}], [${PHIL_2_6}, ${PHIL_2_6}])),
                self: await fails('crosslink_create', l([${JOHN_1_1}, ${JOHN_1_1}], [${JOHN_1_1}, ${JOHN_1_1}])),
                kind: await fails('crosslink_create', l([${JOHN_1_1}, ${JOHN_1_1}], [${PHIL_2_6}, ${PHIL_2_6}], { kind: "x'); DROP TABLE cross_link; --" })),
                smuggled: await fails('crosslink_create', l([${JOHN_1_1}, ${JOHN_1_1}], [${PHIL_2_6}, ${PHIL_2_6}], { text: 'Werktext' })),
                query: await fails('crosslink_at', { from: ${GEN_1_1}, to: ${JOHN_1_1} }),
                many: await fails('chain_create', { input: { title: 'QA bad', members: many } }),
                member: await fails('chain_create', { input: { title: 'QA bad', members: [{ range: [${JOHN_1_1}, ${JOHN_1_1}], text: 'Werktext' }] } }),
                order: await fails('chain_reorder', { chainId: S.chain, ids: [1, 2] }),
                missing: await fails('chain_get', { id: 987654321 }),
              };
              res.none = !(await invoke('chain_list')).some((c) => c.title === 'QA bad') && !(await at(${PHIL_2_6})).some((x) => x.from[0] === ${JOHN_1_1});
              for (const c of [${JOHN_1_1}, ${GEN_1_1}]) for (const x of await at(c)) await invoke('crosslink_delete', { id: x.id });
              if (S.chain) await invoke('chain_delete', { id: S.chain });
              await resetLayout();
              res.errors = errors;
              return res;
            `);
            ctx.check('passages outside the canon, across books or to themselves are refused', r.canon && r.books && r.self && r.query, r);
            ctx.check('unknown types and smuggled fields are refused', r.kind && r.smuggled && r.member, r);
            ctx.check('more than 300 passages and incomplete orders are refused', r.many && r.order && r.missing, r);
            ctx.check('nothing invalid was stored', r.none, r);
            ctx.check('no window error, failed IPC call or panic before the refusals', r.errors.length === 0, r.errors);
          },
        },
      ],
    },
  ],
};
