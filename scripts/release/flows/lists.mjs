/**
 * Verse lists (panel `collections`): create, add a verse, rename, delete — through the panel's
 * own forms and buttons, checked against the stored lists (user_list_collections).
 *
 *  - create: the "Verse list name" form creates a list, which is listed and selected.
 *  - add verse: "John 3:16" typed into the add form becomes an item of the list (anchor 43003016),
 *    shown with its reference.
 *  - rename: "Rename" changes the stored name and the heading.
 *  - heading and note (B5): "Add heading" stores a section heading shown in the list; "Add note"
 *    on an entry stores a multi-line note.
 *  - keyboard reorder and undo (B5): Alt+↑ on the heading moves it above the entry; Edit › Undo
 *    puts it back.
 *  - copy as text (B5): Output › Copy as text puts the list on the clipboard (status "Copied").
 *  - smart list (B5): "New smart list" with the rule "verses I highlighted" (violet) lists a
 *    violet highlight at John 3:16; "Convert to a normal verse list" stores it as a verse list and
 *    removes the smart list.
 *  - delete: "Delete verse list" + "Really delete?" removes it from the store and the panel.
 */
const NAME = 'Release probe list';
const RENAMED = 'Release probe list (renamed)';
const HEADING = 'Release probe heading';
const NOTE = 'Release probe note\nsecond line';
const SMART = 'Release probe smart list';

const PANEL = `
  const q = await qa();
  const panel = q.panels().find((p) => p.kind === 'collections');
  const el = q.element(panel.id);
  const lists = () => invoke('user_list_collections');
  const mine = async (name) => (await lists()).find((c) => c.name === name);
  const byLabel = (re) => [...el.querySelectorAll('button[aria-label]')].find((b) => re.test(b.getAttribute('aria-label')));
`;

