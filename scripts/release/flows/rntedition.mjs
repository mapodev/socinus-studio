/**
 * RNT 1630 reading edition (FEATURES B31b): File › Export › RNT 1630 Reading Edition… makes a PDF
 * or EPUB 3 of some books or the whole Racovian New Testament, with the edition's own preface
 *    (owner decision 2026-12-17).
 *
 *  - bounded over IPC: `rnt_edition_info` lists the 27 NT books within the 8,000-verse bound, says the
 *    whole NT fits and that the edition has its front matter; `rnt_edition_export` builds the whole NT
 *    (refused only for the made-up ticket), refuses OT books, a book named twice and unknown request
 *    fields, typesets a valid request before it looks at the save ticket
 *    (a made-up ticket is refused only then, so nothing is written), reports its progress by chapter
 *    and stops on `rnt_edition_cancel`.
 *  - dialog: the menu action opens the dialog with every book, a chosen book shows its verse count,
 *    "Whole New Testament" chooses all 27 books and Save stays enabled, the preface choice is offered
 *    and on, EPUB hides the PDF-only options, Close closes it.
 *
 * The native save panel is not driven (it runs out of process); no text of the edition reaches the
 * runner, only counts and flags.
 */

/** Page snippet: listens to the export progress event (as `@tauri-apps/api/event` does). */
const LISTEN = `
  const progress = [];
  const T = window.__TAURI_INTERNALS__;
  const listenerId = await T.invoke('plugin:event|listen', { event: 'rnt-edition-progress', target: { kind: 'Any' }, handler: T.transformCallback((e) => progress.push(e.payload)) });
  const unlisten = () => T.invoke('plugin:event|unlisten', { event: 'rnt-edition-progress', eventId: listenerId }).catch(() => undefined);
`;

const LAYOUT = `{ fontSize: 10.5, columns: 1, paper: 'a4', verseNumbers: 'superscript', paragraphs: true, notes: 'footnotes', headings: true, preface: true }`;

