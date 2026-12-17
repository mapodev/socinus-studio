/**
 * Work passages named by Socinus Bible (`commands/locate.rs`) and the Bible study builder
 * (`commands/study.rs`). Part of the IPC layer; `api.ts` re-exports everything.
 */
import { invoke } from './invoke';
import type { Excerpt } from './guide';
import type { Anchor } from './user';

// --- Work passages named by Socinus Bible (commands/locate.rs) ------------------------------

/** A work passage named by section slug and block ordinal (topic paths). */
export interface WorkLocator {
  slug: string;
  lang: string;
  section: string;
  block: number;
}

export interface LocatedWork {
  workId: number;
  sectionId: number;
  blockId: number;
  workTitle: string;
  workAuthor: string | null;
  sectionTitle: string | null;
}

export const locateApi = {
  /** Titles and IDs of work passages (max. 200 per call); `null` where the package lacks one. */
  works: (passages: WorkLocator[]) => invoke<(LocatedWork | null)[]>('locate_works', { passages }),
};

// ---------------------------------------------------------------------------------------------
// Bible study builder (src-tauri/src/commands/study.rs)

export interface StudyCatechism {
  anchor: Anchor;
  workId: number;
  sectionId: number;
  blockId: number;
  citation: string;
  question: Excerpt;
  inFootnote: boolean;
}

export interface StudyQuoteSource {
  anchor: Anchor;
  workId: number;
  sectionId: number;
  blockId: number;
  workTitle: string;
  workAuthor: string | null;
  citation: string;
  excerpt: Excerpt;
}

export interface StudySources {
  lang: string;
  langFallback: boolean;
  catechism: StudyCatechism[];
  catechismTotal: number;
  /** No question cites the passage itself; these cite other verses of its chapter. */
  catechismFromChapter: boolean;
  quotes: StudyQuoteSource[];
  worksTotal: number;
}

export const studyApi = {
  /** Catechism questions and Socinian quotes for a passage (excerpts count against the read throttle). */
  sources: (canonFrom: number, canonTo: number, uiLang: string) => invoke<StudySources>('study_sources', { canonFrom, canonTo, uiLang }),
};
