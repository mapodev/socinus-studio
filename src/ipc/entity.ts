/**
 * Typed calls of the passage page extras (`commands/guide.rs`: original words, repetitions, outline),
 * the entity pages, the visual set (`commands/entity.rs`) and the author citation fingerprint
 * (`commands/fingerprint.rs`). Part of the IPC layer; `api.ts`
 * re-exports `entityApi`, panels never call `invoke` directly.
 */
import { invoke } from './invoke';
import type { UiLang } from '../app/i18n';
import type { LText, Testament, TocEntry, WorkInfo } from './api';
import type { StrongBrief, WordInfo } from './reader';

export interface Repetition {
  testament: Testament;
  strong: number;
  count: number;
  /** Verses (canon IDs) the lemma occurs in. */
  verses: number[];
}

export interface Phrase {
  testament: Testament;
  strongs: number[];
  text: string;
  count: number;
  /** Word IDs where each occurrence starts. */
  starts: number[];
}

export interface OriginalText {
  words: WordInfo[];
  strongs: StrongBrief[];
  /** [testament, Strong number, occurrences in the whole Bible]. */
  totals: [Testament, number, number][];
  truncated: boolean;
  repetitions: Repetition[];
  phrases: Phrase[];
}

export interface OutlineItem {
  chapter: number;
  verse: number;
  level: 1 | 2;
  text: string;
  canonId: number;
}

export interface Outline {
  version: string;
  items: OutlineItem[];
  current: number[];
}

export interface CitedVerse {
  canonId: number;
  refs: number;
  works: number;
  text: string;
}

export interface BookCount {
  book: number;
  n: number;
}

export interface WorkCount {
  workId: number;
  title: string;
  author: string | null;
  lang: string;
  refs: number;
}

export interface WordPage {
  lang: string;
  topVerses: CitedVerse[];
}

export interface WorkPage {
  work: WorkInfo;
  sectionCount: number;
  toc: TocEntry[];
  books: BookCount[];
  totalRefs: number;
  topVerses: CitedVerse[];
  editions: WorkInfo[];
}

export interface AuthorPage {
  name: string;
  works: WorkInfo[];
  yearFrom: number | null;
  yearTo: number | null;
  books: BookCount[];
  totalRefs: number;
}

export interface BookKeyword {
  testament: Testament;
  strong: number;
  lemma: string | null;
  translit: string | null;
  /** Lexicon gloss in the interface language (fallback flagged). */
  gloss: LText | null;
  inBook: number;
  total: number;
}

export interface BookPage {
  book: number;
  chapters: number;
  verses: number;
  words: number;
  outline: Outline;
  keywords: BookKeyword[];
  lang: string;
  topVerses: CitedVerse[];
  topWorks: WorkCount[];
  totalRefs: number;
}

export interface BookStat {
  book: number;
  chapters: number;
  verses: number;
  words: number;
  refs: number;
  xrefs: number;
}

export interface IntertextWork {
  workId: number;
  title: string;
  author: string | null;
  lang: string;
  year: number | null;
  total: number;
  books: BookCount[];
}

export interface BookLink {
  ot: number;
  nt: number;
  n: number;
}

export interface PairVerses {
  total: number;
  links: { nt: number; otFrom: number; otTo: number }[];
}

/** A Bible passage as the works cite it, with its counts (`commands/fingerprint.rs`). */
export interface PassageCount {
  canonFrom: number;
  canonTo: number;
  refs: number;
  works: number;
}

export interface ChapterCount {
  book: number;
  chapter: number;
  refs: number;
  works: number;
}

export interface DecadeCount {
  /** First year of the decade (1570 = 1570–1579). */
  decade: number;
  refs: number;
  works: number;
}

/** Citation fingerprint of an author: counts and references only, never text. */
export interface AuthorFingerprint {
  name: string;
  works: number;
  totalRefs: number;
  otRefs: number;
  ntRefs: number;
  books: BookCount[];
  chapters: ChapterCount[];
  passages: PassageCount[];
  distinctPassages: number;
  decades: DecadeCount[];
  undatedRefs: number;
}

export interface CompareSide {
  name: string;
  works: number;
  totalRefs: number;
  distinctPassages: number;
}

export interface SharedPassage {
  canonFrom: number;
  canonTo: number;
  aRefs: number;
  aWorks: number;
  bRefs: number;
  bWorks: number;
}

export interface AuthorCompare {
  a: CompareSide;
  b: CompareSide;
  sharedCount: number;
  onlyACount: number;
  onlyBCount: number;
  /** Cosine similarity of the book distributions, 0–1. */
  bookSimilarity: number;
  books: { book: number; a: number; b: number }[];
  shared: SharedPassage[];
  onlyA: PassageCount[];
  onlyB: PassageCount[];
}

export interface CitingWork {
  workId: number;
  title: string;
  lang: string;
  year: number | null;
  refs: number;
}

export interface PassageWorks {
  total: number;
  works: CitingWork[];
}

export const entityApi = {
  original: (canonFrom: number, canonTo: number, lang: UiLang) => invoke<OriginalText>('guide_original', { canonFrom, canonTo, lang }),
  outline: (canonFrom: number, canonTo: number, version: string) => invoke<Outline>('guide_outline', { canonFrom, canonTo, version }),
  word: (testament: Testament, number: number, lang: string, version: string) => invoke<WordPage>('entity_word', { testament, number, lang, version }),
  work: (workId: number, version: string) => invoke<WorkPage>('entity_work', { workId, version }),
  author: (name: string) => invoke<AuthorPage>('entity_author', { name }),
  book: (book: number, lang: string, version: string) => invoke<BookPage>('entity_book', { book, lang, version }),
  books: () => invoke<BookStat[]>('explore_books'),
  intertext: (lang: string) => invoke<IntertextWork[]>('explore_intertext', { lang }),
  otNt: () => invoke<BookLink[]>('explore_ot_nt'),
  pairVerses: (ot: number, nt: number) => invoke<PairVerses>('explore_pair_verses', { ot, nt }),
  fingerprint: (name: string) => invoke<AuthorFingerprint>('author_fingerprint', { name }),
  compareAuthors: (a: string, b: string) => invoke<AuthorCompare>('author_compare', { a, b }),
  passageWorks: (name: string, canonFrom: number, canonTo: number, lang: string) =>
    invoke<PassageWorks>('author_passage_works', { name, canonFrom, canonTo, lang }),
};
