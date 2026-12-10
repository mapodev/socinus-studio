/**
 * Word list manager (src-tauri/src/commands/wordlist.rs): the lemmas of a canon range of the
 * original text with counts in the range and in the testament, lexicon form and gloss. No passage
 * text; at most 10,000 entries.
 */
import { invoke } from './invoke';
import type { LText, Testament } from './api';

export interface WordListRequest {
  canonFrom: number;
  canonTo: number;
  /** At most this often in the testament (e.g. "≤ 10 times in the NT"). */
  maxTotal?: number | null;
  minTotal?: number | null;
  /** At least this often in the range. */
  minCount?: number | null;
  lang: 'de' | 'en' | 'pl';
}

export interface WordListEntry {
  testament: Testament;
  strong: number;
  lemma: string | null;
  translit: string | null;
  gloss: LText | null;
  count: number;
  total: number;
  /** First occurrence in the range (canon id). */
  first: number;
}

export interface WordList {
  entries: WordListEntry[];
  words: number;
  lemmas: number;
  truncated: boolean;
}

export const wordListApi = {
  list: (request: WordListRequest) => invoke<WordList>('word_list', { request }),
};
