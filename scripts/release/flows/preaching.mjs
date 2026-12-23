/**
 * Preaching log (N20) and the session log of a presentation (A4), as the feature's author wrote
 * the steps. The flow switches the UI to German (the author's inputs: "Röm 8; Joh 3,16", "Raków");
 * every text it expects is taken from the table of the UI language in effect (`TEXTS`), so the
 * same steps run in English too.
 *
 *  - empty state: Tools › Preaching Log on a fresh profile shows the empty text.
 *  - add entry: title "Advent", 29 Nov 2026, Raków, "Röm 8; Joh 3,16" → listed with the long
 *    localized references, date and place; stored with both passages.
 *  - duplicate hint: a second entry with "Röm 8,28" shows the earlier use (date, Raków, „Advent“)
 *    before it is saved.
 *  - search: "Röm 8" lists both, "Gen 1" shows the no-hit text, clearing lists all again.
 *  - edit and delete undo: a changed title comes back with Edit › Undo, a deleted entry too
 *    (checked in the list and in the store).
 *  - sermon hint: a new sermon on Röm 8 shows the hint right under its passage chip.
 *  - presentation: a deck of a title, a verse (Röm 8,28) and a work-quote slide presented for
 *    ~35 s (the recorder keeps sessions of at least 30 s; its clock is `Date.now`, bound when the
 *    app starts, so the wait is real) and ended: the log opens with the session dialog; chapters
 *    start at 00:00:00; the quote is logged as "author, work" and its text appears nowhere.
 *  - session dialog: title and place saved; each copy button hands exactly the shown text to the
 *    clipboard and the dialog says "copied"; a clipboard that refuses the write is said as an alert
 *    and blocks nothing; "Save as verse list" makes a list with the passage, and one Undo removes it.
 *    The clipboard is a stand-in (the text handed to `navigator.clipboard.writeText` is what the
 *    button does): WebKit (macOS, Linux) refuses writes from script clicks (no user gesture),
 *    WebView2 refuses them in a window without focus, and a CI runner has no clipboard to read back.
 *    The system clipboard is read back only where that is proven: a local run on Windows with the
 *    window focused (`ROUND_TRIP`).
 */

/** Read the copied text back from the system clipboard: only in a local run on Windows (see above). */
const ROUND_TRIP = process.platform === 'win32' && process.env.GITHUB_ACTIONS !== 'true';

/** Expected texts per UI language (src/panels/preachinglog/texts.ts, slides/texts.ts). */
const TEXTS = {
  de: {
    locale: 'de-DE',
    entry: 'Röm 8; Joh 3,16',
    second: 'Röm 8,28',
    search: 'Röm 8',
    none: 'Gen 1',
    refs: 'Römer 8; Johannes 3,16',
    ref828: 'Römer 8,28',
    ref8: 'Römer 8',
    gen1: '1. Mose 1',
    empty: 'Noch keine Einträge.',
    earlierPlace: '{ref} wurde schon am {date} in {place} verwendet: „{title}“.',
    noHits: 'Kein Eintrag mit {ref}.',
    edit: 'Bearbeiten',
    delete: 'Löschen',
    open: 'Öffnen',
    present: 'Vortragen',
    saved: 'Gespeichert.',
    copied: 'In die Zwischenablage kopiert.',
    copyFailed: 'Konnte nicht in die Zwischenablage kopieren.',
  },
  en: {
    locale: 'en-GB',
    entry: 'Rom 8; John 3:16',
    second: 'Rom 8:28',
    search: 'Rom 8',
    none: 'Gen 1',
    refs: 'Romans 8; John 3:16',
    ref828: 'Romans 8:28',
    ref8: 'Romans 8',
    gen1: 'Genesis 1',
    empty: 'No entries yet.',
    earlierPlace: '{ref} was already used on {date} in {place}: “{title}”.',
    noHits: 'No entry with {ref}.',
    edit: 'Edit',
    delete: 'Delete',
    open: 'Open',
    present: 'Present',
    saved: 'Saved.',
    copied: 'Copied to the clipboard.',
    copyFailed: 'Could not copy to the clipboard.',
  },
};

const FIRST = 'Advent';
const SECOND = 'Hoffnung';
const PLACE = 'Raków';
const DECK = 'QA Predigtbuch';
const RENAMED = 'Advent-Gottesdienst';

