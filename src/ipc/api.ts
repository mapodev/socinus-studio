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
