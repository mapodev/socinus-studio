/**
 * Typed calls of the witness view and the construction finder (`commands/textcrit.rs`). Part of
 * the IPC layer; panels never call `invoke` directly.
 */
import { invoke } from '@tauri-apps/api/core';

/** Witness class of a TAGNT word: in both texts, TR/KJV only, NA only, NA word where the TR reads differently, other. */
export type WitnessClass = 'both' | 'tr' | 'na' | 'diff' | 'other';

export interface WitnessBook {
  book: number;
  verses: number;
  majorVerses: number;
  tr: number;
  na: number;
  diff: number;
}

export interface WitnessVerseSummary {
  canonId: number;
  tr: number;
  na: number;
  diff: number;
  other: number;
  /** At least one difference affects the translation. */
  major: boolean;
}

export interface WitnessWord {
  id: number;
  surface: string;
  strong: number | null;
  morph: string | null;
  /** TAGNT word type (`NKO`, `N(K)O` …). */
  code: string;
  class: WitnessClass;
  major: boolean;
}

export interface WitnessVerse {
  canonId: number;
  words: WitnessWord[];
}

export interface WordMark {
  id: number;
  class: WitnessClass;
  major: boolean;
}

export type ConstructionPreset = 'sharp' | 'colwell' | 'theos' | 'ho-on' | 'ego-eimi' | 'proskyneo';
export type TextBasis = 'na' | 'tr';

export interface HitWord {
  id: number;
  surface: string;
  strong: number | null;
  morph: string | null;
  role: string | null;
  witness: WitnessClass;
}

export interface ConstructionHit {
  canonId: number;
  words: HitWord[];
  group: string;
  label: string | null;
  approx: boolean;
  witness: WitnessClass[];
}

export interface ConstructionResult {
  total: number;
  truncated: boolean;
  hits: ConstructionHit[];
  groups: Record<string, number>;
  labels: Record<string, number>;
  lemmas: Record<string, { lemma: string; gloss: string | null }>;
}

export const textcritApi = {
  witnessBooks: () => invoke<WitnessBook[]>('witness_books'),
  witnessVerses: (book: number) => invoke<WitnessVerseSummary[]>('witness_verses', { book }),
  witnessChapter: (book: number, chapter: number) => invoke<WitnessVerse[]>('witness_chapter', { book, chapter }),
  witnessMarks: (book: number, chapter: number) => invoke<WordMark[]>('witness_marks', { book, chapter }),
  constructionRun: (preset: ConstructionPreset, basis: TextBasis, options: { broad?: boolean }, book: number | null) =>
    invoke<ConstructionResult>('construction_run', { preset, basis, options, book }),
};