const PRE = `
  const q = await qa();
  const lang = q.settings().uiLang;
  const T = ${JSON.stringify(TEXTS)}[lang];
  if (!T) throw new Error('no expected texts for UI language ' + lang);
  const fmt = (s, v) => s.replace(/\\{(\\w+)\\}/g, (_, k) => String(v[k]));
  const el = () => { const p = q.panels().find((x) => x.kind === 'preachinglog'); return p ? q.element(p.id) : null; };
  const stored = async (ranges = []) => (await invoke('preaching_list', { ranges, limit: 200, offset: 0 })).entries;
  const byTitle = async (title) => (await stored()).find((e) => e.title === title) ?? null;
  const items = () => [...(el()?.querySelectorAll('li.pl-entry') ?? [])];
  const entryLi = (title) => items().find((li) => li.querySelector('.pl-entry-title')?.textContent === title) ?? null;
  const dateOf = (ms) => new Intl.DateTimeFormat(T.locale, { day: 'numeric', month: 'numeric', year: 'numeric' }).format(new Date(ms));
  const undo = () => appUndo();
  const fill = async (form, { title, day, place, refs }) => {
    const [t, d, p] = form.querySelectorAll('.pl-row input');
    const r = form.querySelector(':scope > label.pl-field input');
    if (title != null) setValue(t, title);
    if (day != null) setValue(d, day);
    if (place != null) setValue(p, place);
    if (refs != null) setValue(r, refs);
    await sleep(200);
  };
  const S = window.__qaPreach ?? (window.__qaPreach = {});
`;

