/**
 * Instant Details (src-tauri/src/commands/instant.rs): one bounded summary of a word — lexicon form,
 * parsing in plain words, glosses, a short excerpt of the main full lexicon, occurrences and, for Old
 * Testament words, the Septuagint at the same verse. No bulk text.
 */
import { invoke } from './invoke';
import type { LText, Testament } from './api';
import type { UiLang } from '../app/i18n';

export interface LexExcerpt {
  dataset: string;
  title: string;
  license: string;
  headword: string;
  text: string;
  more: boolean;
}

export interface LxxVerse {
  chapter: number;
  verse: number;
  text: string;
}

export interface InstantWord {
  testament: Testament;
  number: number;
  lemma: string | null;
  translit: string | null;
  pronunciation: string | null;
  gloss: LText | null;
  def: LText | null;
  surface: string | null;
  morph: string | null;
  morphLabel: LText | null;
  wordGloss: LText | null;
  occurrences: number | null;
  lexicon: LexExcerpt | null;
  lxx: LxxVerse | null;
}

export const instantApi = {
  word: (testament: Testament, number: number, srcWordId: number | null, canonId: number | null, lang: UiLang) =>
    invoke<InstantWord | null>('instant_word', { testament, number, srcWordId, canonId, lang }),
};
