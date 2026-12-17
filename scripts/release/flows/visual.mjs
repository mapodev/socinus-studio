/**
 * Visual and reference panels: the share card / verse image, the visual explorer and the keyboard
 * shortcuts overview. English UI (the flows start from it); the steps match classes and aria
 * attributes and compare with the IPC commands and the menu model. The save panel and the
 * clipboard are never driven (their buttons are only checked for being enabled).
 *
 *  - share: John 3:16 (KJV) is drawn as a card with its citation; the verse image, an image
 *    template and another format draw it again; another citation style changes the text; an
 *    unknown edition and a book the edition lacks are named instead of drawn.
 *  - explore: the books tab draws one mark per book of `explore_books` and a mark opens its book
 *    page; the works ↔ Bible tab has one row per work of `explore_intertext`; the OT ↔ NT tab lists
 *    the strongest links, a link lists its verse pairs of `explore_pair_verses` and a verse moves
 *    group A; pairs that are not OT ↔ NT are refused.
 *  - shortcuts: every menu with shortcuts and the reader keys are listed; "undo" finds Undo with
 *    the platform's keys; a filter without hits says so.
 *
 * Only references, counts, book numbers, shortcut labels and citations reach the runner.
 */
const PRE = `
  const q = await qa();
  const panelOf = (kind) => q.panels().find((x) => x.kind === kind);
  const el = (kind) => { const p = panelOf(kind); return p ? q.element(p.id) : null; };
  const fails = async (cmd, args) => { try { await invoke(cmd, args); return false; } catch { return true; } };
  const svgClick = (node) => node.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, view: window }));
`;

const SHARE = { kind: 'bible', version: 'KJV', book: 43, chapter: 3, verses: [16] };

