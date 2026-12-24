/**
 * Sermon editor depth (FEATURES L64): speaking time, outline structure tools, the illustration
 * library and the passage pane, as a preacher uses them. English UI (the flows start from it);
 * every text the steps match is an aria-label or a class, numbers are compared with the stored
 * document.
 *
 *  - outline: a new sermon on Rom 8:28-39 (KJV) gets three main points, the first with a passage
 *    line that reads John 3:16 aloud; the stored document has them.
 *  - speaking time: the bar shows a total that matches own words plus the read-aloud passages
 *    (their word counts come from `sermon_passage_words`, numbers only) at the English default
 *    rate; a target of 1 minute says "longer than the target"; a rate of 200 and the target are
 *    stored in the document and shorten the estimate.
 *  - structure: decimal numbering shows "1." … "3.", the star marks a main point (stored as
 *    `main`), "Move section down" moves the first section with its sub-item below the second,
 *    one Edit › Undo takes the move back (stored document and editor): a tool action is an undo
 *    entry of its own without any focus change (the window of a CI runner may have none);
 *    collapsing hides the sub-item and expanding shows it again.
 *  - library: the pane says it stays on this device; a new story with a tag and a passage is
 *    saved, found by tag and by passage, inserted as an illustration line that keeps its uid and
 *    names where it comes from; "Used" names this sermon; deleting it and Edit › Undo bring it back.
 *  - passages: the pane lists the sermon text and John 3:16, says how long the read-aloud ones
 *    are, and its button opens the reader at the passage.
 */
const TITLE = 'QA Sermon depth';
const STORY = 'QA Weaver story';
const TAG = 'qa-providence';

const PRE = `
  const q = await qa();
  const S = window.__qaSermon ?? (window.__qaSermon = {});
  const panel = () => (S.pid ? q.element(S.pid) : null);
  const items = () => [...(panel()?.querySelectorAll('li.sermon-item') ?? [])];
  const stored = async () => (await invoke('user_get_document', { id: S.doc })).doc;
  const label = (root, name) => root.querySelector('[aria-label="' + name + '"]');
  const seal = async () => { if (document.activeElement && document.activeElement !== document.body) leave(document.activeElement); await sleep(1600); };
  const undo = async () => { await seal(); await runAction('edit-undo'); };
  const words = (s) => s.split(/\\s+/u).filter((w) => /[\\p{L}\\p{N}]/u.test(w)).length;
`;

