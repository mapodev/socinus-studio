/**
 * Typed calls of the meaning-based commands (src-tauri/src/commands/semantic.rs): concept search,
 * verses like this, spelling suggestions and cited answers. Part of the IPC layer; `api.ts`
 * re-exports `semanticApi`, panels never call `invoke` directly. Nothing here generates text:
 * every item is an existing verse or paragraph.
 */
import { invoke } from '@tauri-apps/api/core';
import type { Excerpt } from './api';

export type ConceptScope = 'bible' | 'works' | 'all';

export interface ConceptVerse {
  book: number;
  chapter: number;
  verse: number;
  canonId: number;
  text: string;
  /** Cosine similarity to the query (0 … 1). */
  score: number;
  /** Number of the best-matching work paragraphs that cite this verse. */
  cited: number;
  /** Matching BSB section heading above the verse (English verses only). */
  heading: string | null;
}

export interface ConceptWork {
  workId: number;
  workTitle: string;
  author: string | null;
  sectionId: number;
  sectionTitle: string | null;
  blockId: number;
  excerpt: Excerpt;
  score: number;
}

export interface ConceptResult {
  version: string;
  verseLang: string;
  workLang: string;
  /** The query has no known word pieces: nothing was searched. */
  noMeaning: boolean;
  verses: ConceptVerse[];
  works: ConceptWork[];
  ms: number;
}

export interface SharedLemma {
  testament: 'OT' | 'NT';
  strong: number;
  lemma: string | null;
}

export interface SimilarVerse extends ConceptVerse {
  shared: SharedLemma[];
}

export interface SimilarResult {
  version: string;
  source: ConceptVerse | null;
  verses: SimilarVerse[];
  ms: number;
}

export type SpellTarget = { kind: 'bible'; version: string } | { kind: 'works'; lang: string };

export interface Spelling {
  /** The query with unknown words replaced by the closest known word. */
  text: string;
  /** [typed, suggested] pairs. */
  changes: [string, string][];
}

export interface AnswerExcerpt {
  workId: number;
  workTitle: string;
  author: string | null;
  sectionId: number;
  sectionTitle: string | null;
  blockId: number;
  /** The question this paragraph answers (catechism style). */
  question: string | null;
  excerpt: Excerpt;
}

export interface CitedAnswer {
  lang: string;
  version: string;
  noMeaning: boolean;
  excerpts: AnswerExcerpt[];
  /** Matching verses (first page only). */
  verses: ConceptVerse[];
  /** Cursor for "more"; null when nothing more may be shown. */
  next: number | null;
  ms: number;
}

export const semanticApi = {
  conceptSearch: (query: string, scope: ConceptScope, lang: string, version?: string | null, limit = 50) =>
    invoke<ConceptResult>('concept_search', { query, scope, lang, version: version ?? null, limit }),
  similarVerses: (canonId: number, lang: string, version?: string | null, limit = 30) =>
    invoke<SimilarResult>('similar_verses', { canonId, lang, version: version ?? null, limit }),
  spellingSuggest: (text: string, target: SpellTarget) => invoke<Spelling | null>('spelling_suggest', { text, target }),
  citedAnswer: (question: string, lang: string, version?: string | null, cursor = 0) =>
    invoke<CitedAnswer>('cited_answer', { question, lang, version: version ?? null, cursor }),
};
