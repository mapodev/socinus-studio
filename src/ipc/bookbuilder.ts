/**
 * Typed calls of the book builder commands (src-tauri/src/commands/bookbuilder.rs, V030 F17).
 * Blocks hold references only (canon ID ranges, edition codes, work anchors); Rust fetches the
 * texts and applies the export guard while typesetting. Every mutation is one undoable action
 * (area `books`).
 */
import { invoke } from './invoke';
import { booksApi } from './books';
import type { Anchor, PdfPreview, PdfSaved } from './api';

export type BookPageSize = 'a4' | 'a5' | '6x9' | '5x8';
export type BookFont = 'sans' | 'atkinson' | 'serif';
export type BookLang = 'de' | 'en' | 'pl';

export const PAGE_SIZES: readonly BookPageSize[] = ['a5', '6x9', '5x8', 'a4'];
export const BOOK_FONTS: readonly BookFont[] = ['atkinson', 'sans', 'serif'];

export interface BookSettings {
  title: string;
  subtitle: string;
  author: string;
  lang: BookLang;
  pageSize: BookPageSize;
  font: BookFont;
  toc: boolean;
  cover: boolean;
}

export interface BookProject extends BookSettings {
  id: number;
  blockCount: number;
  createdAt: number;
  updatedAt: number;
}

/** A passage as canon ID range (`BBCCCVVV`, inclusive; whole chapter ends in `999`). */
export interface BookPassage {
  from: number;
  to: number;
}

export type WorkAnchor = Extract<Anchor, { type: 'work' }>;

export type BlockData =
  | { kind: 'heading'; text: string; level: 1 | 2 }
  | { kind: 'text'; text: string }
  | { kind: 'bible'; passages: BookPassage[]; versions: string[]; layout: 'sequential' | 'parallel'; verseNumbers: boolean }
  | { kind: 'quote'; anchor: WorkAnchor; note: string }
  | { kind: 'pageBreak' };

export type BlockKind = BlockData['kind'];

export interface BookBlock {
  id: number;
  projectId: number;
  position: number;
  data: BlockData;
  createdAt: number;
  updatedAt: number;
}

export interface BookAdded {
  project: BookProject;
  blocks: BookBlock[];
}

/** Limits of `user::bookbuilder` (validated again in Rust). */
export const MAX_PASSAGES = 20;
export const MAX_VERSIONS = 6;
export const MAX_PARALLEL = 4;

/** Imports the Markdown copy of a book (`bookApi.libraryFile`) into the personal-books shelf (F13 "My books"). */
export const addPersonalBook = (path: string, meta: { title: string; author: string; lang: string }) =>
  booksApi.create(path, { ...meta, license: '', description: '', bookType: 'collection' });

export const bookApi = {
  projects: () => invoke<BookProject[]>('book_projects'),
  create: (input: Partial<BookSettings> & { title: string }) => invoke<BookProject>('book_project_create', { input }),
  update: (id: number, input: BookSettings) => invoke<BookProject>('book_project_update', { id, input }),
  remove: (id: number) => invoke<void>('book_project_delete', { id }),
  blocks: (projectId: number) => invoke<BookBlock[]>('book_blocks', { projectId }),
  /** Adds blocks to a book, or to a new book titled `newTitle` (one undo entry). */
  addBlocks: (target: { projectId: number } | { newTitle: string }, blocks: BlockData[], at?: number) =>
    invoke<BookAdded>('book_blocks_add', {
      projectId: 'projectId' in target ? target.projectId : null,
      newTitle: 'newTitle' in target ? target.newTitle : null,
      at: at ?? null,
      blocks,
    }),
  /** `base`: the data the edit started from; refused ("changed elsewhere") if the block holds other data by now. */
  updateBlock: (id: number, data: BlockData, base: BlockData | null = null) => invoke<BookBlock>('book_block_update', { id, data, base }),
  removeBlock: (id: number) => invoke<void>('book_block_delete', { id }),
  reorder: (projectId: number, ids: number[]) => invoke<void>('book_blocks_reorder', { projectId, ids }),
  /** Preview pages; `null` when a newer request overtook this one. */
  /** Preview pages; `slot` names the asking panel, `null` when a newer request of it overtook this one. */
  render: (projectId: number, slot: string, maxPages?: number) => invoke<PdfPreview | null>('book_render', { projectId, slot, maxPages: maxPages ?? null }),
  /** Writes the PDF to the file of a save ticket (`api.pickSaveTarget('pdf', …)`). */
  savePdf: (projectId: number, ticket: string) => invoke<PdfSaved>('book_save_pdf', { projectId, ticket }),
  openPdf: (projectId: number) => invoke<PdfSaved>('book_open_pdf', { projectId }),
  /** Writes the Markdown file to the file of a save ticket (`api.pickSaveTarget('md', …)`). */
  saveMarkdown: (projectId: number, ticket: string) => invoke<string>('book_save_markdown', { projectId, ticket }),
  /** Markdown copy for the personal library (protected texts as references only). */
  libraryFile: (projectId: number) => invoke<string>('book_library_file', { projectId }),
};