export default {
  area: 'sermon',
  covers: { panels: ['sermon'], mcp: [] },
  shallow: [],
  flows: [
    {
      name: 'sermon editor depth: time, structure, library, passages',
      steps: [
        {
          name: 'outline',
          async run(ctx) {
            const r = await ctx.page(`
              await resetLayout();
              ${PRE}
              S.pid = q.open('sermon', {});
              const form = await waitFor(() => panel()?.querySelector('form.study-new'), 10000, 'new sermon form');
              setValue(form.querySelector('input'), 'Rom 8:28-39');
              const version = form.querySelector('select');
              if (version && [...version.options].some((o) => o.value === 'KJV')) setValue(version, 'KJV');
              await sleep(150);
              click(form.querySelector('button[type="submit"]'));
              await waitFor(() => items().length === 1, 10000, 'first line');
              S.doc = q.panels().find((p) => p.id === S.pid)?.params?.documentId ?? null;
              const title = panel().querySelector('input.study-title');
              setValue(title, ${JSON.stringify(TITLE)});
              const lines = [
                ['point', 'God works all things together for good'],
                ['passage', 'Hear the gospel in short'],
                ['point', 'Nothing can separate us'],
                ['point', 'More than conquerors'],
              ];
              for (let i = 0; i < lines.length; i++) {
                const [kind, text] = lines[i];
                if (i > 0) {
                  const add = [...panel().querySelectorAll('.sermon-add-row button')][['point', 'passage', 'illustration', 'note'].indexOf(kind)];
                  click(add);
                  await waitFor(() => items().length === i + 1, 5000, 'line ' + (i + 1));
                }
                const ta = items()[i].querySelector('textarea');
                setValue(ta, text);
              }
              // The passage line reads John 3:16 aloud (a chip); the third point goes back to level 0.
              const passageLine = items()[1];
              click(passageLine.querySelector('.sermon-add-ref'));
              const refInput = await waitFor(() => passageLine.querySelector('.sermon-ref-input'), 5000, 'chip input');
              setValue(refInput, 'John 3:16');
              key(refInput, 'Enter');
              await waitFor(() => passageLine.querySelectorAll('.sermon-chip').length === 1, 5000, 'chip');
              for (const i of [2, 3]) {
                const ta = items()[i].querySelector('textarea');
                for (let k = 0; k < 3; k++) key(ta, 'Tab', { shift: true });
              }
              await seal();
              const doc = await waitFor(async () => { const d = await stored(); return d.items.length === 4 && d.items[1].refs.length === 1 && d.items[2].level === 0 && d.items[3].level === 0 && d; }, 10000, 'stored outline').catch(() => null);
              return { doc: S.doc, version: doc?.version, levels: doc?.items.map((i) => i.kind + i.level), refs: doc?.items[1]?.refs };
            `, 60000);
            ctx.check('a new sermon is created and opened', Number.isInteger(r.doc), r);
            ctx.check('the outline is stored with three main points and a passage line reading John 3:16', JSON.stringify(r.levels) === JSON.stringify(['point0', 'passage1', 'point0', 'point0']) && JSON.stringify(r.refs) === JSON.stringify([{ canonFrom: 43003016, canonTo: 43003016 }]), r);
          },
        },
        {
          name: 'the toolbar keeps its buttons apart',
          async run(ctx) {
            const faults = await ctx.page(`
              ${PRE}
              return toolbarFaults(panel().querySelector('.study-toolbar'), panel().querySelector('.study-toolbar').closest('.sermon-panel'));
            `, 60000);
            ctx.check('in every UI language and width the toolbar buttons lie beside each other and hold their label', faults.length === 0, faults, { faults: faults.length });
          },
        },
        {
          name: 'speaking time',
          async run(ctx) {
            const r = await ctx.page(`
              ${PRE}
              const doc = await stored();
              const counts = await invoke('sermon_passage_words', { version: doc.version, ranges: [[45008028, 45008039], [43003016, 43003016]] });
              const own = doc.items.filter((i) => i.kind !== 'note').reduce((n, i) => n + words(i.text), 0);
              // Sections are rounded to seconds one by one: the shown minutes may differ by one.
              const expect = (wpm) => Math.max(1, Math.round((own + counts[0] + counts[1]) / wpm));
              const bar = await waitFor(() => panel().querySelector('.sermon-timing'), 5000, 'timing bar');
              const total = () => Number((bar.querySelector('.sermon-timing-total strong')?.textContent ?? '').replace(/[^0-9]/g, ''));
              const near = (n, want) => Math.abs(n - want) <= 1;
              const shown = await waitFor(() => near(total(), expect(135)) && total(), 8000, 'total').catch(() => total());
              const [rate, target] = bar.querySelectorAll('input');
              setValue(target, '1');
              key(target, 'Enter');
              const over = await waitFor(() => bar.querySelector('.sermon-target-over')?.textContent, 5000, 'over note').catch(() => null);
              setValue(rate, '200');
              key(rate, 'Enter');
              const faster = await waitFor(() => near(total(), expect(200)) && total() <= shown && total(), 8000, 'faster total').catch(() => total());
              await seal();
              const d = await waitFor(async () => { const x = await stored(); return x.wpm === 200 && x.targetMin === 1 && x; }, 8000, 'stored rate').catch(() => null);
              return { counts, own, shown, want: expect(135), over, faster, wantFaster: expect(200), wpm: d?.wpm, targetMin: d?.targetMin };
            `, 60000);
            ctx.check('the edition answers word counts (numbers only) for the read-aloud passages', Array.isArray(r.counts) && r.counts.every((n) => Number.isInteger(n) && n > 0), r);
            ctx.check('the total is own words plus read-aloud passages at the English default rate', Math.abs(r.shown - r.want) <= 1 && r.shown > 0, r);
            ctx.check('a 1-minute target gently says the sermon is longer', typeof r.over === 'string' && r.over.includes('longer than the target'), r);
            ctx.check('rate and target are stored in the document and change the estimate', r.wpm === 200 && r.targetMin === 1 && Math.abs(r.faster - r.wantFaster) <= 1 && r.faster <= r.shown, r);
          },
        },
        {
          name: 'structure tools',
          async run(ctx) {
            const r = await ctx.page(`
              ${PRE}
              const out = {};
              const numbering = panel().querySelector('.sermon-numbering select');
              setValue(numbering, 'decimal');
              out.numbers = await waitFor(() => { const n = items().map((li) => li.querySelector('.sermon-num').textContent.trim()); return n[0] === '1.' && n; }, 5000, 'decimal numbers').catch(() => items().map((li) => li.querySelector('.sermon-num').textContent.trim()));
              click(label(items()[2], 'Mark as main point'));
              await waitFor(() => items()[2].classList.contains('main'), 5000, 'main point').catch(() => null);
              await seal();
              const d1 = await waitFor(async () => { const d = await stored(); return d.numbering === 'decimal' && d.items[2].main === true && d; }, 8000, 'stored marker').catch(() => null);
              out.storedMarker = !!d1;
              // Move the first section (with its passage line) below the second.
              // A script click moves no focus, like a click in a CI runner's window without focus.
              const active = document.activeElement;
              click(label(items()[0], 'Move section down (Alt+Shift+↓)'));
              out.moved = await waitFor(() => items().map((li) => li.querySelector('textarea').value).join('|') === ['Nothing can separate us', 'God works all things together for good', 'Hear the gospel in short', 'More than conquerors'].join('|'), 5000, 'moved').then(() => true).catch(() => false);
              out.focusKept = document.activeElement === active;
              out.movedStored = await waitFor(async () => (await stored()).items[0].text === 'Nothing can separate us', 8000, 'stored move').then(() => true).catch(() => false);
              // One Edit › Undo takes the move back.
              await undo();
              out.undone = await waitFor(async () => (await stored()).items[0].text === 'God works all things together for good', 10000, 'move undone').then(() => true).catch(() => false);
              out.undoneShown = await waitFor(() => items()[0]?.querySelector('textarea').value === 'God works all things together for good', 8000, 'editor after undo').then(() => true).catch(() => false);
              out.afterUndo = { items: items().length, stored: (await stored()).items.length };
              out.hasFocus = document.hasFocus();
              // Collapse hides the sub-item, expanding shows it again.
              const collapse = () => items()[0]?.querySelector('.sermon-collapse') ?? null;
              out.collapseButton = !!collapse();
              if (collapse()) {
                click(collapse());
                out.collapsed = await waitFor(() => items().length === 3, 5000, 'collapsed').then(() => true).catch(() => false);
                click(collapse());
                out.expanded = await waitFor(() => items().length === 4, 5000, 'expanded').then(() => true).catch(() => false);
              }
              await seal();
              return out;
            `, 90000);
            ctx.check('decimal numbering numbers the main points 1. 2. 3.', JSON.stringify(r.numbers) === JSON.stringify(['1.', '', '2.', '3.']), r);
            ctx.check('the main-point marker is stored with the numbering style', r.storedMarker === true, r);
            ctx.check('"Move section down" moves a main point with its sub-item (editor and store)', r.moved && r.movedStored, r);
            ctx.check('collapsing hides the sub-items, expanding shows them', r.collapsed === true && r.expanded === true, r, { collapseButton: r.collapseButton, collapsed: r.collapsed ?? null, expanded: r.expanded ?? null });
            ctx.check('Edit › Undo takes the section move back', r.undone && r.undoneShown, r, {
              undone: r.undone, undoneShown: r.undoneShown, items: r.afterUndo.items, storedItems: r.afterUndo.stored, focusKept: r.focusKept, hasFocus: r.hasFocus,
            });
          },
        },
        {
          name: 'illustration library',
          async run(ctx) {
            const r = await ctx.page(`
              ${PRE}
              const out = {};
              click([...panel().querySelectorAll('.sermon-pane-toggle')][1]);
              const lib = await waitFor(() => panel().querySelector('.sermon-library'), 5000, 'library pane');
              out.local = lib.querySelector('.sermon-lib-local')?.textContent ?? '';
              click([...lib.querySelectorAll('.sermon-pane-head button')][0]);
              const form = await waitFor(() => lib.querySelector('form.sermon-lib-form'), 5000, 'new form');
              const [title, source, tags, passages] = form.querySelectorAll('input');
              setValue(form.querySelector('select'), 'story');
              setValue(title, ${JSON.stringify(STORY)});
              setValue(form.querySelector('textarea'), 'The weaver works from the back; we see only knots.');
              setValue(source, 'own experience');
              setValue(tags, ${JSON.stringify(TAG)});
              setValue(passages, 'Rom 8:28');
              await sleep(150);
              click(form.querySelector('button[type="submit"]'));
              const page = await waitFor(async () => { const p = await invoke('illustration_search', { query: { text: '', tag: ${JSON.stringify(TAG)}, ranges: [], limit: 10, offset: 0 } }); return p.total === 1 && p; }, 8000, 'stored story').catch(() => null);
              const it = page?.items[0];
              S.ill = it?.id;
              S.uid = it?.uid;
              out.stored = it ? { kind: it.kind, tags: it.tags, passages: it.passages, source: it.source } : null;
              out.byPassage = (await invoke('illustration_search', { query: { text: '', tag: null, ranges: [[45008000, 45008999]], limit: 10, offset: 0 } })).items.some((x) => x.uid === S.uid);
              // Search in the pane by tag, then insert after the first line.
              const search = lib.querySelector('form.sermon-lib-search');
              await waitFor(() => [...search.querySelectorAll('option')].some((o) => o.value === ${JSON.stringify(TAG)}), 5000, 'tag option').catch(() => null);
              setValue(search.querySelector('select'), ${JSON.stringify(TAG)});
              search.requestSubmit();
              const entry = await waitFor(() => { const e = [...lib.querySelectorAll('li.sermon-lib-entry')]; return e.length === 1 && e[0].dataset.uid === S.uid && e[0]; }, 8000, 'found by tag').catch(() => null);
              out.found = !!entry;
              // "Insert" goes after the line last entered (its focus event), also without window focus.
              enter(items()[0].querySelector('textarea'));
              const before = items().length;
              click(entry.querySelector('.sermon-lib-actions .sermon-action'));
              await waitFor(() => items().length === before + 1, 5000, 'inserted line');
              const line = items()[1];
              out.line = { kind: line.className.includes('kind-illustration'), text: line.querySelector('textarea').value };
              out.origin = await waitFor(() => line.querySelector('.sermon-origin')?.textContent, 8000, 'origin line').catch(() => null);
              await seal();
              const d = await waitFor(async () => { const x = await stored(); return x.items[1]?.illustration === S.uid && x; }, 8000, 'stored link').catch(() => null);
              out.linked = !!d;
              // "Used" names this sermon.
              click([...entry.querySelectorAll('.sermon-lib-actions button')].find((b) => b.hasAttribute('aria-expanded')));
              out.used = await waitFor(() => entry.querySelector('.sermon-lib-uses')?.textContent, 8000, 'uses').catch(() => null);
              // Delete, then Edit › Undo brings it back.
              click(label(entry, 'Delete'));
              const confirm = await waitFor(() => entry.querySelector('button.note-delete.confirm'), 5000, 'confirm');
              click(confirm);
              out.deleted = await waitFor(async () => (await invoke('illustration_search', { query: { text: '', tag: ${JSON.stringify(TAG)}, ranges: [], limit: 10, offset: 0 } })).total === 0, 8000, 'deleted').then(() => true).catch(() => false);
              await undo();
              out.restored = await waitFor(async () => { const p = await invoke('illustration_search', { query: { text: '', tag: ${JSON.stringify(TAG)}, ranges: [], limit: 10, offset: 0 } }); return p.items[0]?.uid === S.uid && p.items[0].passages.length === 1; }, 8000, 'restored').then(() => true).catch(() => false);
              if (out.restored) S.ill = (await invoke('illustration_search', { query: { text: '', tag: ${JSON.stringify(TAG)}, ranges: [], limit: 10, offset: 0 } })).items[0].id;
              return out;
            `, 90000);
            ctx.check('the library says it stays on this device and is in backups', r.local.includes('stays on this device') && r.local.includes('backups'), r);
            ctx.check('a new story is stored with kind, tag, passage and source', r.stored?.kind === 'story' && JSON.stringify(r.stored?.tags) === JSON.stringify([TAG]) && JSON.stringify(r.stored?.passages) === '[[45008028,45008028]]' && r.stored?.source === 'own experience', r);
            ctx.check('it is found by tag (pane) and by passage (Rom 8)', r.found && r.byPassage, r);
            ctx.check('"Insert" adds an illustration line with its text after the focused line', r.line?.kind && r.line?.text.startsWith('The weaver works'), r);
            ctx.check('the line keeps the illustration uid and names where it comes from', r.linked && typeof r.origin === 'string' && r.origin.includes(STORY), r);
            ctx.check('"Used" names the sermon that uses it', typeof r.used === 'string' && r.used.includes(TITLE), r);
            ctx.check('deleting it and Edit › Undo bring it back with its passage', r.deleted && r.restored, r);
          },
        },
        {
          name: 'passage pane',
          async run(ctx) {
            const r = await ctx.page(`
              ${PRE}
              const toggles = [...panel().querySelectorAll('.sermon-pane-toggle')];
              click(toggles[0]);
              const pane = await waitFor(() => panel().querySelector('.sermon-passages'), 5000, 'passage pane');
              const rows = [...pane.querySelectorAll('li.sermon-passage-row')];
              const keys = rows.map((li) => li.dataset.range);
              const john = rows.find((li) => li.dataset.range === '43003016-43003016');
              const aloud = john?.textContent ?? '';
              q.setPassage('A', { book: 1, chapter: 1 });
              await sleep(200);
              click(john.querySelector('button'));
              const reader = await waitFor(() => q.panels().find((p) => p.kind === 'reader'), 5000, 'reader').catch(() => null);
              const at = await waitFor(() => { const p = q.passage('A'); return p.book === 43 && p; }, 5000, 'reader at John 3:16').catch(() => q.passage('A'));
              // Clean up: sermon, illustrations made here.
              for (const it of (await invoke('illustration_search', { query: { text: 'QA ', tag: null, ranges: [], limit: 100, offset: 0 } })).items) await invoke('illustration_delete', { id: it.id }).catch(() => null);
              await resetLayout();
              if (S.doc != null) await invoke('user_delete_document', { id: S.doc }).catch(() => null);
              delete window.__qaSermon;
              return { keys, aloud, reader: !!reader, at };
            `, 60000);
            ctx.check('the pane lists the sermon text and John 3:16', r.keys.includes('45008028-45008039') && r.keys.includes('43003016-43003016'), r);
            ctx.check('a read-aloud passage says how many words it has', /read aloud · \d+ words/.test(r.aloud), r);
            ctx.check('its button opens the reader at the passage', r.reader === true && r.at?.book === 43 && r.at?.chapter === 3 && r.at?.verse === 16, r);
          },
        },
      ],
    },
  ],
};
