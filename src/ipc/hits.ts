/**
 * Typed calls of the hit analysis (`commands/hits.rs`, V040-ACCORDANCE #6) and the one-step
 * "search result → verse list" command. Part of the IPC layer; panels never call `invoke`.
 */
import { invoke } from './invoke';
import type { Anchor, Collection, SearchQueryDto, SearchScope, Testament } from './api';
import type { GrammarQueryDto } from './grammar';

/** What to analyse: the inputs of the Bible, Strong or grammar search. */
export type HitSource =
  | { kind: 'bible'; version: string; query: SearchQueryDto; scope: SearchScope }
  | { kind: 'strong'; version: string; testament: Testament; number: number; scope: SearchScope }
  | { kind: 'grammar'; query: GrammarQueryDto };

/** `[canon ID, book, chapter]` (book and chapter in the edition's numbering). */
export type VerseRef = [number, number, number];

export interface FormCount {
  form: string;
  count: number;
  /** Indices into `HitAnalysis.refs`. */
  verses: number[];
}

export interface HitAnalysis {
  refs: VerseRef[];
  truncated: boolean;
  /** `[book, chapter, words]` of the searched text. */
  words: [number, number, number][];
  /** Strong: renderings in the edition; grammar: matched forms. */
  forms: FormCount[];
  /** Strong: original-language forms. */
  originals: FormCount[];
  ms: number;
}

/** Most passages `createListWithItems` takes (`MAX_BULK_ITEMS` in `user/model.rs`). */
export const MAX_LIST_ITEMS = 2000;

export const hitsApi = {
  analyse: (source: HitSource) => invoke<HitAnalysis>('search_hit_analysis', { source }),
  createListWithItems: (name: string, anchors: Anchor[]) =>
    invoke<Collection>('user_create_collection_with_items', { name, description: '', anchors }),
};
