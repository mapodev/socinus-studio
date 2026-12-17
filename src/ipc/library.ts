/**
 * Types of the library calls (`commands/library.rs`). Part of the IPC layer; `api.ts` re-exports everything.
 */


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
