/**
 * Types of the passage guide (`commands/guide.rs`), the slides and the export grants (`guard::ExportGrant`).
 * Part of the IPC layer; `api.ts` re-exports everything.
 */
import type { LText, Testament } from './bible';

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
  gloss: LText | null;
  total: number;
  inPassage: number;
}

export interface DeckMeta {
  id: string;
  title: string;
  updatedAt: number;
  slideCount: number;
}

export interface QuoteText {
  text: string;
  workTitle: string;
  author: string | null;
  lang: string;
  truncated: boolean;
}

/** Quote range around a work reference (offsets only, no text; `slides_quote_windows`). */
export interface QuoteWindow {
  refId: number;
  workId: number;
  blockId: number;
  sectionId: number;
  start: number;
  end: number;
  author: string | null;
  workTitle: string;
  sectionTitle: string;
}

export interface HeadingRow {
  chapter: number;
  verse: number;
  level: number;
  text: string;
}

export interface MonitorInfo {
  index: number;
  name: string;
  width: number;
  height: number;
  scale: number;
  primary: boolean;
  current: boolean;
}

/** Mirrors `guard::ExportSource` (serde: tag `type`, snake_case fields). */
export type ExportSource =
  | { type: 'bible'; version: string; canon_ids: number[] }
  | { type: 'work'; work_id: number; blocks: [number, [number, number] | null][] };

/** Mirrors `guard::FrameCitation`: the source line of one granted chapter or section. */
export type FrameCitation =
  | { type: 'work'; workId: number; sectionId: number; blockIds: number[]; citation: string };

/** Mirrors `guard::ExportGrant`. */
export interface ExportGrant {
  sources: ExportSource[];
  truncated: boolean;
  citationRequired: boolean;
  /** All sources joined with "; ". */
  citation: string | null;
  /** One source line per granted protected frame (to print next to each quote). */
  citations: FrameCitation[];
}

/** Mirrors `commands::slides::SlidesGrant`: the grant of a slide export with the granted quote texts. */
export interface SlidesGrant extends ExportGrant {
  /** Per requested work block (one per quote slide, in order): the text the export may carry. */
  quotes: ({ text: string; truncated: boolean } | null)[];
}
