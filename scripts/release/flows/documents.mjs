/**
 * Documents the user composes and prints: PDF typesetting, the book builder and the Bible study
 * builder. English UI (the flows start from it); the steps match classes, data and aria attributes
 * and compare with the stored data (IPC). The native save panel is never driven: the export buttons
 * are only checked for being enabled, and made-up save tickets are refused. Every flow removes what
 * it created.
 *
 *  - pdf: without passages the form asks for them and cannot save; an unrecognised passage stays a
 *    problem; "John 3:16-18" in KJV shows its chip and a typeset preview; the comparison template
 *    takes at least two editions and typesets again; the word-study template asks for a Strong
 *    number and typesets G26; an unknown template and a made-up save ticket are refused.
 *  - book builder: a new book is listed and chosen; a heading and "John 3:16-18" become blocks (an
 *    unrecognised passage is refused) and the preview typesets them; a removed block and the
 *    deleted book come back with Edit › Undo; adding to no book or an unknown book is refused.
 *  - study: an unrecognised passage is refused in the form; "John 3:16-18" (KJV) creates a study
 *    with the passage text, sections and questions; an added question and a new title are saved;
 *    deleting it asks first and Undo brings it back; spans over three chapters or two books and
 *    unknown document kinds are refused.
 *
 * Only references, titles the flows wrote, ids and counts reach the runner (no work quotes).
 */
const PRE = `
  const q = await qa();
  const panelOf = (kind) => q.panels().find((x) => x.kind === kind);
  const el = (kind) => { const p = panelOf(kind); return p ? q.element(p.id) : null; };
  const params = (kind) => panelOf(kind)?.params ?? {};
  const undo = () => appUndo();
  const fails = async (cmd, args) => { try { await invoke(cmd, args); return false; } catch { return true; } };
  const byText = (root, sel, re) => [...root.querySelectorAll(sel)].find((b) => re.test(b.textContent.trim())) ?? null;
  const num = (s) => { const m = String(s ?? '').match(/\\d+/); return m ? Number(m[0]) : null; };
`;

const BOOK = 'QA book';
const STUDY = 'QA study';

