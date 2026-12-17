/**
 * Typed calls of the RNT 1630 reading edition (src-tauri/src/commands/rntedition.rs): the book list
 * for the dialog, the export to a save ticket (PDF or EPUB 3) with progress events, and cancelling.
 * Only book numbers and layout options travel to Rust; the text is read and granted there. Part of
 * the IPC layer; `api.ts` re-exports it.
 */
import { invoke } from './invoke';

/** Verses per export at most (Rust `rntedition::MAX_VERSES`): the whole NT of the edition fits (owner decision 2026-12-17). */
export const RNT_EDITION_MAX_VERSES = 8000;
/** Progress event of a running export. */
export const RNT_EDITION_PROGRESS = 'rnt-edition-progress';

export type RntEditionFormat = 'pdf' | 'epub';
export type RntVerseNumbers = 'inline' | 'superscript' | 'none';
export type RntNotePlacement = 'footnotes' | 'endnotes' | 'none';

export interface RntEditionLayout {
  fontSize: number;
  /** PDF only. */
  columns: 1 | 2;
  paper: 'a4' | 'a5' | 'letter';
  verseNumbers: RntVerseNumbers;
  paragraphs: boolean;
  notes: RntNotePlacement;
  headings: boolean;
  /** The edition's front matter (preface, title page of 1630, address to the reader …) before the books. */
  preface: boolean;
}

export interface RntEditionRequest {
  books: number[];
  format: RntEditionFormat;
  lang: 'de' | 'en' | 'pl';
  layout: RntEditionLayout;
}

export interface RntEditionBook {
  id: number;
  name: string;
  verses: number;
  notes: number;
}

export interface RntEditionInfo {
  meta: { title: string; textLang: string; license: string; attribution: string };
  books: RntEditionBook[];
  maxVerses: number;
  hasNotes: boolean;
  hasHeadings: boolean;
  hasParagraphs: boolean;
  /** Book introductions (the data has none). */
  hasIntros: boolean;
  /** The edition's own front matter exists (exported before the books). */
  hasPreface: boolean;
  /** All books together fit one export. */
  wholeNt: boolean;
}

export interface RntEditionSaved {
  path: string;
  format: RntEditionFormat;
  pages: number | null;
  books: number;
  verses: number;
  bytes: number;
}

export interface RntEditionProgress {
  phase: 'load' | 'typeset' | 'pack' | 'write';
  done: number;
  total: number;
}

export const rntEditionApi = {
  info: (lang: 'de' | 'en' | 'pl') => invoke<RntEditionInfo>('rnt_edition_info', { lang }),
  /** Exports to the file of a save ticket of the same kind (`pickSaveTarget(format, …)`). */
  exportEdition: (request: RntEditionRequest, ticket: string) => invoke<RntEditionSaved>('rnt_edition_export', { request, ticket }),
  cancel: () => invoke<void>('rnt_edition_cancel'),
  /** Subscribes to progress events; resolves to the unsubscribe function. */
  onProgress: async (cb: (p: RntEditionProgress) => void): Promise<() => void> => {
    const { listen } = await import('@tauri-apps/api/event');
    return listen<RntEditionProgress>(RNT_EDITION_PROGRESS, (e) => cb(e.payload));
  },
};
