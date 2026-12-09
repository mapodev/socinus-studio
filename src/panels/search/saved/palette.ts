/**
 * One-box results for saved searches (V030 F10): "Saved search: <name>" for every saved search
 * whose name or query matches; typing the feature name ("gespeich…", "saved s…") lists them all.
 * Choosing one opens the Search panel with the search, its tab and filters.
 */
import { translate, UI_LANGS, type UiLang } from '../../../app/i18n';
import { useSettings } from '../../../app/store';
import { openPanel } from '../../../app/workspaceApi';
import type { PaletteItem } from '../../../app/palette/sources';
import { inTauri, listenUserDataChanged } from '../../../ipc/api';
import { searchesApi, type SavedSearch } from '../../../ipc/searches';
import { knownKind, matchSaved, namesFeature, runParams, sortSaved } from './model';
import '../texts';
import '../meaningTexts';
import './texts';

const MAX_ITEMS = 12;

export function savedSearchItems(list: readonly SavedSearch[], query: string, lang: UiLang): PaletteItem[] {
  const all = namesFeature(
    query,
    UI_LANGS.flatMap((l) => [translate(l, 'search.saved.feature'), translate(l, 'search.saved.list')]),
  );
  return sortSaved(
    list.filter((s) => knownKind(s.kind)),
    lang,
  )
    .map((s) => ({ s, m: matchSaved(s, query, all) }))
    .filter(({ m }) => m > 0)
    .sort((a, b) => b.m - a.m)
    .slice(0, MAX_ITEMS)
    .map(({ s, m }) => ({
      id: `saved-search-${s.id}`,
      label: translate(lang, 'search.saved.palette', { name: s.name }),
      hint: `${translate(lang, `search.tab.${s.kind}`)}${s.query && s.query !== s.name ? ` · ${s.query}` : ''}`,
      fixedScore: 650 + m * 20,
      run: () => openPanel('search', runParams(s) ?? {}, { reuse: true }),
    }));
}

/** The list, loaded once and again after each change of saved searches (not on every keystroke). */
let cached: Promise<SavedSearch[]> | null = null;
let listening = false;
function savedList(): Promise<SavedSearch[]> {
  if (!listening) {
    listening = true;
    void listenUserDataChanged((area) => {
      if (area === 'searches' || area === 'all') cached = null;
    }).catch(() => {
      listening = false;
    });
  }
  if (!cached) {
    const load: Promise<SavedSearch[]> = searchesApi.list().catch((e: unknown) => {
      // Only this load is forgotten; a newer one (after a change) stays.
      if (cached === load) cached = null;
      throw e;
    });
    cached = load;
  }
  return cached;
}

void import('../../../app/CommandPalette').then((m) =>
  m.registerPaletteSource(async (q) => {
    if (!inTauri() || q.trim().length < 2) return [];
    return savedSearchItems(await savedList(), q, useSettings.getState().uiLang);
  }),
);
