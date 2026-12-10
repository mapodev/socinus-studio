/**
 * Typed calls of the saved search commands (src-tauri/src/commands/searches.rs, V030 F10). Every
 * mutation is one undoable action (area `searches`).
 */
import { invoke } from './invoke';
import type { SearchScope, Testament } from './api';
import type { GrammarBasis, GrammarDim, GrammarLink, GrammarTestament } from './grammar';

/** Search tabs this version saves and runs. */
export const SAVED_KINDS = ['bible', 'works', 'strong', 'meaning', 'grammar'] as const;
/** Search tab a saved search belongs to. */
export type SavedSearchKind = (typeof SAVED_KINDS)[number];

/** One word of a saved grammar search (the builder's slot; 0.4.0). */
export interface SavedGrammarSlot {
  strongs: number[];
  /** Lexicon lemma shown next to the Strong number. */
  lemmaLabel?: string;
  /** Lemma typed in Greek/Hebrew letters. */
  lemma?: string;
  morph: Partial<Record<GrammarDim, string[]>>;
}

/** A grammar search as the builder holds it (the text form is the saved query, for reading). */
export interface SavedGrammar {
  testament: GrammarTestament;
  slots: SavedGrammarSlot[];
  links: GrammarLink[];
}

/** Filters of the tab; only the fields of its kind are set. */
export interface SavedSearchFilters {
  /** Bible, Strong and Meaning tabs: searched edition. */
  version?: string;
  /** Bible and Strong tabs: testament, book and chapter range. */
  scope?: SearchScope;
  /** Bible, Strong and Grammar tabs: named search range key (`builtin:gospels`, `saved:3`; 0.4.0). */
  range?: string;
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
  /** Grammar tab: the builder's words and links, and the NT text basis. */
  grammar?: SavedGrammar;
  basis?: GrammarBasis;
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

/** A named search range (0.4.0): the user's text and the canon ID spans parsed from it. */
export interface SearchRange {
  id: number;
  name: string;
  spec: string;
  spans: [number, number][];
  createdAt: number;
  updatedAt: number;
}

export interface SearchRangeInput {
  name: string;
  spec: string;
  spans: [number, number][];
}

/** Named search ranges (`commands/searches.rs`); every change is one undoable action. */
export const rangesApi = {
  list: () => invoke<SearchRange[]>('search_ranges'),
  create: (input: SearchRangeInput) => invoke<SearchRange>('search_range_create', { input }),
  update: (id: number, input: SearchRangeInput) => invoke<SearchRange>('search_range_update', { id, input }),
  delete: (id: number) => invoke<void>('search_range_delete', { id }),
};
