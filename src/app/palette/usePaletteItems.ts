/** The one-box engine shared by the ⌘K palette and the start page: built-ins + sources, ranked. */
import { useEffect, useMemo, useState } from 'react';
import { useSettings } from '../store';
import type { UiLang } from '../i18n';
import { dynamicItems, staticItems } from './builtins';
import { rankItems } from './rank';
import { loadRecent, pushRecent, sources, type PaletteItem } from './sources';

/** Shown in the empty box after the recent items. */
const SUGGESTED = [
  'open-reader', 'open-search', 'open-library', 'open-guide', 'open-wordstudy', 'action-new-note', 'action-new-deck',
  'action-settings', 'action-shortcuts',
];

/** Items for `query`: recent first when empty; source hits after the built-ins. */
export function paletteItemsSync(query: string, lang: UiLang, extra: readonly PaletteItem[] = []): PaletteItem[] {
  const recent = loadRecent();
  const statics = staticItems(lang);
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

/** Runs an item and remembers it for "recent first". */
export function runPaletteItem(item: PaletteItem, query: string): void {
  const at = item.id.indexOf('@');
  if (at > 0) pushRecent({ id: item.id.slice(0, at), query: item.id.slice(at + 1) });
  else pushRecent({ id: item.id, query: item.id.startsWith('open-') || item.id.startsWith('action-') ? '' : query.trim() });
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
    Promise.all(sources.map((s) => Promise.resolve(s(query, ended.signal)).catch(() => [] as PaletteItem[])))
      // Source hits rank like a good substring match, in their source order.
      .then((lists) => alive && setExtra(lists.flat().map((i, n) => ({ ...i, fixedScore: i.fixedScore ?? 640 - Math.min(n, 40), section: i.section ?? 'search' }))))
      .catch(() => undefined);
    return () => {
      alive = false;
      ended.abort();
    };
  }, [query, active]);

  return useMemo(() => {
    if (!active) return [];
    return paletteItemsSync(query, lang, query.trim() ? extra : []);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the items read the scheme from the store (checked entries)
  }, [query, extra, lang, scheme, active]);
}