export default {
  area: 'documents',
  covers: { panels: ['pdf', 'bookbuilder', 'study'], mcp: [] },
  shallow: [],
  flows: [
    {
      name: 'pdf: passages, editions, templates, preview',
      steps: [
        {
          name: 'a study folder of John 3:16-18',
          async run(ctx) {
            const r = await ctx.page(`
              await resetLayout();
              ${PRE}
              window.__qaPdfSeq = await logSeq();
              q.open('pdf', {}, { reuse: true });
              const root = await waitFor(() => el('pdf')?.querySelector('.pdf-form') && el('pdf'), 10000, 'pdf form');
              const field = (label) => [...root.querySelectorAll('label.pdf-field')].find((l) => l.querySelector(':scope > span')?.textContent.trim() === label)?.querySelector('input');
              const hint = () => root.querySelector('.pdf-preview > .pdf-hint:not(.error)')?.textContent.trim() ?? '';
              const empty = { hint: hint(), save: root.querySelector('.pdf-primary').disabled };
              setValue(field('Passages'), 'Xyzzy 99');
              await sleep(200);
              const bad = { hint: hint(), chips: root.querySelectorAll('.pdf-chip').length, save: root.querySelector('.pdf-primary').disabled };
              setValue(field('Passages'), 'John 3:16-18');
              await waitFor(() => [...root.querySelectorAll('.pdf-versions input')].length > 1, 10000, 'editions');
              // Uncheck every other edition first (the template takes at most four), then KJV.
              const boxes = () => [...root.querySelectorAll('.pdf-versions label.pdf-check')].map((l) => [l.querySelector('.pdf-version-code')?.textContent.trim(), l.querySelector('input')]);
              for (const [code, box] of boxes()) if (code !== 'KJV' && box.checked) click(box);
              for (const [code, box] of boxes()) if (code === 'KJV' && !box.checked) click(box);
              const chip = root.querySelector('.pdf-chip')?.textContent.trim();
              const pages = await waitFor(() => root.querySelectorAll('.pdf-pages img.pdf-page').length > 0 && root.querySelector('.pdf-preview').getAttribute('aria-busy') === 'false' && root.querySelectorAll('.pdf-pages img.pdf-page').length, 60000, 'preview');
              return {
                empty, bad, chip, pages,
                checked: [...root.querySelectorAll('.pdf-versions label.pdf-check')].filter((l) => l.querySelector('input').checked).map((l) => l.querySelector('.pdf-version-code').textContent.trim()),
                count: num(root.querySelector('.pdf-preview-bar span')?.textContent),
                save: root.querySelector('.pdf-primary').disabled,
                error: root.querySelector('.pdf-preview .error')?.textContent ?? null,
              };
            `, 90000);
            ctx.check('without passages the form asks for them and cannot save', /Enter passages/.test(r.empty.hint) && r.empty.save === true, r.empty);
            ctx.check('an unrecognised passage stays a problem', /Enter passages/.test(r.bad.hint) && r.bad.chips === 0 && r.bad.save === true, r.bad);
            ctx.check('"John 3:16-18" in KJV shows its chip', /John 3:16.18/.test(r.chip ?? '') && JSON.stringify(r.checked) === '["KJV"]', r);
            ctx.check('the preview is typeset and saving is possible', r.pages > 0 && r.count >= r.pages && r.save === false && r.error === null, r);
          },
        },
        {
          name: 'comparison and word-study templates',
          async run(ctx) {
            const r = await ctx.page(`
              ${PRE}
              const root = el('pdf');
              const img = () => root.querySelector('.pdf-pages img.pdf-page')?.getAttribute('src');
              const ready = () => root.querySelector('.pdf-preview').getAttribute('aria-busy') === 'false' && root.querySelectorAll('.pdf-pages img.pdf-page').length > 0;
              const tpl = (name) => byText(root, '.pdf-templates [role="radio"]', new RegExp('^' + name));
              const first = img();
              click(tpl('Comparison table'));
              const cmp = await waitFor(() => tpl('Comparison table').getAttribute('aria-checked') === 'true' && ready() && img() !== first && img(), 60000, 'comparison preview').then(() => true).catch(() => false);
              const editions = [...root.querySelectorAll('.pdf-versions input')].filter((x) => x.checked).length;
              click(tpl('Word study'));
              // The field renders after the click's update (a microtask later), not within click().
              const field = await waitFor(() => [...root.querySelectorAll('label.pdf-field')].find((l) => l.querySelector(':scope > span')?.textContent.trim() === 'Strong number')?.querySelector('input'), 5000, 'Strong number field');
              setValue(field, 'X1');
              await sleep(200);
              const strongHint = root.querySelector('.pdf-preview > .pdf-hint:not(.error)')?.textContent.trim();
              setValue(field, 'G26');
              const ws = await waitFor(() => !root.querySelector('.pdf-preview > .pdf-hint:not(.error)') && ready(), 60000, 'word study preview').then(() => true).catch(() => false);
              return { cmp, editions, strongHint, ws, template: params('pdf').template, error: root.querySelector('.pdf-preview .error')?.textContent ?? null };
            `, 150000);
            ctx.check('the comparison template takes at least two editions and typesets', r.cmp && r.editions >= 2, r);
            ctx.check('the word-study template asks for a Strong number', /Enter a Strong number/.test(r.strongHint ?? ''), r);
            ctx.check('G26 is typeset as a word study', r.ws && r.template === 'wordStudy' && r.error === null, r);
          },
        },
        {
          name: 'refused input',
          async run(ctx) {
            const r = await ctx.page(`
              ${PRE}
              const errors = await logErrors(window.__qaPdfSeq ?? 0);
              const data = { passages: [{ from: 43003016, to: 43003018 }], versions: ['KJV'] };
              const options = { paper: 'a4', marginMm: 22, fontSize: 10.5, columns: 1, toc: false, lang: 'en' };
              const res = {
                template: await fails('pdf_render', { template: 'ransomNote', data, options, slot: 'qa' }),
                ticket: await fails('pdf_save', { template: 'studyFolder', data, options, ticket: 'made-up-ticket' }),
              };
              await resetLayout();
              return { errors, ...res };
            `, 60000);
            ctx.check('an unknown template is refused', r.template, r);
            ctx.check('a made-up save ticket is refused', r.ticket, r);
            ctx.check('no window error, failed IPC call or panic before the refusals', r.errors.length === 0, r.errors);
          },
        },
      ],
    },
    {
      name: 'book builder: book, blocks, preview, undo',
      steps: [
        {
          name: 'a new book with a heading and a passage',
          async run(ctx) {
            const r = await ctx.page(`
              await resetLayout();
              ${PRE}
              window.__qaBookSeq = await logSeq();
              for (const p of await invoke('book_projects')) if (p.title === ${JSON.stringify(BOOK)}) await invoke('book_project_delete', { id: p.id });
              q.open('bookbuilder', {}, { reuse: true });
              const root = await waitFor(() => el('bookbuilder')?.querySelector('form.bb-create') && el('bookbuilder'), 10000, 'book builder');
              const create = root.querySelector('form.bb-create');
              setValue(create.querySelector('input'), ${JSON.stringify(BOOK)});
              await sleep(100);
              create.requestSubmit();
              const book = await waitFor(async () => (await invoke('book_projects')).find((p) => p.title === ${JSON.stringify(BOOK)}), 10000, 'stored book');
              window.__qaBook = book.id;
              await waitFor(() => root.querySelector('.bb-main .bb-title')?.textContent.trim() === ${JSON.stringify(BOOK)}, 5000, 'book chosen');
              const blocks = async () => invoke('book_blocks', { projectId: book.id });
              click(byText(root, '.bb-add .bb-button', /^Heading$/));
              await waitFor(async () => (await blocks()).length === 1, 5000, 'heading block');
              const refs = root.querySelector('.bb-add-refs');
              setValue(refs, 'Xyzzy 99');
              await sleep(50);
              refs.closest('form').requestSubmit();
              const invalid = await waitFor(() => refs.getAttribute('aria-invalid') === 'true' && /No passage recognised/.test(root.querySelector('.bb-add').textContent), 3000, 'refused passage').then(() => true).catch(() => false);
              setValue(refs, 'John 3:16-18');
              await sleep(50);
              refs.closest('form').requestSubmit();
              const stored = await waitFor(async () => { const b = await blocks(); return b.length === 2 && b; }, 5000, 'passage block');
              await waitFor(() => root.querySelectorAll('.bb-list .bb-block').length === 2, 5000, 'two blocks shown');
              const pages = await waitFor(() => root.querySelector('.bb-preview')?.getAttribute('aria-busy') === 'false' && root.querySelectorAll('.bb-pages img.bb-page').length, 60000, 'preview').catch(() => 0);
              return {
                listed: !!byText(root, '.bb-books .bb-book .bb-book-title', /^QA book$/),
                invalid,
                kinds: [...root.querySelectorAll('.bb-list .bb-block')].map((b) => [...b.classList].find((c) => c.startsWith('kind-'))),
                stored: stored.map((b) => b.data.kind),
                pages,
                export: !root.querySelector('.bb-actions .bb-primary').disabled,
              };
            `, 90000);
            ctx.check('a new book is stored, listed and chosen', r.listed, r);
            ctx.check('an unrecognised passage is refused', r.invalid, r);
            ctx.check('a heading and the passage become blocks', JSON.stringify(r.kinds) === '["kind-heading","kind-bible"]' && JSON.stringify(r.stored) === '["heading","bible"]', r);
            ctx.check('the preview typesets the book and export is possible', r.pages > 0 && r.export, r);
          },
        },
        {
          name: 'remove a block, delete the book, undo',
          async run(ctx) {
            const r = await ctx.page(`
              ${PRE}
              const id = window.__qaBook;
              const root = el('bookbuilder');
              const blocks = async () => invoke('book_blocks', { projectId: id }).catch(() => null);
              const heading = [...root.querySelectorAll('.bb-list .bb-block')].find((b) => b.classList.contains('kind-heading'));
              click(heading.querySelector('.bb-block-head [aria-label="Remove block"]'));
              const removed = await waitFor(async () => (await blocks())?.length === 1, 5000, 'removed').then(() => true).catch(() => false);
              await undo();
              const back = await waitFor(async () => (await blocks())?.length === 2, 10000, 'block back').then(() => true).catch(() => false);
              click(root.querySelector('.bb-head [aria-label="Delete book"]'));
              const confirm = await waitFor(() => root.querySelector('.bb-head .bb-danger'), 5000, 'confirm').catch(() => null);
              const still = (await invoke('book_projects')).some((p) => p.id === id);
              if (confirm) click(confirm);
              const gone = await waitFor(async () => !(await invoke('book_projects')).some((p) => p.id === id), 5000, 'deleted').then(() => true).catch(() => false);
              await undo();
              const restored = await waitFor(async () => (await invoke('book_projects')).some((p) => p.id === id) && (await blocks())?.length === 2, 10000, 'book back').then(() => true).catch(() => false);
              return { removed, back, asked: !!confirm, still, gone, restored };
            `);
            ctx.check('a removed block comes back with Edit › Undo', r.removed && r.back, r);
            ctx.check('deleting the book asks first, then deletes it', r.asked && r.still && r.gone, r);
            ctx.check('Edit › Undo brings the book back with its blocks', r.restored, r);
          },
        },
        {
          name: 'refused input',
          async run(ctx) {
            const r = await ctx.page(`
              ${PRE}
              const errors = await logErrors(window.__qaBookSeq ?? 0);
              const res = {
                none: await fails('book_blocks_add', { projectId: null, newTitle: null, at: null, blocks: [] }),
                unknown: await fails('book_blocks_add', { projectId: 987654321, newTitle: null, at: null, blocks: [] }),
                ticket: await fails('book_save_pdf', { projectId: window.__qaBook ?? 0, ticket: 'made-up-ticket' }),
              };
              await invoke('book_project_delete', { id: window.__qaBook }).catch(() => undefined);
              await resetLayout();
              return { errors, ...res };
            `, 60000);
            ctx.check('adding to no book or an unknown book is refused', r.none && r.unknown, r);
            ctx.check('a made-up save ticket is refused', r.ticket, r);
            ctx.check('no window error, failed IPC call or panic before the refusals', r.errors.length === 0, r.errors);
          },
        },
      ],
    },
    {
      name: 'Bible study builder: create, edit, delete, undo',
      steps: [
        {
          name: 'create a study of John 3:16-18',
          async run(ctx) {
            const r = await ctx.page(`
              await resetLayout({ book: 43, chapter: 3, verse: 16 });
              ${PRE}
              window.__qaStudySeq = await logSeq();
              const studies = async () => invoke('user_list_documents', { filter: { tag: null, folderId: null, kind: 'study' } });
              const before = (await studies()).map((d) => d.id);
              q.open('study', {}, { reuse: true });
              const form = await waitFor(() => el('study')?.querySelector('form.study-new'), 10000, 'new study form');
              const input = form.querySelector('input');
              setValue(input, 'Xyzzy 99');
              await sleep(50);
              form.requestSubmit();
              const bad = await waitFor(() => /Passage not recognised/.test(form.textContent), 5000, 'refused passage').then(() => true).catch(() => false);
              setValue(input, 'John 3:16-18');
              const [version, lang] = form.querySelectorAll('select');
              await waitFor(() => [...version.options].some((o) => o.value === 'KJV'), 10000, 'editions');
              setValue(version, 'KJV');
              setValue(lang, 'en');
              await sleep(100);
              form.requestSubmit();
              const doc = await waitFor(async () => (await studies()).find((d) => !before.includes(d.id)), 15000, 'stored study');
              window.__qaStudy = doc.id;
              const root = el('study');
              await waitFor(() => root.querySelector('.study-editor .study-text'), 15000, 'passage text');
              const full = await invoke('user_get_document', { id: doc.id });
              const questions = full.doc.sections.reduce((n, s) => n + (s.questions?.length ?? 0), 0);
              return {
                bad,
                passage: full.doc.passage, version: full.doc.version, kind: full.kind,
                text: (root.querySelector('.study-editor .study-text')?.textContent ?? '').trim().length,
                sections: root.querySelectorAll('.study-body .study-section').length,
                shown: root.querySelectorAll('.study-body .study-q').length,
                questions,
                listed: !!root.querySelector('.study-list .study-item.active'),
              };
            `, 60000);
            ctx.check('an unrecognised passage is refused in the form', r.bad, r);
            ctx.check('the study is stored for John 3:16-18 in KJV', r.kind === 'study' && r.passage?.canonFrom === 43003016 && r.passage.canonTo === 43003018 && r.version === 'KJV', r);
            ctx.check('the editor shows the passage, its sections and questions', r.text > 0 && r.sections >= 3 && r.questions > 0 && r.shown === r.questions && r.listed, r);
          },
        },
        {
          name: 'the toolbar keeps its buttons apart',
          async run(ctx) {
            const faults = await ctx.page(`
              ${PRE}
              return toolbarFaults(el('study').querySelector('.study-toolbar'), el('study').querySelector('.study-toolbar').closest('.study-panel'));
            `, 60000);
            ctx.check('in every UI language and width the toolbar buttons lie beside each other and hold their label', faults.length === 0, faults, { faults: faults.length });
          },
        },
        {
          name: 'add a question, rename, saved',
          async run(ctx) {
            const r = await ctx.page(`
              ${PRE}
              const id = window.__qaStudy;
              const root = el('study');
              const stored = async () => { const d = await invoke('user_get_document', { id }); return { title: d.title, n: d.doc.sections.reduce((n, s) => n + (s.questions?.length ?? 0), 0) }; };
              const n0 = (await stored()).n;
              click(root.querySelector('.study-body .study-add'));
              const shown = await waitFor(() => root.querySelectorAll('.study-body .study-q').length === n0 + 1, 5000, 'question added').then(() => true).catch(() => false);
              setValue(root.querySelector('.study-title'), ${JSON.stringify(STUDY)});
              root.querySelector('.study-title').dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
              const saved = await waitFor(async () => { const s = await stored(); return s.title === ${JSON.stringify(STUDY)} && s.n === n0 + 1 && s; }, 15000, 'saved').catch(() => null);
              const listed = await waitFor(() => byText(root, '.study-list .study-item', /QA study/), 10000, 'listed').then(() => true).catch(() => false);
              return { n0, shown, saved, listed };
            `, 60000);
            ctx.check('"Add question" adds a question', r.shown, r);
            ctx.check('the question and the new title are saved and listed', r.saved !== null && r.listed, r);
          },
        },
        {
          name: 'delete, undo and refused input',
          async run(ctx) {
            const r = await ctx.page(`
              ${PRE}
              const id = window.__qaStudy;
              const root = el('study');
              const exists = async () => (await invoke('user_list_documents', { filter: { tag: null, folderId: null, kind: 'study' } })).some((d) => d.id === id);
              click(root.querySelector('.study-toolbar [aria-label="Delete Bible study"]'));
              const confirm = await waitFor(() => root.querySelector('.study-toolbar .note-delete.confirm'), 5000, 'confirm').catch(() => null);
              const still = await exists();
              if (confirm) click(confirm);
              const gone = await waitFor(async () => !(await exists()), 5000, 'deleted').then(() => true).catch(() => false);
              const form = await waitFor(() => root.querySelector('form.study-new'), 5000, 'new form again').then(() => true).catch(() => false);
              await undo();
              const back = await waitFor(async () => exists(), 10000, 'undone').then(() => true).catch(() => false);
              const errors = await logErrors(window.__qaStudySeq ?? 0);
              const res = {
                span: await fails('study_sources', { canonFrom: 43001001, canonTo: 43005001, uiLang: 'en' }),
                books: await fails('study_sources', { canonFrom: 43021001, canonTo: 44001001, uiLang: 'en' }),
                kind: await fails('user_create_document', { title: 'QA bad', doc: {}, tags: [], kind: 'ransom', folderId: null }),
              };
              res.none = !(await invoke('user_list_documents', { filter: { tag: null, folderId: null, kind: null } })).some((d) => d.title === 'QA bad');
              await resetLayout();
              await invoke('user_delete_document', { id }).catch(() => undefined);
              return { asked: !!confirm, still, gone, form, back, errors, ...res };
            `);
            ctx.check('deleting the study asks first, then deletes it', r.asked && r.still && r.gone && r.form, r);
            ctx.check('Edit › Undo brings the study back', r.back, r);
            ctx.check('spans over three chapters or two books and unknown document kinds are refused', r.span && r.books && r.kind, r);
            ctx.check('nothing invalid was stored', r.none, r);
            ctx.check('no window error, failed IPC call or panic before the refusals', r.errors.length === 0, r.errors);
          },
        },
      ],
    },
  ],
};
