/**
 * Personal books (src-tauri/src/commands/personal.rs, FEATURES F13): the "My books" shelf —
 * compile a document into a book with bibliographic data, edit it, update it from its changed
 * source file, delete it. Each change is one undo entry. Reading uses `modulesApi` (TOC, section,
 * search).
 */
import { invoke } from './invoke';
import type { ModuleInfo } from './modules';

/** Book types of the bibliographic form (keys; the UI translates them). */
export const BOOK_TYPES = ['monograph', 'article', 'sermon', 'lecture', 'study', 'notes', 'collection', 'other'] as const;
export type BookType = (typeof BOOK_TYPES)[number];

export interface BookMeta {
  title: string;
  author: string;
  /** Copyright / licence line. */
  license: string;
  lang: string;
  description: string;
  /** One of `BOOK_TYPES` or empty. */
  bookType: BookType | '';
}

/** `current`: unchanged since compiled · `changed`: newer file · `missing`: moved/deleted · `unknown`: no file remembered. */
export type SourceState = 'current' | 'changed' | 'missing' | 'unknown';

export interface PersonalBook extends ModuleInfo {
  bookType: BookType | '';
  sourceFile: string;
  sourceState: SourceState;
}

/** Event after the shelf changed in any window. */
export const BOOKS_CHANGED_EVENT = 'books-changed';

/** The formats as the forms list them (same in every language). */
export const BOOK_FORMATS_LABEL = 'DOCX · ODT · Markdown · TXT · HTML · PDF · EPUB';

/** File types the "new book" dialog offers (the content decides, not the extension). */
export const BOOK_EXTENSIONS = ['docx', 'docm', 'dotx', 'dotm', 'odt', 'md', 'markdown', 'txt', 'html', 'htm', 'pdf', 'epub'];

export const booksApi = {
  list: () => invoke<PersonalBook[]>('books_list'),
  meta: (id: number) => invoke<BookMeta>('books_meta', { id }),
  create: (path: string, meta: BookMeta) => invoke<ModuleInfo>('books_create', { path, meta }),
  /** Compiles the clipboard (HTML of a copied page, else plain text); `fallbackTitle` names a book without a first line. */
  fromClipboard: (fallbackTitle: string) => invoke<ModuleInfo>('books_from_clipboard', { fallbackTitle }),
  /** Recompiles from the remembered source file, or from `path`. */
  update: (id: number, path?: string | null) => invoke<ModuleInfo>('books_update', { id, path: path ?? null }),
  setMeta: (id: number, meta: BookMeta) => invoke<ModuleInfo>('books_set_meta', { id, meta }),
  /** Resolves to the undo entry id of the delete (null if it could not be recorded). */
  remove: (id: number) => invoke<number | null>('books_delete', { id }),
  /**
   * Native file dialog for one document, shown by Rust: only paths chosen there, dropped onto the
   * window or written by the book builder are accepted by `create` / `update` (ADR 0009). `hint`
   * (a file to choose again) only sets where the dialog opens. Null when cancelled.
   */
  pickFile: (hint?: string | null) => invoke<string | null>('books_pick', { name: 'Documents', hint: hint ?? null }),
  /** The same dialog for several documents, opened in `hint`'s folder; null when cancelled. */
  pickFiles: (hint?: string | null) => invoke<string[] | null>('books_pick_many', { name: 'Documents', hint: hint ?? null }),
  /** Calls `cb` after the shelf changed (here, in another window, or by undo/redo). */
  onChanged: async (cb: () => void): Promise<() => void> => {
    if (typeof window === 'undefined' || !('__TAURI_INTERNALS__' in window)) return () => {};
    const { listen } = await import('@tauri-apps/api/event');
    const a = await listen(BOOKS_CHANGED_EVENT, () => cb());
    const b = await listen('undo-changed', () => cb());
    return () => {
      a();
      b();
    };
  },
};
