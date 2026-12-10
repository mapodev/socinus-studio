/**
 * Typed calls of the grammar search (`commands/grammar.rs`, V040-ACCORDANCE #1). Part of the IPC
 * layer; panels never call `invoke` directly.
 */
import { invoke } from './invoke';
import type { BookCount, Seg } from './api';

/** Morphology dimensions (same keys as `panels/lexicon/morphLabels.ts` `MORPH_DIMENSIONS`). */
export type GrammarDim = 'pos' | 'stem' | 'form' | 'tense' | 'voice' | 'mood' | 'case' | 'number' | 'gender' | 'person' | 'state';
export type GrammarTestament = 'NT' | 'OT';
/** NT text basis: Nestle-Aland, Textus Receptus, or every TAGNT word. */
export type GrammarBasis = 'na' | 'tr' | 'all';

export interface GrammarSlotDto {
  strongs: number[];
  lemma?: string;
  morph: Partial<Record<GrammarDim, string[]>>;
}

export type GrammarLinkKind = 'any' | 'within' | 'followed';

export interface GrammarLink {
  kind: GrammarLinkKind;
  distance: number;
  /** Same case, number and gender as the previous word. */
  agree: boolean;
}

export interface GrammarQueryDto {
  testament: GrammarTestament;
  basis: GrammarBasis;
  slots: GrammarSlotDto[];
  links: GrammarLink[];
  ranges: [number, number][];
}

export interface GrammarHit {
  canonId: number;
  book: number;
  chapter: number;
  verse: number;
  segs: Seg[];
}

export interface GrammarPage {
  total: number;
  matches: number;
  byBook: BookCount[];
  hits: GrammarHit[];
  more: boolean;
  ms: number;
}

export interface GrammarFacets {
  /** Part of speech (`*` = all) → dimension → [value, word count], most frequent first. */
  byPos: Record<string, Partial<Record<GrammarDim, [string, number][]>>>;
  words: number;
}

export const grammarApi = {
  search: (query: GrammarQueryDto, book: number | null, offset: number, limit: number) =>
    invoke<GrammarPage>('grammar_search', { query, book, offset, limit }),
  facets: (testament: GrammarTestament) => invoke<GrammarFacets>('grammar_facets', { testament }),
};

/** `[grammar:key]` of a backend error (i18n `grammar.err.<key>`), else null. */
export function grammarErrorKey(e: unknown): string | null {
  return /\[grammar:([A-Za-z]+)\]/.exec(String(e))?.[1] ?? null;
}
