/**
 * Types of the PDF calls (`src-tauri/src/pdf`). Part of the IPC layer; `api.ts` re-exports everything.
 */
import type { Testament } from './bible';
import type { Anchor } from './user';

/** PDF templates (src-tauri/src/pdf/templates). */
export type PdfTemplate = 'studyFolder' | 'comparison' | 'interlinear' | 'wordStudy' | 'handout' | 'sermon' | 'readerEdition';
/** All templates incl. `document` (note documents, used by the export, not offered in the PDF panel). */
export type PdfAnyTemplate = PdfTemplate | 'document';

/** A question of a Bible study for the handout template (work passages by anchor only). */
export interface PdfStudyQuestion {
  text: string;
  answer: string;
  anchor?: Anchor | null;
  label: string;
}

/** Bible study block of the handout template: leader version or participant version. */
export interface PdfStudy {
  leader: boolean;
  intro: string;
  sections: { title: string; questions: PdfStudyQuestion[] }[];
  quotes: { anchor: Anchor; label: string; note: string }[];
}

/** A block of a note document (template `document`). */
export interface PdfDocBlock {
  kind: 'heading' | 'paragraph' | 'bullet' | 'ordered' | 'quote' | 'embed';
  level: number;
  text: string;
  anchor?: Anchor | null;
}

/** Bible passage as canon ID range (`BBCCCVVV`, inclusive; whole chapter ends in 999). */
export interface PdfPassage {
  from: number;
  to: number;
}

/**
 * What a PDF contains — references only. Rust fetches the texts itself and passes them through
 * the export guard; protected text never travels from the UI to Rust.
 */
export interface PdfData {
  title?: string;
  subtitle?: string;
  passages: PdfPassage[];
  versions: string[];
  notes?: { passage: number; text: string }[];
  crossRefs?: boolean;
  workQuotes?: boolean;
  quotes?: { workId: number; blockId: number; start?: number; end?: number }[];
  strong?: { testament: Testament; number: number };
  outline?: { text: string; level: number; refs: PdfPassage[]; kind?: 'point' | 'passage' | 'illustration' | 'note'; number?: string }[];
  questions?: string[];
  noteLines?: number;
  study?: PdfStudy;
  blocks?: PdfDocBlock[];
  /** Reader's edition (N12): gloss lexemes rarer than `threshold` in their testament. */
  reader?: PdfReaderOptions;
}

export interface PdfReaderOptions {
  threshold: number;
  placement: 'footnote' | 'margin';
  names?: boolean;
  repeat?: boolean;
}

export interface PdfOptions {
  paper: 'a4' | 'a5' | 'letter';
  marginMm: number;
  fontSize: number;
  columns: 1 | 2;
  toc: boolean;
  lang: 'de' | 'en' | 'pl';
}

export interface PdfPreview {
  svgPages: string[];
  pageCount: number;
}

export interface PdfSaved {
  path: string;
  pageCount: number;
}
