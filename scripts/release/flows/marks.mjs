/**
 * Bookmarks and highlights.
 *
 *  - bookmark a verse: Bookmarks › Add Bookmark (action `add-bookmark`) at John 3:16 stores a
 *    bookmark of that verse and says so; the bookmarks panel lists it; deleted, it leaves the panel.
 *  - highlight a verse: a yellow highlight of John 3:16 colours the verse in the reader and is
 *    listed in the highlights panel; Edit › Undo removes it again (reader and store).
 */
export default {
  area: 'marks',
  covers: { panels: ['bookmarks', 'highlights'], mcp: [] },
  shallow: [],
  flows: [
    {
      name: 'bookmark a verse',
      steps: [
        {
          name: 'bookmark a verse',
          async run(ctx) {
            const r = await ctx.page(`
              const q = await qa();
              await resetLayout({ book: 43, chapter: 3, verse: 16 });
              const before = await invoke('user_list_bookmarks');
              q.clearNotice();
              q.run('add-bookmark');
              const added = await waitFor(async () => { const l = await invoke('user_list_bookmarks'); return l.length > before.length ? l.find((b) => !before.some((x) => x.id === b.id)) : null; }, 8000, 'stored bookmark').catch(() => null);
              const notice = await waitFor(() => q.notice(), 3000, 'notice').catch(() => null);
              const id = q.open('bookmarks', {}, { reuse: true });
              const el = await waitFor(() => q.element(id)?.querySelector('.bm-row') && q.element(id), 10000, 'bookmark row').catch(() => q.element(id));
              const refs = [...(el?.querySelectorAll('.bm-row .bm-ref') ?? [])].map((e) => e.textContent.trim());
              let rowGone = null;
              if (added) {
                await invoke('bookmarks_delete', { ids: [added.id] });
                rowGone = await waitFor(() => !el.querySelector('.bm-row .bm-ref'), 8000, 'row gone').then(() => true).catch(() => false);
              }
              await resetLayout();
              return { anchor: added?.anchor ?? null, notice, refs, rowGone };
            `);
            ctx.check('"Add Bookmark" stores a bookmark of John 3:16', r.anchor?.canonFrom === 43003016, r.anchor);
            ctx.check('the app says the verse was bookmarked', !!r.notice && /3\D16/.test(r.notice.text) && !r.notice.error, r.notice);
            ctx.check('the bookmarks panel lists it', r.refs.some((t) => /3\D+16/.test(t)), r.refs);
            ctx.check('a deleted bookmark leaves the panel', r.rowGone === true, r);
          },
        },
      ],
    },
    {
      name: 'highlight a verse',
      steps: [
        {
          name: 'highlight a verse',
          async run(ctx) {
            const r = await ctx.page(`
              const q = await qa();
              const reader = await resetLayout({ book: 43, chapter: 3, verse: 16 });
              const rel = q.element(reader);
              const marked = () => !!rel.querySelector('[data-ctx="verse"][data-canon="43003016"].hl.hl-yellow');
              const anchor = { type: 'bible', version: null, canonFrom: 43003016, canonTo: 43003016 };
              const h = await invoke('user_add_highlight', { anchor, color: 'yellow', style: 'fill' });
              const shown = await waitFor(marked, 8000, 'yellow verse').then(() => true).catch(() => false);
              const hid = q.open('highlights', {}, { position: 'right' });
              const hel = await waitFor(() => q.element(hid)?.querySelector('.hl-row') && q.element(hid), 10000, 'highlight row').catch(() => q.element(hid));
              const rows = hel?.querySelectorAll('.hl-row .hl-c-yellow').length ?? 0;
              q.close(hid);
              q.activate(reader);
              document.body.focus();
              await sleep(300);
              await runAction('edit-undo');
              const stored = await waitFor(async () => (await invoke('user_highlights_bible', { canonFrom: 43003016, canonTo: 43003016, version: null })).every((x) => x.id !== h.id), 8000, 'undo').then(() => true).catch(() => false);
              const unmarked = await waitFor(() => !marked(), 8000, 'verse without colour').then(() => true).catch(() => false);
              await resetLayout();
              return { shown, rows, stored, unmarked };
            `);
            ctx.check('a yellow highlight colours John 3:16 in the reader', r.shown === true, r);
            ctx.check('the highlights panel lists it', r.rows > 0, r);
            ctx.check('Edit › Undo removes the highlight from the store', r.stored === true, r);
            ctx.check('the reader shows the verse without the colour again', r.unmarked === true, r);
          },
        },
      ],
    },
    {
      name: 'mark style: the colours underline',
      steps: [
        {
          name: 'switch the colour buttons to underline and back',
          async run(ctx) {
            const r = await ctx.page(`
              const q = await qa();
              const reader = await resetLayout({ book: 43, chapter: 3, verse: 16 });
              const rel = q.element(reader);
              const verse = await waitFor(() => rel.querySelector('[data-ctx="verse"][data-canon="43003016"]'), 10000, 'verse');
              click(verse.querySelector('.rd-vnum'));
              const toggle = await waitFor('[data-testid="mark-style"]', 5000, 'mark style button');
              const before = toggle.getAttribute('aria-pressed');
              click(toggle);
              await waitFor(() => toggle.getAttribute('aria-pressed') === 'true', 3000, 'pressed').catch(() => null);
              const kept = localStorage.getItem('sozzini.markStyle');
              const green = [...document.querySelectorAll('.rd-swatch.sw-green')].find((b) => /underline/i.test(b.getAttribute('aria-label') || ''));
              if (green) click(green);
              const found = await waitFor(async () => (await invoke('user_highlights_bible', { canonFrom: 43003016, canonTo: 43003016, version: null })).find((h) => h.style === 'underline' && h.color === 'green'), 8000, 'underline').catch(() => null);
              if (found) await invoke('user_delete_highlight', { id: found.id }).catch(() => null);
              if (!document.querySelector('[data-testid="mark-style"]')) click(verse.querySelector('.rd-vnum'));
              const again = await waitFor('[data-testid="mark-style"]', 5000, 'mark style button').catch(() => null);
              if (again && again.getAttribute('aria-pressed') === 'true') click(again);
              const back = localStorage.getItem('sozzini.markStyle');
              await resetLayout();
              return { before, kept, button: !!green, underlined: !!found, back };
            `);
            ctx.check('the style starts as highlighting', r.before === 'false', r);
            ctx.check('the underline switch is kept for the next selection', r.kept === 'underline', r);
            ctx.check('a colour button now underlines in its colour', r.button && r.underlined, r);
            ctx.check('switching back restores highlighting', r.back === 'fill', r);
          },
        },
      ],
    },
  ],
};