export default {
  area: 'rntedition',
  covers: { panels: [], mcp: [] },
  shallow: [],
  flows: [
    {
      name: 'RNT 1630 reading edition: whole NT with preface, bounded, progress, cancel and the dialog',
      steps: [
        {
          name: 'bounded over IPC',
          async run(ctx) {
            const r = await ctx.page(`
              await qa();
              await resetLayout();
              window.__qaRneSeq = await logSeq();
              const info = await invoke('rnt_edition_info', { lang: 'en' });
              const refused = async (request, ticket = 'not-a-ticket') => {
                try { await invoke('rnt_edition_export', { request, ticket }); return 'written'; } catch (e) { return String(e); }
              };
              const req = (books, format = 'epub', extra = {}) => ({ books, format, lang: 'en', layout: ${LAYOUT}, ...extra });
              const all = Array.from({ length: 27 }, (_, i) => 40 + i);
              ${LISTEN}
              const john = await refused(req([43]));
              await new Promise((r) => setTimeout(r, 300));
              const johnProgress = progress.splice(0);
              // Cancel a long PDF (Luke) as soon as it reports progress.
              const luke = refused(req([42], 'pdf'));
              await waitFor(() => progress.length > 0, 20000, 'progress of the Luke export');
              await invoke('rnt_edition_cancel');
              const cancelled = await luke;
              await unlisten();
              return {
                books: info.books.length, ids: info.books.map((b) => b.id).join(','), max: info.maxVerses, wholeNt: info.wholeNt, preface: info.hasPreface,
                bounded: info.books.every((b) => b.verses > 0 && b.verses <= info.maxVerses), notes: info.hasNotes,
                textFields: info.books.some((b) => 'text' in b),
                wholeNtExport: await refused(req(all)),
                otRefused: await refused(req([1])),
                twiceRefused: await refused(req([43, 43])),
                sqlRefused: await refused({ ...req([43]), sql: 'SELECT text FROM verse' }),
                textRefused: await refused(req([43], 'pdf', { layout: { ...${LAYOUT}, text: 'x' } })),
                john,
                johnLoad: johnProgress.filter((p) => p.phase === 'load').map((p) => p.total)[0] ?? null,
                johnPack: johnProgress.some((p) => p.phase === 'pack'),
                cancelled,
              };
            `, 180000);
            ctx.check('rnt_edition_info lists the 27 books of the NT', r.books === 27 && r.ids.startsWith('40,') && r.ids.endsWith(',66'), r);
            ctx.check('the whole NT fits the explicit 8,000-verse bound and the front matter is offered', r.max === 8000 && r.bounded && r.wholeNt === true && r.preface === true, r);
            ctx.check('the book list carries counts, never text', !r.textFields, r);
            ctx.check('the edition has its marginal notes', r.notes === true, r);
            ctx.check('the whole NT is built in one export, then refused only for the made-up ticket', r.wholeNtExport.includes('[save-ticket]'), r.wholeNtExport);
            ctx.check('OT books and a book named twice are refused', r.otRefused.includes('[rnt-edition-scope]') && r.twiceRefused.includes('[rnt-edition-scope]'), r);
            ctx.check('unknown request fields (SQL, text) are refused', r.sqlRefused !== 'written' && r.textRefused !== 'written', r);
            ctx.check('a valid John EPUB is built, then refused for the made-up ticket (nothing written)', r.john.includes('[save-ticket]'), r.john);
            ctx.check('progress is reported per chapter (John: 21) and while packing', r.johnLoad === 21 && r.johnPack, r);
            ctx.check('rnt_edition_cancel stops a running export', r.cancelled.includes('[rnt-edition-cancelled]'), r.cancelled);
          },
        },
        {
          name: 'the dialog from the File menu',
          async run(ctx) {
            const r = await ctx.page(`
              const q = await qa();
              q.run('export-rnt-edition');
              const dlg = await waitFor('.rne-dialog', 10000, 'the reading edition dialog');
              await waitFor(() => dlg.querySelectorAll('input[data-book]').length === 27, 15000, 'the book list');
              const box = (id) => dlg.querySelector('input[data-book="' + id + '"]');
              const save = () => dlg.querySelector('.rne-primary');
              const emptyDisabled = save().disabled;
              click(box(43));
              await settle(3000, 200);
              const scopeJohn = (dlg.querySelector('.rne-books-head .small')?.textContent ?? '').trim();
              const johnEnabled = !save().disabled;
              click(byText('button', 'Whole New Testament', dlg));
              await settle(3000, 200);
              const allChosen = [...dlg.querySelectorAll('input[data-book]')].every((i) => i.checked);
              const tooLarge = !!dlg.querySelector('.rne-too-large');
              const wholeEnabled = !save().disabled;
              const preface = dlg.querySelector('input.rne-preface');
              const prefaceOn = !!preface && preface.checked;
              const pdfColumns = !!byText('label', 'Columns', dlg);
              const epub = [...dlg.querySelectorAll('input[name="rne-format"]')].find((i) => i.value === 'epub');
              click(epub);
              await settle(3000, 200);
              const epubColumns = !!byText('label', 'Columns', dlg);
              const noteChoices = dlg.querySelectorAll('input[name="rne-notes"]').length;
              const title = dlg.getAttribute('aria-label');
              click(byText('button', 'None', dlg));
              click(byText('.backup-actions button', 'Close', dlg));
              await settle(3000, 200);
              const errors = await logErrors(window.__qaRneSeq ?? 0);
              return { title, emptyDisabled, scopeJohn, johnEnabled, allChosen, tooLarge, wholeEnabled, prefaceOn, pdfColumns, epubColumns, noteChoices, closed: !document.querySelector('.rne-dialog'), errors };
            `, 60000);
            ctx.check('File › Export › RNT 1630 Reading Edition… opens the dialog', r.title === 'RNT 1630 Reading Edition', r);
            ctx.check('without a book Save is disabled', r.emptyDisabled, r);
            ctx.check('John shows its verse count and can be saved', /^Chosen: 1 · \d{3} of at most 8000 verses$/.test(r.scopeJohn) && r.johnEnabled, r);
            ctx.check('Whole New Testament chooses all 27 books and Save stays enabled', r.allChosen && !r.tooLarge && r.wholeEnabled, r);
            ctx.check('the edition preface is offered and on by default', r.prefaceOn, r);
            ctx.check('PDF offers columns, EPUB does not', r.pdfColumns && !r.epubColumns, r);
            ctx.check('the marginal notes can go to footnotes, endnotes or be left out', r.noteChoices === 3, r);
            ctx.check('Close closes the dialog', r.closed, r);
            ctx.check('no window error, failed IPC call or panic', r.errors.length === 0, r.errors);
          },
        },
      ],
    },
  ],
};
