/** The one-box engine shared by the ⌘K palette and the start page: built-ins + sources, ranked. */
import { useEffect, useMemo, useState } from 'react';
import { useSettings } from '../store';
import type { UiLang } from '../i18n';
import { dynamicItems, staticItems } from './builtins';
import { rankItems } from './rank';
import { loadRecent, pushRecent, sources, type PaletteItem } from './sources';
import './featureSources';

/** Shown in the empty box after the recent items. */
const SUGGESTED = [
  'open-reader', 'open-search', 'open-library', 'open-guide', 'open-wordstudy', 'action-new-note', 'action-new-deck',
  'action-settings', 'action-shortcuts',
];

/** Items for `query`: recent first when empty; source hits (`extra`) after the built-ins (`statics`). */
function paletteItemsSync(query: string, lang: UiLang, statics: readonly PaletteItem[], extra: readonly PaletteItem[]): PaletteItem[] {
  const recent = loadRecent();
  if (!query.trim()) {
    // Recent items with arguments ("Joh 3,16") are rebuilt from their query.
    const fromRecent: PaletteItem[] = [];
    for (const r of recent) {
      if (!r.query) continue;
      const item = dynamicItems(r.query, lang).find((i) => i.id === r.id);
      if (item) fromRecent.push({ ...item, id: `${item.id}@${r.query}`, fixedScore: undefined });
    }
    const ids = recent.map((r) => (r.query ? `${r.id}@${r.query}` : r.id));
    const idSet = new Set(ids);
    // After the recent items: the everyday starting points, not every panel.
    const byId = new Map(statics.map((i) => [i.id, i]));
    const suggested = SUGGESTED.map((id) => byId.get(id)).filter((i): i is PaletteItem => i !== undefined);
    return rankItems([...fromRecent, ...statics.filter((i) => idSet.has(i.id)), ...suggested], '', ids, 14).map((i) =>
      idSet.has(i.id) ? { ...i, recent: true } : i,
    );
  }
  return rankItems([...dynamicItems(query, lang), ...statics, ...extra], query, recent.map((r) => r.id), 30);
}

/** Ids of `staticItems` (shown again in the empty box by id alone, without their query). */
const STATIC_IDS = ['open-', 'action-', 'menu-', 'settings-', 'layout-saved-'];

/** Runs an item and remembers it for "recent first". */
export function runPaletteItem(item: PaletteItem, query: string): void {
  const at = item.id.indexOf('@');
  if (at > 0 && item.recent) pushRecent({ id: item.id.slice(0, at), query: item.id.slice(at + 1) });
  else pushRecent({ id: item.id, query: STATIC_IDS.some((p) => item.id.startsWith(p)) ? '' : query.trim() });
  item.run();
}

export function usePaletteItems(query: string, active = true): PaletteItem[] {
  const lang = useSettings((s) => s.uiLang);
  const scheme = useSettings((s) => s.scheme);
  const [extra, setExtra] = useState<PaletteItem[]>([]);

  useEffect(() => {
    if (!active) return;
    let alive = true;
    const ended = new AbortController();
    setExtra([]);
    // Each source shows its hits as soon as they arrive: a slow one (the sections after "work:",
    // the full-text search) does not hold back the others. Hits without their own score rank like a
    // good substring match, in source order; a late source does not move the hits already shown.
    const lists: PaletteItem[][] = sources.map(() => []);
    const publish = () =>
      alive && setExtra(lists.flatMap((items, k) => items.map((i, n) => ({ ...i, fixedScore: i.fixedScore ?? 640 - Math.min(10 * k + n, 60), section: i.section ?? 'search' }))));
    sources.forEach((s, k) => {
      Promise.resolve(s(query, ended.signal)).then(
        (items) => {
          if (items.length === 0) return;
          lists[k] = items;
          publish();
        },
        () => undefined,
      );
    });
    return () => {
      alive = false;
      ended.abort();
    };
  }, [query, active]);

  // Built once per query, not again for every source that answers.
  // eslint-disable-next-line react-hooks/exhaustive-deps -- the items read the app's state (scheme, menus) from the stores
  const statics = useMemo(() => (active ? staticItems(lang) : []), [query, lang, scheme, active]);
  return useMemo(() => (active ? paletteItemsSync(query, lang, statics, query.trim() ? extra : []) : []), [query, extra, lang, statics, active]);
}
