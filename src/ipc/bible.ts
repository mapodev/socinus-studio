/**
 * Shared IPC types and the types of the Bible text, search and share calls (`commands/bible.rs`,
 * `commands/search.rs`, `commands/share.rs`). Part of the IPC layer; `api.ts` re-exports everything.
 */
import type { UiLang } from '../app/i18n';

export type Testament = 'OT' | 'NT';

/**
 * Word information in a known language (`commands/wordstudy/text.rs`): `fallback` is set when the
 * interface language has no text for this field and another language (usually English) stands in.
 */
export interface LText {
  text: string;
  lang: UiLang;
  fallback: boolean;
}

/** A file chosen in the save dialog: `ticket` for the writing command, `path` to show. */
export interface SaveTarget {
  ticket: string;
  path: string;
}

export interface ContentStatus {
  ok: boolean;
  error: string | null;
  buildId: string | null;
  files: string[];
  /** The open data package: being checked, missing or refused (`openDataError`), or not needed. */
  openData: 'available' | 'pending' | 'unavailable' | 'absent';
  openDataError: string | null;
}

/** Verses of a protected chapter that may be read aloud (contiguous from the start verse). */
export interface SpeechGrant {
  verses: number[];
  /** The chapter goes on after them; reading on is a new action. */
  truncated: boolean;
}

export interface VersionInfo {
  code: string;
  lang: string;
  title: string;
  license: string;
  attribution: string;
  protected: boolean;
  testaments: Testament[];
  /** Imported by the user (module manager); `short` is its label in version lists. */
  module: boolean;
  short: string;
}

export interface BookInfo {
  book: number;
  osis: string;
  testament: Testament;
  nameDe: string;
  nameEn: string;
  abbrDe: string;
  abbrEn: string;
  nameLocal: string | null;
  /** The edition's own short form (MyBible `short_name`), if it differs from `nameLocal`. */
  abbrLocal?: string | null;
  chapterCount: number;
}

export interface VerseRow {
  book: number;
  chapter: number;
  verse: number;
  canonId: number;
  text: string;
  tokensJson: string;
}

export interface StrongEntry {
  testament: Testament;
  number: number;
  lemma: string | null;
  translit: string | null;
  pronunciation: string | null;
  glossEn: string | null;
  defEn: string | null;
  glossDe: string | null;
  defDe: string | null;
  statsJson: string | null;
  /** Gloss and definition in the requested language. */
  gloss: LText | null;
  def: LText | null;
}

export interface SrcWord {
  id: number;
  testament: Testament;
  canonId: number;
  ordinal: number;
  surface: string;
  strong: number | null;
  morph: string | null;
  glossEn: string | null;
  /** Context gloss and morphology label in the requested language. */
  gloss: LText | null;
  morphLabel: LText | null;
}

export interface SearchAlt {
  kind: 'term' | 'phrase' | 'prefix' | 'wild';
  text: string;
}
export interface SearchQueryDto {
  all: SearchAlt[][];
  not: SearchAlt[];
  near: { a: SearchAlt; b: SearchAlt; distance: number }[];
}
export interface SearchScope {
  testament?: Testament;
  bookFrom?: number;
  bookTo?: number;
  chapterFrom?: number;
  chapterTo?: number;
  /** Named search range: canon ID spans (inclusive), any of them (0.4.0). */
  ranges?: [number, number][];
}
export interface Seg {
  t: string;
  h: boolean;
}
export interface VerseHit {
  book: number;
  chapter: number;
  verse: number;
  canonId: number;
  segs: Seg[];
}
export interface BookCount {
  book: number;
  count: number;
}
export interface BibleSearchPage {
  total: number;
  byBook: BookCount[];
  hits: VerseHit[];
  more: boolean;
  protected: boolean;
  ms: number;
}
export interface WorkFilter {
  lang?: string;
  author?: string;
  workId?: number;
}
export interface WorkCount {
  workId: number;
  title: string;
  author: string | null;
  lang: string;
  count: number;
}
export interface WorkHit {
  workId: number;
  workTitle: string;
  sectionId: number;
  sectionTitle: string | null;
  blockId: number;
  kind: 'block' | 'footnote';
  segs: Seg[];
}
export interface WorkSearchPage {
  total: number;
  works: WorkCount[];
  hits: WorkHit[];
  more: boolean;
  ms: number;
}
export interface WorkFacet {
  id: number;
  /** Stable across content updates (with `lang`); `id` is not. `null` if the catalog has none. */
  slug: string | null;
  title: string;
  author: string | null;
  lang: string;
}
export interface StrongHit {
  testament: Testament;
  number: number;
  lemma: string | null;
  translit: string | null;
  gloss: LText | null;
}
export interface AllSearch {
  bible: BibleSearchPage;
  works: WorkSearchPage;
  lexicon: StrongHit[];
}

export interface ShareVerse {
  chapter: number;
  verse: number;
  text: string;
}

export interface SharePart {
  text: string;
  adjacent: boolean;
}

export interface ShareWorkMeta {
  title: string;
  author: string | null;
  lang: string;
  section: string | null;
}

/** Protected text for share cards, already limited by the guard and the share limits. */
export interface ShareProtected {
  verses: ShareVerse[];
  parts: SharePart[];
  work: ShareWorkMeta | null;
  truncated: boolean;
}

export type ShareProtectedRequest =
  | { kind: 'work'; workId: number; blocks: { blockId: number; start?: number; end?: number }[] };
