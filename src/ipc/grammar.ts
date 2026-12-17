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

/** One parsing of a lemma in the paradigm explorer (`commands/grammar/paradigm.rs`). */
export interface ParadigmCellDto {
  /** [dimension, value] pairs of the dimensions the parsing fills. */
  feats: [GrammarDim, string][];
  count: number;
  /** Surface forms (accent-normalised) with counts, most frequent first (at most 8). */
  forms: [string, number][];
  moreForms: number;
}

export interface ParadigmDto {
  testament: GrammarTestament;
  strong: number;
  total: number;
  formCount: number;
  cells: ParadigmCellDto[];
  truncated: boolean;
}

/** One verse of a chapter's grammar hits (`commands/grammar/chapter.rs`). */
export interface ChapterHitVerse {
  canonId: number;
  /** `src_word.id` of the matched words, in text order. */
  wordIds: number[];
  matches: number;
}

/** Hits of a grammar query in one chapter (reader grammar filters); the query's own ranges are ignored. */
export interface ChapterHits {
  book: number;
  chapter: number;
  matches: number;
  verses: ChapterHitVerse[];
  /** The id cap (4,000) cut the list. */
  truncated: boolean;
}

export const grammarApi = {
  /** Hits of `query` in one chapter of its testament (book 1–66, chapter 1–150). */
  chapterHits: (query: GrammarQueryDto, book: number, chapter: number) => invoke<ChapterHits>('grammar_chapter_hits', { query, book, chapter }),
  paradigm: (testament: GrammarTestament, strong: number, basis: GrammarBasis) => invoke<ParadigmDto>('grammar_paradigm', { testament, strong, basis }),
  search: (query: GrammarQueryDto, book: number | null, offset: number, limit: number) =>
    invoke<GrammarPage>('grammar_search', { query, book, offset, limit }),
  facets: (testament: GrammarTestament) => invoke<GrammarFacets>('grammar_facets', { testament }),
};

/** `[grammar:key]` of a backend error (i18n `grammar.err.<key>`), else null. */
export function grammarErrorKey(e: unknown): string | null {
  return /\[grammar:([A-Za-z]+)\]/.exec(String(e))?.[1] ?? null;
}
