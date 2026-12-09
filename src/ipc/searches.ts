/**
 * Typed calls of the saved search commands (src-tauri/src/commands/searches.rs, V030 F10). Every
 * mutation is one undoable action (area `searches`).
 */
import { invoke } from '@tauri-apps/api/core';
import type { SearchScope, Testament } from './api';

/** Search tabs this version saves and runs. */
export const SAVED_KINDS = ['bible', 'works', 'strong', 'meaning'] as const;
/** Search tab a saved search belongs to. */
export type SavedSearchKind = (typeof SAVED_KINDS)[number];

/** Filters of the tab; only the fields of its kind are set. */
export interface SavedSearchFilters {
  /** Bible, Strong and Meaning tabs: searched edition. */
  version?: string;
  /** Bible and Strong tabs: testament, book and chapter range. */
  scope?: SearchScope;
  /** Strong tab: the lexicon entry picked from the candidates (a typed "G26" stays in the query). */
  strong?: { testament: Testament; number: number };
  /** Meaning tab: verses, work paragraphs or both. */
  area?: 'bible' | 'works' | 'all';
  /** Works tab; Meaning tab: language of the work paragraphs. */
  lang?: string;
  author?: string;
  /** Works tab: the picked work. `workId` changes with content updates; `work` names it stably. */
  workId?: number;
  work?: { slug: string; lang: string; title: string };
}

export interface SavedSearch {
  id: number;
  name: string;
  /** A newer version's backup may bring tabs this version does not know (shown as not available). */
  kind: SavedSearchKind | (string & {});
  query: string;
  filters: SavedSearchFilters;
  createdAt: number;
  updatedAt: number;
}

export interface SavedSearchInput {
  name: string;
  kind: SavedSearchKind;
  query: string;
  filters: SavedSearchFilters;
}

/** Result of saving: `existed` when the same search was saved already (`search` is that entry). */
export interface SavedResult {
  search: SavedSearch;
  existed: boolean;
}

export const searchesApi = {
  list: () => invoke<SavedSearch[]>('saved_searches'),
  create: (input: SavedSearchInput) => invoke<SavedResult>('saved_search_create', { input }),
  rename: (id: number, name: string) => invoke<SavedSearch>('saved_search_rename', { id, name }),
  delete: (id: number) => invoke<void>('saved_search_delete', { id }),
};