export default {
  area: 'preaching',
  covers: { panels: ['preachinglog'], mcp: [] },
  shallow: [],
  flows: [
    {
      name: 'preaching log: entries, duplicate hint, search, undo',
      steps: [
        {
          name: 'empty state',
          async run(ctx) {
            const r = await ctx.page(`
              const q0 = await qa();
              await resetLayout();
              q0.run('lang-de');
              await waitFor(() => document.documentElement.lang === 'de', 5000, 'German UI');
              ${PRE}
              const menu = q.actions().includes('panel-preachinglog');
              q.run('panel-preachinglog');
              await waitFor(() => el(), 10000, 'preaching log panel').catch(() => null);
              await settle();
              const total = (await invoke('preaching_list', { ranges: [], limit: 200, offset: 0 })).total;
              return { lang, menu, panel: !!el(), total, empty: (el()?.textContent ?? '').includes(T.empty) };
            `);
            ctx.check('Tools › Preaching Log is a menu action', r.menu === true, r);
            ctx.check('the action opens the preaching log', r.panel === true, r);
            ctx.check('a fresh profile shows the empty-state text', r.total === 0 && r.empty === true, r);
          },
        },
        {
          name: 'add entry',
          async run(ctx) {
            const r = await ctx.page(`
              ${PRE}
              click(el().querySelector('button.pl-primary[aria-expanded]'));
              const form = await waitFor(() => el().querySelector('form.pl-form'), 5000, 'entry form');
              await fill(form, { title: ${JSON.stringify(FIRST)}, day: '2026-11-29', place: ${JSON.stringify(PLACE)}, refs: T.entry });
              click(form.querySelector('button[type="submit"]'));
              const e = await waitFor(() => byTitle(${JSON.stringify(FIRST)}), 8000, 'stored entry').catch(() => null);
              const li = await waitFor(() => entryLi(${JSON.stringify(FIRST)}), 8000, 'listed entry').catch(() => null);
              if (e) S.first = e.id;
              const passages = (e?.passages ?? []).map((p) => p.join('-')).sort();
              return {
                stored: !!e, kind: e?.kind, passages,
                refs: li?.querySelector('.pl-refs')?.textContent ?? null, want: T.refs,
                head: li?.querySelector('.pl-entry-head .pl-muted')?.textContent ?? null,
                date: e ? dateOf(e.heldAt) : null,
                formClosed: !el().querySelector('form.pl-form'),
              };
            `);
            ctx.check('"Save" stores a manual entry with both passages', r.stored && r.kind === 'manual' && JSON.stringify(r.passages) === JSON.stringify(['43003016-43003016', '45008000-45008999']), r);
            ctx.check('the entry is listed with its localized long references', r.refs === r.want, r);
            ctx.check('the entry shows its date and place', r.head === `${r.date} · ${PLACE}`, r);
            ctx.check('the form closes after saving', r.formClosed === true, r);
          },
        },
        {
          name: 'duplicate hint',
          async run(ctx) {
            const r = await ctx.page(`
              ${PRE}
              const first = await invoke('preaching_get', { id: S.first });
              click(el().querySelector('button.pl-primary[aria-expanded]'));
              const form = await waitFor(() => el().querySelector('form.pl-form'), 5000, 'entry form');
              await fill(form, { title: ${JSON.stringify(SECOND)}, refs: T.second });
              const want = fmt(T.earlierPlace, { ref: T.ref828, date: dateOf(first.heldAt), place: ${JSON.stringify(PLACE)}, title: ${JSON.stringify(FIRST)} });
              const hint = await waitFor(() => { const h = form.querySelector('.pl-repeat'); return h && h.textContent.includes(want) && h.textContent; }, 8000, 'duplicate hint')
                .catch(() => form.querySelector('.pl-repeat')?.textContent ?? null);
              click(form.querySelector('button[type="submit"]'));
              const e = await waitFor(() => byTitle(${JSON.stringify(SECOND)}), 8000, 'stored entry').catch(() => null);
              if (e) S.second = e.id;
              await waitFor(() => entryLi(${JSON.stringify(SECOND)}), 8000, 'listed entry').catch(() => null);
              return { hint, want, stored: e?.passages ?? null, listed: items().length };
            `);
            ctx.check('a second entry on Röm 8,28 names the earlier use (date, place, title) before saving', typeof r.hint === 'string' && r.hint.includes(r.want), r);
            ctx.check('the second entry is stored and listed', JSON.stringify(r.stored) === '[[45008028,45008028]]' && r.listed === 2, r);
          },
        },
        {
          name: 'search by passage',
          async run(ctx) {
            const r = await ctx.page(`
              ${PRE}
              const form = el().querySelector('form.pl-search');
              const input = form.querySelector('input');
              setValue(input, T.search);
              await sleep(150);
              form.requestSubmit();
              const both = await waitFor(() => items().length === 2 && el().querySelector('form.pl-search button'), 8000, 'search hits').then(() => true).catch(() => false);
              const ipc = (await stored([[45008000, 45008999]])).map((e) => e.title).sort();
              setValue(input, T.none);
              await sleep(150);
              form.requestSubmit();
              const noHit = fmt(T.noHits, { ref: T.gen1 });
              const none = await waitFor(() => items().length === 0 && (el().textContent ?? '').includes(noHit), 8000, 'no hits').then(() => true).catch(() => false);
              click(el().querySelector('form.pl-search button'));
              const cleared = await waitFor(() => items().length === 2 && input.value === '', 8000, 'all entries').then(() => true).catch(() => false);
              return { both, ipc, none, noHit, cleared, listed: items().length };
            `);
            ctx.check('a search for Röm 8 lists both entries', r.both === true && JSON.stringify(r.ipc) === JSON.stringify([FIRST, SECOND].sort()), r);
            ctx.check('a search for Gen 1 shows the no-hit text', r.none === true, r);
            ctx.check('clearing the search lists every entry again', r.cleared === true, r);
          },
        },
        {
          name: 'edit and delete with undo',
          async run(ctx) {
            const r = await ctx.page(`
              ${PRE}
              const out = {};
              const button = (li, text) => [...li.querySelectorAll('.pl-entry-actions button')].find((b) => b.textContent.trim() === text);
              click(button(entryLi(${JSON.stringify(FIRST)}), T.edit));
              const form = await waitFor(() => el().querySelector('li.pl-entry form.pl-form'), 5000, 'edit form');
              await fill(form, { title: ${JSON.stringify(FIRST + ' (neu)')} });
              click(form.querySelector('button[type="submit"]'));
              out.edited = await waitFor(async () => (await invoke('preaching_get', { id: S.first })).title === ${JSON.stringify(FIRST + ' (neu)')}, 8000, 'edited title').then(() => true).catch(() => false);
              out.editShown = await waitFor(() => entryLi(${JSON.stringify(FIRST + ' (neu)')}), 5000, 'edited title in the list').then(() => true).catch(() => false);
              await undo();
              out.undoStore = await waitFor(async () => (await invoke('preaching_get', { id: S.first })).title === ${JSON.stringify(FIRST)}, 8000, 'old title').then(() => true).catch(() => false);
              out.undoShown = await waitFor(() => entryLi(${JSON.stringify(FIRST)}), 8000, 'old title in the list').then(() => true).catch(() => false);

              click(button(entryLi(${JSON.stringify(FIRST)}), T.delete));
              const confirm = await waitFor(() => entryLi(${JSON.stringify(FIRST)})?.querySelector('button.pl-danger'), 5000, 'delete confirmation').catch(() => null);
              out.confirm = !!confirm;
              if (confirm) click(confirm);
              out.deleted = await waitFor(async () => !(await byTitle(${JSON.stringify(FIRST)})) && !entryLi(${JSON.stringify(FIRST)}), 8000, 'entry gone').then(() => true).catch(() => false);
              await undo();
              const back = await waitFor(() => byTitle(${JSON.stringify(FIRST)}), 8000, 'entry back').catch(() => null);
              out.back = !!back && back.place === ${JSON.stringify(PLACE)} && back.passages.length === 2;
              if (back) S.first = back.id;
              out.backShown = await waitFor(() => entryLi(${JSON.stringify(FIRST)}), 8000, 'entry back in the list').then(() => true).catch(() => false);
              return out;
            `, 60000);
            ctx.check('an edited title is stored and listed', r.edited && r.editShown, r);
            ctx.check('Edit › Undo brings the old title back (store and list)', r.undoStore && r.undoShown, r);
            ctx.check('"Delete" asks once and removes the entry', r.confirm && r.deleted, r);
            ctx.check('Edit › Undo brings the deleted entry back with place and passages', r.back && r.backShown, r);
          },
        },
        {
          name: 'sermon hint',
          async run(ctx) {
            const r = await ctx.page(`
              ${PRE}
              const sid = q.open('sermon', {});
              const panel = await waitFor(() => q.element(sid), 5000, 'sermon panel');
              const form = await waitFor(() => panel.querySelector('form.study-new'), 10000, 'new sermon form');
              setValue(form.querySelector('input'), T.search);
              await sleep(200);
              click(form.querySelector('button[type="submit"]'));
              const hint = await waitFor(() => panel.querySelector('.sermon-repeat'), 10000, 'sermon hint').catch(() => null);
              const head = hint?.previousElementSibling;
              const doc = q.panels().find((p) => p.id === sid)?.params?.documentId ?? null;
              const out = {
                hint: hint?.textContent ?? null, ref: T.ref8,
                underChip: !!head && head.classList.contains('sermon-head') && (head.textContent ?? '').length > 0,
                doc: doc != null,
              };
              q.close(sid);
              await sleep(300);
              if (doc != null) await invoke('user_delete_document', { id: doc }).catch(() => null);
              return out;
            `);
            ctx.check('a sermon on Röm 8 shows the earlier uses under its passage chip', typeof r.hint === 'string' && r.hint.includes(r.ref) && r.hint.includes(FIRST) && r.hint.includes(PLACE) && r.underChip, r);
          },
        },
      ],
    },
    {
      name: 'session log of a presentation',
      steps: [
        {
          name: 'present a deck and end',
          async run(ctx) {
            const r = await ctx.page(`
              ${PRE}
              // A work with an author and one of its blocks (only references go into the deck).
              const works = await invoke('list_works');
              const page = await invoke('search_works', { query: { all: [[{ kind: 'term', text: 'Christus' }]], not: [], near: [] }, filter: {}, offset: 0, limit: 200 });
              const hit = page.hits.find((h) => h.kind === 'block' && works.find((w) => w.id === h.workId)?.author);
              if (!hit) return { work: false };
              const work = works.find((w) => w.id === hit.workId);
              const cite = await invoke('cite_work_quote', { workId: hit.workId, blockId: hit.blockId, start: 0, end: 100 });
              const snippet = (cite?.text ?? '').trim().slice(0, 40);
              const verse = (await invoke('get_chapter', { version: 'KJV', book: 45, chapter: 8 })).find((v) => v.verse === 28);
              const now = Date.now();
              const id = 'deck-qa-preaching-' + now;
              const deck = { version: 1, id, title: ${JSON.stringify(DECK)}, style: 'paper', theme: 'socinus', format: '16:9', createdAt: now, updatedAt: now, slides: [
                { id: 's1', kind: 'title', notes: '', title: ${JSON.stringify(DECK)}, subtitle: '' },
                { id: 's2', kind: 'verse', notes: '', text: verse?.text ?? '', reference: T.ref828, edition: 'KJV', verseLabel: '28', part: null, protected: false,
                  source: { version: 'KJV', canonIds: [45008028], book: 45, chapter: 8, verse: 28 } },
                { id: 's3', kind: 'quote', notes: '', text: '', author: work.author, work: work.title, quote: { workId: hit.workId, blockId: hit.blockId, start: 0, end: 100 } },
              ] };
              await invoke('slides_save', { id, deck });
              S.deck = id;
              S.label = work.author + ', ' + work.title;
              S.snippet = snippet;

              // Open it in the slides panel through its "Open" menu.
              const pid = q.open('slides', {});
              const sp = await waitFor(() => q.element(pid), 5000, 'slides panel');
              click(await waitFor(() => sp.querySelector('button[aria-label="' + T.open + '"]'), 8000, 'open button'));
              const row = await waitFor(() => [...document.querySelectorAll('.slides-menu-open')].find((b) => b.querySelector('.slides-menu-title')?.textContent === ${JSON.stringify(DECK)}), 8000, 'deck in the menu');
              click(row);
              const loaded = await waitFor(() => sp.querySelectorAll('li.slides-item').length === 3, 10000, 'three slides').then(() => true).catch(() => false);

              window.__qaReady = false;
              const I = window.__TAURI_INTERNALS__;
              await invoke('plugin:event|listen', { event: 'slides:present-ready', target: { kind: 'Any' }, handler: I.transformCallback(() => { window.__qaReady = true; }) });
              const before = (await stored()).length;
              click([...sp.querySelectorAll('button')].find((b) => b.textContent.trim() === T.present));
              const presenter = await waitFor(() => sp.querySelector('.slides-presenter'), 15000, 'presenter view').then(() => true).catch(() => false);
              const ready = await waitFor(() => window.__qaReady, 15000, 'presentation window').then(() => true).catch(() => false);
              const next = () => click(sp.querySelector('.slides-presenter-controls .primary-btn'));
              // Real time: the recorder's clock is Date.now, bound at start; >= 10 s per chapter, >= 30 s in all.
              await sleep(12000); next();
              await sleep(12000); next();
              await sleep(11000);
              click(sp.querySelector('.slides-presenter-controls .danger'));
              const ended = await waitFor(() => !sp.querySelector('.slides-presenter'), 10000, 'presentation ended').then(() => true).catch(() => false);
              const dialog = await waitFor(() => document.querySelector('.pl-dialog'), 15000, 'session dialog').catch(() => null);
              const log = q.panels().find((p) => p.kind === 'preachinglog');
              const entries = await stored();
              const e = entries.find((x) => x.kind === 'presentation') ?? null;
              const full = e ? await invoke('preaching_get', { id: e.id }) : null;
              if (full) S.session = full.id;
              const areas = dialog ? [...dialog.querySelectorAll('textarea')].map((t) => t.value) : [];
              const lines = (areas[0] ?? '').split('\\n');
              const marks = full?.marks ?? [];
              const leak = !!snippet && (areas.some((a) => a.includes(snippet)) || JSON.stringify(full ?? {}).includes(snippet));
              return {
                work: true, loaded, presenter, ready, ended, added: entries.length - before,
                dialog: !!dialog, logPanel: !!log && log.params?.entryId === full?.id,
                title: full?.title, durationS: full?.durationS, passages: full?.passages,
                marks: marks.map((m) => ({ offsetS: m.offsetS, range: m.range, label: m.label === S.label ? 'author, work' : m.label })),
                lines: lines.map((l) => l === '00:00:00 ' + ${JSON.stringify(DECK)} ? 'title@0' : l.endsWith(' ' + S.label) ? l.slice(0, 9) + 'author, work' : l),
                quoteLine: lines.some((l) => l.endsWith(' ' + S.label)),
                snippet: snippet.length > 0, leak,
              };
            `, 150000);
            if (!r.work) {
              ctx.check('the content package has a work with an author for a quote slide', false, r);
              return;
            }
            ctx.check('the saved deck opens in the slides panel with its 3 slides', r.loaded === true, r);
            ctx.check('presenting opens the presenter view and the presentation window', r.presenter && r.ready, r);
            ctx.check('"End" ends the presentation', r.ended === true, r);
            ctx.check('a session of >= 30 s is saved as one presentation entry with the deck title and the shown passage',
              r.added === 1 && r.title === DECK && r.durationS >= 30 && JSON.stringify(r.passages) === '[[45008028,45008028]]', r);
            ctx.check('the preaching log opens with the session dialog of that entry', r.dialog && r.logPanel, r);
            ctx.check('the chapters start at 00:00:00 with the title slide, one line per slide', r.lines.length === 3 && r.lines[0] === 'title@0', r.lines);
            ctx.check('the quote slide is logged as "author, work"', r.quoteLine && r.marks.some((m) => m.range === null && m.label === 'author, work'), r.marks);
            ctx.check('the quote text appears in no output and is not stored', r.snippet && !r.leak, { snippet: r.snippet, leak: r.leak });
          },
        },
        {
          name: 'session dialog outputs',
          async run(ctx) {
            const r = await ctx.page(`
              ${PRE}
              const out = {};
              const dialog = await waitFor(() => document.querySelector('.pl-dialog'), 5000, 'session dialog');
              const [title, place] = dialog.querySelectorAll('form.pl-row input');
              setValue(title, ${JSON.stringify(RENAMED)});
              setValue(place, ${JSON.stringify(PLACE)});
              await sleep(200);
              click(dialog.querySelector('form.pl-row button[type="submit"]'));
              out.saved = await waitFor(async () => { const e = await invoke('preaching_get', { id: S.session }); return e.title === ${JSON.stringify(RENAMED)} && e.place === ${JSON.stringify(PLACE)}; }, 8000, 'saved title and place').then(() => true).catch(() => false);

              // The copy buttons. The save above disables them until the dialog's own call returns,
              // which can come after the store answered: wait for them, as a user would.
              const [copyChapters, copyText] = dialog.querySelectorAll('.pl-output-head button');
              out.ready = await waitFor(() => !copyChapters.disabled && !copyText.disabled, 8000, 'copy buttons enabled').then(() => true).catch(() => false);
              const [chapters, description] = [...dialog.querySelectorAll('textarea')].map((t) => t.value);
              const status = () => dialog.querySelector('.pl-status');
              const said = () => { const st = status(); return st?.textContent === T.copied ? 'copied' : st?.textContent === T.copyFailed ? 'failed' : st ? 'other' : 'none'; };
              // A stand-in clipboard records what a button hands over; with refuse set it fails like
              // WebKit without a user gesture (NotAllowedError).
              const handed = [];
              let refuse = false;
              const api = navigator.clipboard;
              const real = api ? Object.getPrototypeOf(api).writeText : null;
              let writer = async (v) => {
                handed.push(v);
                if (refuse) throw new DOMException('refused by the flow', 'NotAllowedError');
              };
              out.clipboardApi = !!api;
              if (api) Object.defineProperty(api, 'writeText', { configurable: true, value: (v) => writer(v) });
              else Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: (v) => writer(v) } });
              const press = async (button, text, want) => {
                const n = handed.length;
                const disabled = button.disabled;
                click(button);
                const calls = await waitFor(() => handed.length > n && handed.length - n, 5000, 'text handed over').catch(() => handed.length - n);
                const st = await waitFor(() => said() === want && status(), 5000, 'copy said').catch(() => status());
                return { disabled, calls, same: n < handed.length ? handed[n] === text : null, said: said(), role: st?.getAttribute('role') ?? null };
              };
              try {
                out.chapters = await press(copyChapters, chapters, 'copied');
                refuse = true;
                out.refused = await press(copyText, description, 'failed');
                out.refused.usable = !copyChapters.disabled && !copyText.disabled && [...dialog.querySelectorAll('.pl-actions button')].every((b) => !b.disabled);
                refuse = false;
                out.description = await press(copyText, description, 'copied');
                out.hasFocus = document.hasFocus();
                // The system clipboard, only where reading it back is proven (ROUND_TRIP) and the
                // window has the focus the web view asks for.
                out.roundTrip = 'skipped';
                if (${JSON.stringify(ROUND_TRIP)} && real && document.hasFocus()) {
                  const writes = [];
                  writer = async (v) => {
                    try { await real.call(api, v); writes.push('ok'); } catch (e) { writes.push(e?.name || 'Error'); throw e; }
                  };
                  click(copyChapters);
                  await waitFor(() => writes.length > 0, 5000, 'system clipboard written').catch(() => null);
                  const back = writes[0] === 'ok' ? await api.readText().then((t) => t.replace(/\\r\\n/g, '\\n'), () => null) : null;
                  out.roundTrip = back === chapters ? 'same' : back !== null ? 'differs' : writes[0] === 'ok' ? 'unreadable' : (writes[0] ?? 'noWrite');
                }
              } finally {
                if (api) delete api.writeText;
                else delete navigator.clipboard;
              }
              out.chapterLines = chapters.length > 0;
              out.titlePlace = description.includes(${JSON.stringify(RENAMED)}) && description.includes(${JSON.stringify(PLACE)});

              // Save as verse list, then one undo removes it again.
              const lists = await invoke('user_list_collections');
              click([...dialog.querySelectorAll('.pl-actions button')].find((b) => !b.classList.contains('pl-primary')));
              const made = await waitFor(async () => (await invoke('user_list_collections')).find((c) => c.name === ${JSON.stringify(RENAMED)} && !lists.some((l) => l.id === c.id)), 8000, 'verse list').catch(() => null);
              const listItems = made ? await invoke('user_collection_items', { collectionId: made.id }) : [];
              out.list = !!made;
              out.items = listItems.map((i) => [i.anchor?.canonFrom, i.anchor?.canonTo]);
              await undo();
              out.undone = made ? await waitFor(async () => !(await invoke('user_list_collections')).some((c) => c.id === made.id), 8000, 'verse list removed').then(() => true).catch(() => false) : false;
              out.entryKept = (await invoke('preaching_get', { id: S.session })).title === ${JSON.stringify(RENAMED)};

              // Clean up: the dialog, the entries, the deck.
              click(dialog.querySelector('.pl-actions button.pl-primary'));
              for (const e of await stored()) await invoke('preaching_delete', { id: e.id }).catch(() => null);
              if (S.deck) await invoke('slides_delete', { id: S.deck }).catch(() => null);
              delete window.__qaPreach;
              await resetLayout();
              return out;
            `, 60000);
            ctx.check('the dialog saves an edited title and place', r.saved === true, r);
            // Facts for the public log: no text, only what the buttons did and what the dialog said.
            const why = (c) => ({ ready: r.ready, clipboardApi: r.clipboardApi, hasFocus: r.hasFocus, disabled: c?.disabled ?? null, calls: c?.calls ?? null, same: c?.same ?? null, said: c?.said ?? null, role: c?.role ?? null });
            const copied = (c) => !!c && c.calls === 1 && c.same === true && c.said === 'copied' && c.role === 'status';
            ctx.check('"Copy" of the chapters puts the chapter lines on the clipboard', r.ready === true && r.chapterLines && copied(r.chapters), r, why(r.chapters));
            ctx.check('"Copy" of the description puts the description (with title and place) on the clipboard', r.ready === true && r.titlePlace && copied(r.description), r, { ...why(r.description), titlePlace: r.titlePlace });
            ctx.check('a clipboard that refuses the copy is said as an alert and blocks nothing', r.refused?.calls === 1 && r.refused?.same === true && r.refused?.said === 'failed' && r.refused?.role === 'alert' && r.refused?.usable === true, r, { ...why(r.refused), usable: r.refused?.usable ?? null });
            if (r.roundTrip !== 'skipped') ctx.check('the copied chapter lines arrive on the system clipboard (local Windows)', r.roundTrip === 'same', r, { roundTrip: r.roundTrip });
            ctx.check('"Save as verse list" makes a list with the session passage', r.list === true && JSON.stringify(r.items) === '[[45008028,45008028]]', r);
            ctx.check('one Undo removes the verse list and keeps the entry', r.undone === true && r.entryKept === true, r);
          },
        },
      ],
    },
  ],
};
