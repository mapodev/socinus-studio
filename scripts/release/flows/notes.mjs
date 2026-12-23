/**
 * Notes: create, edit, autosave, undo/redo, rename.
 *
 *  - create: the action "New note" (⌘N) creates a note document and opens it in the notes panel
 *    with its editor (TipTap).
 *  - edit and autosave: text typed into the editor is saved without any further action (autosave,
 *    src/app/autosave.ts) — the stored document (user_get_document) has it; the status says saved.
 *  - undo and redo: with the editor left, Edit › Undo takes the edit back from the stored document
 *    and the editor; Edit › Redo brings it back.
 *  - rename: a new title in the title field is saved and shown in the notes list.
 */
const PROBE = 'Release probe: grace and truth came through Jesus Christ';

/** Page snippet: the notes panel `el` of document `docId`. */
const PANEL = `
  const q = await qa();
  const panel = q.panels().find((p) => p.kind === 'notes');
  if (!panel) throw new Error('no notes panel');
  const el = q.element(panel.id);
  const docId = panel.params.documentId;
  const stored = async () => { const d = await invoke('user_get_document', { id: docId }); return { title: d.title, text: JSON.stringify(d.doc) }; };
  const editor = () => el.querySelector('.note-body .ProseMirror[contenteditable="true"]');
`;

export default {
  area: 'notes',
  covers: { panels: ['notes'], mcp: [] },
  shallow: [],
  flows: [
    {
      name: 'create, edit, autosave, undo, redo, rename',
      steps: [
        {
          name: 'create',
          async run(ctx) {
            const r = await ctx.page(`
              const q = await qa();
              await resetLayout();
              const before = (await invoke('user_list_documents', { filter: { tag: null, folderId: null, kind: null } })).length;
              q.run('new-note');
              const panel = await waitFor(() => q.panels().find((p) => p.kind === 'notes' && p.params.documentId != null), 10000, 'notes panel with the new document');
              const el = q.element(panel.id);
              await waitFor(() => el.querySelector('.note-body .ProseMirror[contenteditable="true"]'), 10000, 'editor');
              const after = (await invoke('user_list_documents', { filter: { tag: null, folderId: null, kind: null } })).length;
              return { before, after, docId: panel.params.documentId };
            `);
            ctx.check('"New note" creates one note document', r.after === r.before + 1, r);
            ctx.check('the notes panel opens it in the editor', Number.isInteger(r.docId), r);
          },
        },
        {
          name: 'the toolbar keeps its buttons apart',
          async run(ctx) {
            const faults = await ctx.page(`
              ${PANEL}
              return toolbarFaults(el.querySelector('.note-toolbar'), el.querySelector('.notes-main'));
            `, 60000);
            ctx.check('in every UI language and width the toolbar buttons lie beside each other and hold their label', faults.length === 0, faults, { faults: faults.length });
          },
        },
        {
          name: 'edit and autosave',
          async run(ctx) {
            const r = await ctx.page(`
              ${PANEL}
              const ed = editor();
              ed.focus();
              const sel = window.getSelection();
              sel.selectAllChildren(ed);
              sel.collapseToEnd();
              document.execCommand('insertText', false, ${JSON.stringify(PROBE)});
              const typed = (ed.textContent || '').includes(${JSON.stringify(PROBE)});
              const saved = await waitFor(async () => (await stored()).text.includes(${JSON.stringify(PROBE)}), 8000, 'autosave').then(() => true).catch(() => false);
              await sleep(300);
              return { typed, saved, status: el.querySelector('.note-status')?.textContent ?? '' };
            `);
            ctx.check('text typed into the editor shows there', r.typed === true, r);
            ctx.check('autosave stores the text without any further action', r.saved === true, r);
            ctx.check('the status line says saved', /saved/i.test(r.status), r.status);
          },
        },
        {
          name: 'undo and redo',
          async run(ctx) {
            const r = await ctx.page(`
              ${PANEL}
              // Leave the editor: its edit session is sealed as one entry of the app's undo history.
              leave(editor());
              document.body.focus();
              await sleep(600);
              await runAction('edit-undo');
              const undone = await waitFor(async () => !(await stored()).text.includes(${JSON.stringify(PROBE)}), 8000, 'undo').then(() => true).catch(() => false);
              const editorUndone = await waitFor(() => !(editor()?.textContent || '').includes(${JSON.stringify(PROBE)}), 5000, 'editor after undo').then(() => true).catch(() => false);
              await sleep(400);
              await runAction('edit-redo');
              const redone = await waitFor(async () => (await stored()).text.includes(${JSON.stringify(PROBE)}), 8000, 'redo').then(() => true).catch(() => false);
              const editorRedone = await waitFor(() => (editor()?.textContent || '').includes(${JSON.stringify(PROBE)}), 5000, 'editor after redo').then(() => true).catch(() => false);
              return { undone, editorUndone, redone, editorRedone };
            `);
            ctx.check('Edit › Undo takes the edit back from the stored note', r.undone === true, r);
            ctx.check('the editor shows the note without the edit', r.editorUndone === true, r);
            ctx.check('Edit › Redo stores the edit again', r.redone === true, r);
            ctx.check('the editor shows the edit again', r.editorRedone === true, r);
          },
        },
        {
          name: 'rename',
          async run(ctx) {
            const r = await ctx.page(`
              ${PANEL}
              const title = el.querySelector('input.note-title');
              title.focus();
              setValue(title, 'Release probe note');
              leave(title);
              const saved = await waitFor(async () => (await stored()).title === 'Release probe note', 8000, 'title saved').then(() => true).catch(() => false);
              const listed = await waitFor(() => [...el.querySelectorAll('.notes-item-title')].some((t) => t.textContent.includes('Release probe note')), 5000, 'title in the list').then(() => true).catch(() => false);
              await invoke('user_delete_document', { id: docId });
              await resetLayout();
              return { saved, listed };
            `);
            ctx.check('a new title is saved', r.saved === true, r);
            ctx.check('the notes list shows the new title', r.listed === true, r);
          },
        },
      ],
    },
  ],
};
