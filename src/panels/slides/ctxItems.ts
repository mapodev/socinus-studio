/**
 * 'Present' submenu of the context menus: the entries of the presentation menu
 * (`presentEntries`) for verses, words and search results, so nothing of the former popmenu is lost.
 */
import { contribute } from '../../app/contextmenu/registry';
import type { DynamicChild } from '../../app/contextmenu/types';
import '../../app/contextmenu/hooks';
import { presentFrom } from './lazy';
import type { PresentContext } from './PresentMenu';

// The menu code (and the deck builder behind it) loads when a 'Present' submenu is opened.
async function children(ctx: PresentContext): Promise<DynamicChild[]> {
  const entries = (await import('./PresentMenu')).presentEntries(ctx);
  const out: DynamicChild[] = [];
  entries.forEach((e, i) => {
    // The 'add to current deck' entries come after a line, like in the former menu.
    if (e.append && i > 0) out.push('separator');
    out.push({
      label: e.label,
      run: async () => {
        const err = await presentFrom(e.source, { append: e.append });
        if (err) throw new Error(err);
      },
    });
  });
  return out;
}

contribute({
  id: 'verse.present',
  kinds: ['verse', 'verses'],
  group: 'present',
  order: 10,
  label: 'ctx.verse.present',
  children: (t) =>
    children({ kind: 'verses', canonIds: t.canonIds, version: t.version }),
});
contribute({
  id: 'word.present',
  kinds: ['word'],
  group: 'present',
  order: 10,
  visible: (t) => t.words.some((w) => w.strong != null),
  label: 'ctx.verse.present',
  children: (t) => {
    const w = t.words.find((x) => x.strong != null)!;
    return children({
      kind: 'word',
      testament: w.testament,
      number: w.strong!,
      canonId: t.canonId,
    });
  },
});
contribute({
  id: 'searchHit.present',
  kinds: ['searchHit'],
  group: 'present',
  order: 10,
  label: 'ctx.verse.present',
  children: (t) =>
    children({ kind: 'verses', canonIds: [t.canonId], version: t.version }),
});