export default {
  area: 'lists',
  covers: { panels: ['collections'], mcp: [] },
  shallow: [],
  flows: [
    {
      name: 'create, add verse, rename, heading, note, reorder, copy, smart list, delete',
      steps: [
        {
          name: 'create',
          async run(ctx) {
            const r = await ctx.page(`
              const q0 = await qa();
              await resetLayout({ book: 43, chapter: 3, verse: 16 });
              const id = q0.open('collections', {}, { reuse: true });
              await waitFor(() => q0.element(id)?.querySelector('form.collections-create input'), 10000, 'create form');
              ${PANEL}
              const form = el.querySelector('form.collections-create');
              setValue(form.querySelector('input'), ${JSON.stringify(NAME)});
              form.requestSubmit();
              const c = await waitFor(() => mine(${JSON.stringify(NAME)}), 8000, 'stored list').catch(() => null);
              const shown = await waitFor(() => [...el.querySelectorAll('.collections-item-name')].some((n) => n.textContent.includes(${JSON.stringify(NAME)})), 5000, 'list row').then(() => true).catch(() => false);
              if (c && !q.panels().find((p) => p.id === panel.id).params.collectionId) click([...el.querySelectorAll('button.collections-item')].find((b) => b.textContent.includes(${JSON.stringify(NAME)})));
              const head = await waitFor(() => el.querySelector('.collection-title')?.textContent?.includes(${JSON.stringify(NAME)}), 5000, 'selected list').then(() => true).catch(() => false);
              return { stored: !!c, shown, head };
            `);
            ctx.check('the create form stores a new verse list', r.stored === true, r);
            ctx.check('the list is shown in the panel', r.shown === true, r);
            ctx.check('the new list is selected', r.head === true, r);
          },
        },
        {
          name: 'add verse',
          async run(ctx) {
            const r = await ctx.page(`
              ${PANEL}
              const c = await mine(${JSON.stringify(NAME)});
              const input = await waitFor(() => el.querySelector('.collection-add input'), 5000, 'add form');
              setValue(input, 'John 3:16');
              (input.closest('form') || input.form).requestSubmit();
              const items = await waitFor(async () => { const i = await invoke('user_collection_items', { collectionId: c.id }); return i.length ? i : null; }, 8000, 'stored item').catch(() => []);
              const row = await waitFor(() => el.querySelector('div.collection-entry .entry-ref'), 5000, 'item row').catch(() => null);
              return { items: items.map((i) => ({ from: i.anchor.canonFrom, to: i.anchor.canonTo })), ref: row?.textContent ?? '' };
            `);
            ctx.check('"John 3:16" becomes an item of the list', r.items.length === 1 && r.items[0].from === 43003016 && r.items[0].to === 43003016, r.items);
            ctx.check('the item row shows its reference', /3\D+16/.test(r.ref), r.ref);
          },
        },
        {
          name: 'rename',
          async run(ctx) {
            const r = await ctx.page(`
              ${PANEL}
              click(byLabel(/^Rename$/));
              const form = await waitFor(() => el.querySelector('form.collection-rename'), 5000, 'rename form');
              setValue(form.querySelector('input'), ${JSON.stringify(RENAMED)});
              form.requestSubmit();
              const stored = await waitFor(() => mine(${JSON.stringify(RENAMED)}), 8000, 'stored name').then(() => true).catch(() => false);
              const head = await waitFor(() => el.querySelector('.collection-title')?.textContent?.includes(${JSON.stringify(RENAMED)}), 5000, 'heading').then(() => true).catch(() => false);
              return { stored, head };
            `);
            ctx.check('"Rename" stores the new name', r.stored === true, r);
            ctx.check('the heading shows the new name', r.head === true, r);
          },
        },
        {
          name: 'heading and note',
          async run(ctx) {
            const r = await ctx.page(`
              ${PANEL}
              const c = await mine(${JSON.stringify(RENAMED)});
              const form = await waitFor(() => el.querySelector('form.collection-heading-add'), 5000, 'heading form');
              setValue(form.querySelector('input'), ${JSON.stringify(HEADING)});
              form.requestSubmit();
              const stored = await waitFor(async () => (await invoke('list_headings', { collectionId: c.id })).some((h) => h.title === ${JSON.stringify(HEADING)}), 8000, 'stored heading').then(() => true).catch(() => false);
              const shown = await waitFor(() => byText('.collection-heading-title', ${JSON.stringify(HEADING)}, el), 5000, 'heading row').then(() => true).catch(() => false);
              click(await waitFor(() => el.querySelector('div.collection-entry .entry-note-add'), 5000, 'add note'));
              const ta = await waitFor(() => el.querySelector('div.collection-entry textarea.entry-note'), 5000, 'note field');
              ta.focus();
              setValue(ta, ${JSON.stringify(NOTE)});
              // Saved when leaving the field: also in a window without focus (no blur event there).
              leave(ta);
              const note = await waitFor(async () => { const i = await invoke('user_collection_items', { collectionId: c.id }); return i[0]?.note === ${JSON.stringify(NOTE)} ? i[0].note : null; }, 8000, 'stored note').catch(() => null);
              return { stored, shown, note };
            `);
            ctx.check('"Add heading" stores a section heading', r.stored === true, r);
            ctx.check('the heading is shown in the list', r.shown === true, r);
            ctx.check('"Add note" stores a multi-line note of the entry', r.note === NOTE, r);
          },
        },
        {
          name: 'keyboard reorder and undo',
          async run(ctx) {
            const r = await ctx.page(`
              ${PANEL}
              const c = await mine(${JSON.stringify(RENAMED)});
              const kinds = async () => (await invoke('list_entries', { collectionId: c.id })).map((e) => e.kind).join(',');
              const before = await kinds();
              const row = await waitFor(() => el.querySelector('div.collection-heading'), 5000, 'heading row');
              row.focus();
              key(row, 'ArrowUp', { alt: true, code: 'ArrowUp' });
              const moved = await waitFor(async () => (await kinds()) === 'heading,item', 8000, 'moved').then(() => true).catch(() => false);
              await runAction('edit-undo');
              const undone = await waitFor(async () => (await kinds()) === before, 8000, 'undone').then(() => true).catch(() => false);
              return { before, moved, undone };
            `);
            ctx.check('the list starts with the entry, then the heading', r.before === 'item,heading', r);
            ctx.check('Alt+↑ on the heading moves it above the entry', r.moved === true, r);
            ctx.check('Edit › Undo puts it back', r.undone === true, r);
          },
        },
        {
          name: 'copy as text',
          async run(ctx) {
            const r = await ctx.page(`
              ${PANEL}
              click(await waitFor(() => el.querySelector('button.collection-output-toggle'), 5000, 'output button'));
              const copy = await waitFor(() => el.querySelector('button.collection-copy'), 5000, 'copy button');
              await sleep(300);
              click(copy);
              const status = await waitFor(() => el.querySelector('.collection-output-status'), 10000, 'status').catch(() => null);
              return { text: status?.textContent ?? '', error: !!status?.classList.contains('error') };
            `);
            ctx.check('Output › Copy as text puts the list on the clipboard', !r.error && /Copied/.test(r.text), r);
          },
        },
        {
          name: 'smart list',
          async run(ctx) {
            const r = await ctx.page(`
              ${PANEL}
              const h = await invoke('user_add_highlight', { anchor: { type: 'bible', version: null, canonFrom: 43003016, canonTo: 43003016 }, color: 'violet', style: 'fill' });
              click(byLabel(/^New smart list$/));
              const form = await waitFor(() => el.querySelector('form.smart-form'), 5000, 'smart form');
              setValue(form.querySelector('input'), ${JSON.stringify(SMART)});
              const box = (word) => [...form.querySelectorAll('.smart-colors label')].find((l) => l.textContent.includes(word))?.querySelector('input');
              click(box('Yellow'));
              click(box('Violet'));
              await sleep(100);
              form.requestSubmit();
              const stored = await waitFor(async () => (await invoke('smart_lists')).find((s) => s.name === ${JSON.stringify(SMART)}), 8000, 'stored smart list').catch(() => null);
              const listed = await waitFor(() => [...el.querySelectorAll('.smart-items .entry-ref')].some((b) => /3\\D+16/.test(b.textContent)), 10000, 'John 3:16 listed').then(() => true).catch(() => false);
              click(await waitFor(() => el.querySelector('button.smart-freeze:not(:disabled)'), 5000, 'freeze button'));
              const frozen = await waitFor(async () => { const l = await mine(${JSON.stringify(SMART)}); if (!l) return null; const i = await invoke('user_collection_items', { collectionId: l.id }); return i.some((x) => x.anchor.canonFrom === 43003016) ? l : null; }, 8000, 'frozen list').catch(() => null);
              const smartGone = !(await invoke('smart_lists')).some((s) => s.name === ${JSON.stringify(SMART)});
              if (frozen) await invoke('user_delete_collection', { id: frozen.id });
              await invoke('user_delete_highlight', { id: h.id });
              click([...el.querySelectorAll('button.collections-item')].find((b) => b.textContent.includes(${JSON.stringify(RENAMED)})));
              await waitFor(() => el.querySelector('.collection-title')?.textContent?.includes(${JSON.stringify(RENAMED)}), 5000, 'list selected again').catch(() => null);
              return { rule: stored?.rule ?? null, listed, frozen: !!frozen, smartGone };
            `);
            ctx.check('"New smart list" stores the highlight rule', r.rule?.kind === 'highlight' && JSON.stringify(r.rule.colors) === JSON.stringify(['violet']) && Object.keys(r.rule).length === 2, r);
            ctx.check('the smart list lists the highlighted John 3:16', r.listed === true, r);
            ctx.check('"Convert to a normal verse list" stores a verse list with the verse', r.frozen === true, r);
            ctx.check('the smart list is gone after converting', r.smartGone === true, r);
          },
        },
        {
          name: 'delete',
          async run(ctx) {
            const r = await ctx.page(`
              ${PANEL}
              click(byLabel(/^Delete verse list$/));
              const confirm = await waitFor(() => el.querySelector('button.col-danger'), 5000, 'confirm button');
              click(confirm);
              const gone = await waitFor(async () => !(await mine(${JSON.stringify(RENAMED)})), 8000, 'list deleted').then(() => true).catch(() => false);
              const rowGone = await waitFor(() => ![...el.querySelectorAll('.collections-item-name')].some((n) => n.textContent.includes(${JSON.stringify(RENAMED)})), 5000, 'row gone').then(() => true).catch(() => false);
              await resetLayout();
              return { gone, rowGone };
            `);
            ctx.check('"Delete verse list" removes it from the store', r.gone === true, r);
            ctx.check('the panel no longer shows it', r.rowGone === true, r);
          },
        },
      ],
    },
  ],
};
