/**
 * Einzige Stelle mit `invoke`: typisierte Aufrufe der Rust-Befehle (src-tauri/src/commands).
 * Neue Befehle hier ergänzen; Panels rufen nie `invoke` direkt auf.
 */
import { invoke } from '@tauri-apps/api/core';

export type Testament = 'OT' | 'NT';

export interface ContentStatus {
  ok: boolean;
  error: string | null;
  buildId: string | null;
  files: string[];
}

export interface VersionInfo {
  code: string;
  lang: string;
  title: string;
  license: string;
  attribution: string;
  protected: boolean;
  testaments: Testament[];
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
}

export interface SearchAlt {
  kind: 'term' | 'phrase' | 'prefix';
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
  title: string;
  author: string | null;
  lang: string;
}
export interface StrongHit {
  testament: Testament;
  number: number;
  lemma: string | null;
  translit: string | null;
  gloss: string | null;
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
  | { kind: 'rnt'; book: number; chapter: number; verses: number[] }
  | { kind: 'work'; workId: number; blocks: { blockId: number; start?: number; end?: number }[] };

function hexOf(text: string): string {
  return Array.from(new TextEncoder().encode(text), (b) => b.toString(16).padStart(2, '0')).join('');
}

export const api = {
  contentStatus: () => invoke<ContentStatus>('content_status'),
  listVersions: () => invoke<VersionInfo[]>('list_versions'),
  listBooks: (version: string) => invoke<BookInfo[]>('list_books', { version }),
  getChapter: (version: string, book: number, chapter: number) =>
    invoke<VerseRow[]>('get_chapter', { version, book, chapter }),
  getStrong: (testament: Testament, number: number) => invoke<StrongEntry | null>('get_strong', { testament, number }),
  getSrcWords: (ids: number[]) => invoke<SrcWord[]>('get_src_words', { ids }),
  searchBible: (version: string, query: SearchQueryDto, scope: SearchScope, offset: number, limit: number, withStats: boolean) =>
    invoke<BibleSearchPage>('search_bible', { version, query, scope, offset, limit, withStats }),
  searchStrong: (version: string, testament: Testament, number: number, scope: SearchScope, offset: number, limit: number, withStats: boolean) =>
    invoke<BibleSearchPage>('search_strong', { version, testament, number, scope, offset, limit, withStats }),
  searchStrongEntries: (text: string, limit: number) => invoke<StrongHit[]>('search_strong_entries', { text, limit }),
  searchWorks: (query: SearchQueryDto, filter: WorkFilter, offset: number, limit: number) =>
    invoke<WorkSearchPage>('search_works', { query, filter, offset, limit }),
  searchWorkFacets: () => invoke<WorkFacet[]>('search_work_facets'),
  searchAll: (version: string, query: SearchQueryDto, text: string, limit: number) =>
    invoke<AllSearch>('search_all', { version, query, text, limit }),
  shareProtected: (request: ShareProtectedRequest) => invoke<ShareProtected>('share_protected', { request }),
  /** Writes a finished PNG to `path` (an absolute .png path chosen in the save dialog). */
  shareWritePng: (path: string, png: Uint8Array) =>
    invoke<number>('share_write_png', png, { headers: { 'x-path': hexOf(path) } }),
};

/** Läuft die Oberfläche im Tauri-Fenster (und nicht in einem gewöhnlichen Browser)? */
export function inTauri(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}
