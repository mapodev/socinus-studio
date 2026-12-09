/**
 * Imported modules (F18, src-tauri/src/commands/modindex.rs): background index with progress,
 * outline tree, one search over all imported modules, concordance of imported Bibles and the
 * reverse reference index ("Cited in your imported books").
 */
import { invoke } from '@tauri-apps/api/core';
import type { EntryHit, ModuleRef } from './modules';

export interface IndexProgress {
  phase: 'indexing' | 'done' | 'cancelled';
  done: number;
  total: number;
  /** Title of the module being indexed. */
  name: string;
  failed: number;
}

/** Book: TOC entry (`sectionId`, `anchor`); Bible: one node per book (`book`, `chapters`). */
export interface OutlineNode {
  level: number;
  title: string;
  sectionId: number | null;
  anchor: string | null;
  book: number | null;
  chapters: number | null;
}

export interface VerseHit {
  module: ModuleRef;
  canonId: number;
  book: number;
  chapter: number;
  verse: number;
  snippet: string;
}

export interface ImportedHits {
  entries: EntryHit[];
  verses: VerseHit[];
  ms: number;
}

export interface StrongCount {
  strong: string;
  count: number;
}

export interface Concordance {
  word: string;
  total: number;
  /** `[book, verses]` in canonical order. */
  byBook: [number, number][];
  strongs: StrongCount[];
  hits: VerseHit[];
}

export interface CitedIn {
  module: ModuleRef;
  sectionId: number;
  sectionTitle: string;
  block: number;
  label: string;
  canonFrom: number;
  canonTo: number;
  snippet: string;
}

export const INDEX_EVENT = 'modules://index';

export const modIndexApi = {
  /** Rebuilds the indexes of all modules (`all`) or of those imported before the current version; returns the number queued (0 = already running). */
  start: (all: boolean) => invoke<number>('modules_index_start', { all }),
  cancel: () => invoke<void>('modules_index_cancel'),
  status: () => invoke<IndexProgress | null>('modules_index_status'),
  /** Rebuilds one module's indexes as a background run (progress on `modules://index`). */
  indexOne: (id: number) => invoke<number>('modules_index_one', { id }),
  outline: (id: number, lang: string) => invoke<OutlineNode[]>('modules_outline', { id, lang }),
  searchAll: (query: string, id?: number | null, limit?: number) => invoke<ImportedHits>('modules_search_all', { query, id: id ?? null, limit: limit ?? null }),
  concordance: (id: number, word: string, limit?: number) => invoke<Concordance>('modules_concordance', { id, word, limit: limit ?? null }),
  citedIn: (canonId: number, limit?: number) => invoke<CitedIn[]>('modules_cited_in', { canonId, limit: limit ?? null }),
  onIndex: async (cb: (p: IndexProgress) => void): Promise<() => void> => {
    const { listen } = await import('@tauri-apps/api/event');
    return listen<IndexProgress>(INDEX_EVENT, (e) => cb(e.payload));
  },
};
