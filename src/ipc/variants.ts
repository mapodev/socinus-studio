/**
 * Translation variants around the word-study rendering donut (commands/wordstudy/variants.rs):
 * reverse view of a rendering, its verses, root and related words, Septuagint correspondence.
 */
import { invoke } from '@tauri-apps/api/core';
import type { LText, Testament } from './api';
import type { UiLang } from '../app/i18n';

export interface LemmaRef {
  testament: Testament;
  number: number;
  lemma: string | null;
  translit: string | null;
  gloss: LText | null;
}

export interface VariantSources {
  version: string;
  key: string;
  total: number;
  items: (LemmaRef & { n: number })[];
  more: number;
  moreN: number;
  /** Very frequent word: candidate verses were cut, counts are a lower bound. */
  partial: boolean;
  ms: number;
}

export interface VariantVerse {
  canonId: number;
  book: number;
  chapter: number;
  verse: number;
  text: string;
  /** Rendered tokens, UTF-16 ranges. */
  marks: [number, number][];
}

export interface VariantVerses {
  n: number;
  total: number;
  verses: number;
  offset: number;
  rows: VariantVerse[];
}

export type Relation = 'source' | 'derived' | 'sibling';

export interface RelatedWords {
  roots: number[];
  items: (LemmaRef & { relation: Relation; n: number })[];
  more: number;
}

export interface Septuagint {
  available: boolean;
  forms: number;
  verses: number;
  /** More LXX verses than the read limit: the statistic covers `limit` of them. */
  partial: boolean;
  limit: number;
  items: (LemmaRef & { n: number; score: number })[];
  ms: number;
}

export const variantsApi = {
  sources: (testament: Testament, version: string, key: string, lang: UiLang) =>
    invoke<VariantSources>('word_variant_sources', { testament, version, key, lang }),
  verses: (testament: Testament, number: number, opts: { with: number[]; version: string; keys: string[]; offset: number; limit: number }) =>
    invoke<VariantVerses>('word_variant_verses', { testament, number, with: opts.with, version: opts.version, keys: opts.keys, offset: opts.offset, limit: opts.limit }),
  related: (testament: Testament, number: number, lang: UiLang) => invoke<RelatedWords>('word_related', { testament, number, lang }),
  septuagint: (testament: Testament, number: number, lang: UiLang) => invoke<Septuagint>('word_septuagint', { testament, number, lang }),
};