export default {
  area: 'visual',
  covers: { panels: ['share', 'explore', 'shortcuts'], mcp: [] },
  shallow: [],
  flows: [
    {
      name: 'share: card, verse image, formats, citation styles',
      steps: [
        {
          name: 'a card of John 3:16',
          async run(ctx) {
            const r = await ctx.page(`
              await resetLayout();
              ${PRE}
              window.__qaShareSeq = await logSeq();
              q.open('share', { share: ${JSON.stringify(SHARE)} }, { reuse: true });
              const root = await waitFor(() => el('share')?.querySelector('.share-body') && el('share'), 10000, 'share panel');
              const img = await waitFor(() => root.querySelector('img.share-img[src^="blob:"]'), 30000, 'preview');
              const tabs = [...root.querySelectorAll('.share-seg [role="tab"]')];
              return {
                alt: img.getAttribute('alt'),
                cited: /John 3:16/.test(root.querySelector('.share-text')?.textContent ?? ''),
                card: tabs[0]?.getAttribute('aria-selected'), image: tabs[1] ? !tabs[1].disabled : false,
                styles: root.querySelectorAll('.share-swatches [role="radio"]').length,
                formats: root.querySelectorAll('.share-formats [role="radio"]').length,
                save: !root.querySelector('.share-actions .primary').disabled,
              };
            `, 60000);
            ctx.check('John 3:16 is drawn as a card with its citation', /3:16/.test(r.alt ?? '') && r.cited && r.card === 'true', r);
            ctx.check('styles, formats and the verse image are offered, saving is possible', r.styles > 1 && r.formats > 1 && r.image && r.save, r);
          },
        },
        {
          name: 'verse image, template, format, citation style',
          async run(ctx) {
            const r = await ctx.page(`
              ${PRE}
              const root = el('share');
              const src = () => root.querySelector('img.share-img')?.getAttribute('src');
              const redrawn = (before, label) => waitFor(() => src() && src() !== before, 30000, label).then(() => true).catch(() => false);
              let before = src();
              click(root.querySelectorAll('.share-seg [role="tab"]')[1]);
              const image = (await redrawn(before, 'verse image')) && root.querySelectorAll('.share-seg [role="tab"]')[1].getAttribute('aria-selected') === 'true';
              before = src();
              const tpl = [...root.querySelectorAll('.share-swatches [role="radio"]')].find((b) => b.getAttribute('aria-checked') !== 'true');
              click(tpl);
              const template = (await redrawn(before, 'template')) && tpl.getAttribute('aria-checked') === 'true';
              before = src();
              const fmt = [...root.querySelectorAll('.share-formats [role="radio"]')].find((b) => b.getAttribute('aria-checked') !== 'true');
              click(fmt);
              const format = (await redrawn(before, 'format')) && fmt.getAttribute('aria-checked') === 'true';
              const text = root.querySelector('.share-text').textContent;
              const select = root.querySelector('.share-controls select');
              setValue(select, [...select.options].map((o) => o.value).find((v) => v !== select.value));
              const cite = await waitFor(() => root.querySelector('.share-text').textContent !== text, 5000, 'citation style').then(() => true).catch(() => false);
              return { image, template, format, cite };
            `, 120000);
            ctx.check('the verse image is drawn', r.image, r);
            ctx.check('another template and format draw it again', r.template && r.format, r);
            ctx.check('another citation style changes the text', r.cite, r);
          },
        },
        {
          name: 'unknown edition and book',
          async run(ctx) {
            const r = await ctx.page(`
              ${PRE}
              const root = el('share');
              const errors = await logErrors(window.__qaShareSeq ?? 0);
              const id = panelOf('share').id;
              q.updateParams(id, { share: { ...${JSON.stringify(SHARE)}, version: 'NO-SUCH-EDITION' } });
              const version = await waitFor(() => root.querySelector('.share-preview .error')?.textContent.trim(), 15000, 'unknown edition').catch(() => null);
              q.updateParams(id, { share: { ...${JSON.stringify(SHARE)}, book: 67 } });
              const book = await waitFor(() => { const e = root.querySelector('.share-preview .error')?.textContent.trim(); return e && e !== version && e; }, 15000, 'unknown book').catch(() => null);
              await resetLayout();
              return { errors, version, book };
            `, 60000);
            ctx.check('an unknown edition is named instead of drawn', r.version === 'This Bible edition is not (or no longer) available.', r);
            ctx.check('a book the edition lacks is named instead of drawn', r.book === 'The chosen edition does not contain this book.', r);
            ctx.check('no window error, failed IPC call or panic before the unknown sources', r.errors.length === 0, r.errors);
          },
        },
      ],
    },
    {
      name: 'explore: books, works ↔ Bible, OT ↔ NT',
      steps: [
        {
          name: 'books',
          async run(ctx) {
            const r = await ctx.page(`
              await resetLayout();
              ${PRE}
              window.__qaExploreSeq = await logSeq();
              q.open('explore', { tab: 'books' }, { reuse: true });
              const root = await waitFor(() => el('explore')?.querySelector('.ex-tabs') && el('explore'), 10000, 'explorer');
              const stats = await invoke('explore_books');
              const dots = await waitFor(() => root.querySelectorAll('g.ex-dot').length === stats.length && stats.length, 15000, 'book marks').catch(() => root.querySelectorAll('g.ex-dot').length);
              const order = [...root.querySelectorAll('.ex-seg [role="radio"]')];
              click(order[1]);
              const ordered = await waitFor(() => order[1].getAttribute('aria-checked') === 'true', 3000, 'order').then(() => true).catch(() => false);
              const john = [...root.querySelectorAll('g.ex-dot')].find((g) => /^John\\b/.test(g.getAttribute('aria-label') ?? ''));
              svgClick(john);
              const entity = await waitFor(() => panelOf('entity')?.params, 10000, 'book page').catch(() => null);
              return { dots, books: stats.length, ordered, entity: entity ? { kind: entity.kind, id: entity.id } : null };
            `, 60000);
            ctx.check('one mark per book of explore_books', r.books === 66 && r.dots === r.books, r);
            ctx.check('the order switch is a radio group', r.ordered, r);
            ctx.check('a mark opens its book page', r.entity?.kind === 'book' && r.entity.id === '43', r);
          },
        },
        {
          name: 'works ↔ Bible and OT ↔ NT',
          async run(ctx) {
            const r = await ctx.page(`
              ${PRE}
              q.activate(panelOf('explore').id);
              const root = el('explore');
              const tabs = [...root.querySelectorAll('.ex-tabs [role="tab"]')];
              click(tabs[1]);
              const works = await invoke('explore_intertext', { lang: 'en' });
              const rows = await waitFor(() => tabs[1].getAttribute('aria-selected') === 'true' && root.querySelectorAll('g.ex-row').length === works.length && works.length, 30000, 'works').catch(() => root.querySelectorAll('g.ex-row').length);
              const count = root.querySelector('.ex-controls .ex-muted')?.textContent.trim();
              click(tabs[2]);
              const links = await invoke('explore_ot_nt');
              const chips = await waitFor(() => root.querySelectorAll('.ex-pairs .ex-chip').length === Math.min(8, links.length) && root.querySelectorAll('.ex-pairs .ex-chip'), 30000, 'strongest links').catch(() => []);
              const top = links[0];
              click(chips[0]);
              const pair = top ? await invoke('explore_pair_verses', { ot: top.ot, nt: top.nt }) : null;
              const verses = await waitFor(() => root.querySelectorAll('.ex-links > li').length === pair.links.length && pair.links.length, 15000, 'verse pairs').catch(() => root.querySelectorAll('.ex-links > li').length);
              const total = root.querySelector('.ex-pairs .ex-muted')?.textContent.trim();
              click(root.querySelector('.ex-links .ex-ref'));
              const a = q.passage('A');
              return {
                rows, works: works.length, count, tab: panelOf('explore').params.tab,
                chips: chips.length, links: links.length, verses, pairLinks: pair?.links.length ?? 0, total, wantTotal: pair ? pair.links.length + ' of ' + pair.total + ' references' : null,
                moved: !!a && !!pair && a.book === Math.floor(pair.links[0].nt / 1e6) && a.chapter === Math.floor(pair.links[0].nt % 1e6 / 1000),
              };
            `, 90000);
            ctx.check('one row per work of explore_intertext', r.works > 0 && r.rows === r.works && r.count === `${r.works} works`, r);
            ctx.check('the strongest OT ↔ NT links are listed', r.tab === 'arcs' && r.links > 0 && r.chips === Math.min(8, r.links), r);
            ctx.check('a link lists its verse pairs of explore_pair_verses', r.pairLinks > 0 && r.verses === r.pairLinks && r.total === r.wantTotal, r);
            ctx.check('a verse moves group A', r.moved, r);
          },
        },
        {
          name: 'refused input',
          async run(ctx) {
            const r = await ctx.page(`
              ${PRE}
              const errors = await logErrors(window.__qaExploreSeq ?? 0);
              const res = { ot: await fails('explore_pair_verses', { ot: 1, nt: 2 }), swapped: await fails('explore_pair_verses', { ot: 43, nt: 23 }) };
              await resetLayout();
              return { errors, ...res };
            `);
            ctx.check('pairs that are not OT ↔ NT are refused', r.ot && r.swapped, r);
            ctx.check('no window error, failed IPC call or panic before the refusals', r.errors.length === 0, r.errors);
          },
        },
      ],
    },
    {
      name: 'keyboard shortcuts: by menu, filter',
      steps: [
        {
          name: 'list and filter',
          async run(ctx) {
            const mac = ctx.platform === 'darwin';
            const r = await ctx.page(`
              await resetLayout();
              ${PRE}
              window.__qaShortcutsSeq = await logSeq();
              q.open('shortcuts', {}, { reuse: true });
              const root = await waitFor(() => el('shortcuts')?.querySelector('.sc-groups') && el('shortcuts'), 10000, 'shortcuts');
              const titles = [...root.querySelectorAll('.sc-group h3')].map((h) => h.textContent.trim());
              const rows = root.querySelectorAll('.sc-row').length;
              const input = root.querySelector('.sc-head input[type="search"]');
              setValue(input, 'undo');
              await waitFor(() => root.querySelectorAll('.sc-row').length < rows, 3000, 'filtered');
              const undo = [...root.querySelectorAll('.sc-row')].map((x) => [x.querySelector('span').textContent.trim(), x.querySelector('kbd').textContent.trim()]);
              setValue(input, 'zzqxzzqx');
              const none = await waitFor(() => root.querySelector('.sc-none')?.textContent.trim(), 3000, 'no shortcut').catch(() => null);
              setValue(input, '');
              const back = await waitFor(() => root.querySelectorAll('.sc-row').length === rows, 3000, 'all again').then(() => true).catch(() => false);
              const errors = await logErrors(window.__qaShortcutsSeq ?? 0);
              await resetLayout();
              return { titles, rows, undo, none, back, errors };
            `);
            const undoKeys = mac ? '⌘Z' : 'Ctrl+Z';
            ctx.check('menus with shortcuts and the reader keys are listed', r.rows > 20 && r.titles.includes('Edit') && r.titles.includes('In the Bible text') && r.titles.includes('Menu bar') === !mac, r.titles);
            ctx.check('"undo" finds Undo with the platform’s keys', r.undo.length > 0 && r.undo.some(([label, keys]) => /^Undo/.test(label) && keys === undoKeys), r.undo);
            ctx.check('a filter without hits says so, clearing it lists all again', r.none === 'No shortcut found.' && r.back, r);
            ctx.check('no window error, failed IPC call or panic', r.errors.length === 0, r.errors);
          },
        },
      ],
    },
  ],
};
