/** Palette items, sources registered by other modules, and the list of recently used items. */

export type PaletteSection = 'go' | 'command' | 'panel' | 'setting' | 'search';

export interface PaletteItem {
  id: string;
  label: string;
  hint?: string;
  run: () => void;
  /** Extra words the fuzzy match looks at (synonyms, other languages). */
  keywords?: string;
  /** Shortcut shown on the right, e.g. "⌘N". */
  shortcut?: string;
  section?: PaletteSection;
  /** Already matched by its source (search hits, references): kept and ranked by this score. */
  fixedScore?: number;
  /** Shown in the "recent" group of the empty box. */
  recent?: boolean;
}

/** A source of items; `signal` aborts once the caller moved on to another query (or unmounted). */
export type PaletteSource = (query: string, signal?: AbortSignal) => PaletteItem[] | Promise<PaletteItem[]>;

export const sources: PaletteSource[] = [];

/** Adds a source of items (works, notes, search hits …); called with every query. */
export function registerPaletteSource(src: PaletteSource): void {
  sources.push(src);
}

const RECENT_KEY = 'sozzini.palette.recent';
const RECENT_MAX = 20;

/** A used item: its id and the query that produced it (to rebuild items with arguments). */
export interface RecentEntry {
  id: string;
  query: string;
}

export function loadRecent(): RecentEntry[] {
  try {
    const v = JSON.parse(localStorage.getItem(RECENT_KEY) ?? '[]') as unknown;
    if (!Array.isArray(v)) return [];
    return v
      .filter((e): e is RecentEntry => typeof e === 'object' && e !== null && typeof (e as RecentEntry).id === 'string')
      .map((e) => ({ id: e.id, query: typeof e.query === 'string' ? e.query : '' }))
      .slice(0, RECENT_MAX);
  } catch {
    return [];
  }
}

export function pushRecent(entry: RecentEntry): void {
  try {
    const next = [entry, ...loadRecent().filter((e) => e.id !== entry.id)].slice(0, RECENT_MAX);
    localStorage.setItem(RECENT_KEY, JSON.stringify(next));
  } catch {
    // Storage full or unavailable: recents are a convenience only.
  }
}
