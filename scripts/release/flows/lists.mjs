/**
 * Verse lists (panel `collections`): create, add a verse, rename, delete — through the panel's
 * own forms and buttons, checked against the stored lists (user_list_collections).
 *
 *  - create: the "Verse list name" form creates a list, which is listed and selected.
 *  - add verse: "John 3:16" typed into the add form becomes an item of the list (anchor 43003016),
 *    shown with its reference.
 *  - rename: "Rename" changes the stored name and the heading.
 *  - delete: "Delete verse list" + "Really delete?" removes it from the store and the panel.
 */
const NAME = 'Release probe list';
const RENAMED = 'Release probe list (renamed)';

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
      name: 'create, add verse, rename, delete',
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
