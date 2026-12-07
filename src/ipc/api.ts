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

// --- Library (commands/library.rs) ----------------------------------------------------------

export interface WorkInfo {
  id: number;
  slug: string;
  lang: string;
  title: string;
  author: string | null;
  yearOrig: number | null;
  edition: string | null;
  status: string;
}

export interface TocEntry {
  id: number;
  parentId: number | null;
  ordinal: number;
  level: number;
  title: string;
}

export interface WorkToc {
  work: WorkInfo;
  sections: TocEntry[];
}

/** Inline mark; range [start, end) in UTF-16. */
export interface Mark {
  kind: string;
  start: number;
  end: number;
  key?: string;
  href?: string;
}

export interface RefSpan {
  start: number;
  end: number;
  canonFrom: number;
  canonTo: number;
}

export interface WorkBlock {
  id: number;
  sectionId: number;
  ordinal: number;
  kind: string;
  text: string;
  marks: Mark[];
  level: number | null;
  refs: RefSpan[];
}

export interface WorkFootnote {
  id: number;
  blockId: number;
  ordinal: number;
  text: string;
  marks: Mark[];
  refs: RefSpan[];
}

export interface GlossaryEntry {
  key: string;
  name: string;
  text: string;
  marks: Mark[];
}

export interface WorkSection {
  workId: number;
  section: TocEntry;
  prevId: number | null;
  nextId: number | null;
  blocks: WorkBlock[];
  footnotes: WorkFootnote[];
  glossary: GlossaryEntry[];
}

export interface WorkRefEntry {
  canonFrom: number;
  canonTo: number;
  locations: { sectionId: number; blockId: number }[];
}

// --- Passage guide (commands/guide.rs) ------------------------------------------------------

export interface Excerpt {
  text: string;
  highlightStart: number;
  highlightEnd: number;
  cutStart: boolean;
  cutEnd: boolean;
}

export type HitTier = 'verse' | 'range' | 'chapter';

export interface GuideHit {
  refId: number;
  tier: HitTier;
  workId: number;
  workTitle: string;
  workAuthor: string | null;
  workLang: string;
  sectionId: number;
  sectionTitle: string;
  blockId: number;
  inFootnote: boolean;
  raw: string;
  canonFrom: number;
  canonTo: number;
  excerpt: Excerpt;
}

export interface GuideRefs {
  total: number;
  hits: GuideHit[];
}

export interface PassageVerse {
  canonId: number;
  book: number;
  chapter: number;
  verse: number;
  text: string;
}

export interface PassageText {
  version: string;
  verses: PassageVerse[];
}

export interface CrossRef {
  sourceCanon: number;
  anchorWord: string;
  targetFrom: number;
  targetTo: number;
  preview: string;
}

export interface Keyword {
  testament: Testament;
  strong: number;
  lemma: string | null;
  translit: string | null;
  glossDe: string | null;
  glossEn: string | null;
  total: number;
  inPassage: number;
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
  listWorks: () => invoke<WorkInfo[]>('list_works'),
  getWorkToc: (workId: number) => invoke<WorkToc>('get_work_toc', { workId }),
  getWorkSection: (workId: number, sectionId?: number | null, blockId?: number | null) =>
    invoke<WorkSection>('get_work_section', { workId, sectionId: sectionId ?? null, blockId: blockId ?? null }),
  getWorkRefIndex: (workId: number) => invoke<WorkRefEntry[]>('get_work_ref_index', { workId }),
  guideRefLangs: () => invoke<string[]>('guide_ref_langs'),
  guideWorkRefs: (canonFrom: number, canonTo: number, lang: string, offset = 0, limit = 40) =>
    invoke<GuideRefs>('guide_work_refs', { canonFrom, canonTo, lang, offset, limit }),
  passageText: (versions: string[], canonFrom: number, canonTo: number) =>
    invoke<PassageText[]>('passage_text', { versions, canonFrom, canonTo }),
  guideCrossRefs: (canonFrom: number, canonTo: number, version: string) =>
    invoke<CrossRef[]>('guide_cross_refs', { canonFrom, canonTo, version }),
  guideKeywords: (canonFrom: number, canonTo: number) => invoke<Keyword[]>('guide_keywords', { canonFrom, canonTo }),
};

/** Läuft die Oberfläche im Tauri-Fenster (und nicht in einem gewöhnlichen Browser)? */
export function inTauri(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}
