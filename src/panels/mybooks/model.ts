/** Pure helpers of the personal books shelf (tested without the app). */
import { BOOK_EXTENSIONS, type BookMeta, type PersonalBook } from '../../ipc/books';
import { moduleErrorCode } from '../../ipc/modules';

/** Languages the form offers first (the reference detection knows their book names). */
export const BOOK_LANGS = ['de', 'en', 'pl', 'la'] as const;

/** Case- and accent-insensitive form for the shelf filter. */
export function folded(s: string): string {
  return s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/ł/g, 'l');
}

/** Books whose title, author, type or file name contain every word of `query`. */
export function filterShelf<T extends Pick<PersonalBook, 'title' | 'author' | 'bookType' | 'sourceFile'>>(books: T[], query: string, typeLabel: (t: string) => string = (t) => t): T[] {
  const words = folded(query).split(/\s+/).filter(Boolean);
  if (words.length === 0) return books;
  return books.filter((b) => {
    const hay = folded(`${b.title} ${b.author} ${b.bookType ? typeLabel(b.bookType) : ''} ${b.sourceFile}`);
    return words.every((w) => hay.includes(w));
  });
}

/** Orders of the shelf. */
export const SHELF_SORTS = ['new', 'title', 'author', 'type'] as const;
export type ShelfSort = (typeof SHELF_SORTS)[number];

/**
 * The shelf in the chosen order (title, author and type alphabetically by the folded form, empty
 * values last, ties by title; "new" = date added, newest first), optionally only one book type.
 */
export function sortShelf<T extends Pick<PersonalBook, 'title' | 'author' | 'bookType' | 'importedAt'>>(books: T[], sort: ShelfSort, type = '', typeLabel: (t: string) => string = (t) => t): T[] {
  const list = type ? books.filter((b) => b.bookType === type) : [...books];
  const key = (b: T): string => folded(sort === 'author' ? b.author : sort === 'type' ? (b.bookType ? typeLabel(b.bookType) : '') : b.title);
  const byTitle = (a: T, b: T) => folded(a.title).localeCompare(folded(b.title));
  if (sort === 'new') return list.sort((a, b) => b.importedAt - a.importedAt || byTitle(a, b));
  return list.sort((a, b) => {
    const ka = key(a);
    const kb = key(b);
    if (!ka !== !kb) return ka ? -1 : 1;
    return ka.localeCompare(kb) || byTitle(a, b);
  });
}

/** Files a drop or a picker hands to the shelf (the rest goes to the module manager). */
export function isBookFile(path: string): boolean {
  const ext = /\.([a-z0-9]+)$/i.exec(path)?.[1]?.toLowerCase() ?? '';
  return (BOOK_EXTENSIONS as readonly string[]).includes(ext);
}

export function emptyMeta(): BookMeta {
  return { title: '', author: '', license: '', lang: '', description: '', bookType: '' };
}

/** The editable data of a book as the form shows it. */
export function metaOf(b: Pick<PersonalBook, 'title' | 'author' | 'license' | 'lang' | 'description' | 'bookType'>): BookMeta {
  return { title: b.title, author: b.author, license: b.license, lang: b.lang, description: b.description, bookType: b.bookType };
}

/** Did the user change anything (whitespace at the ends does not count)? */
export function metaChanged(a: BookMeta, b: BookMeta): boolean {
  const keys: (keyof BookMeta)[] = ['title', 'author', 'license', 'lang', 'description', 'bookType'];
  return keys.some((k) => a[k].trim() !== b[k].trim());
}

/** Language options: the known ones plus the book's own if it is another. */
export function langOptions(current: string): string[] {
  const base: string[] = [...BOOK_LANGS];
  return current && !base.includes(current) ? [...base, current] : base;
}

/** File name of a path (both separators). */
export function baseName(path: string): string {
  return path.split(/[\\/]/).filter(Boolean).pop() ?? path;
}

/**
 * Text key of a shelf error that reads differently on the shelf than in the module manager
 * ("this module is already installed" means "this file is already a book" here); null for the rest.
 */
export function shelfErrorKey(e: unknown): string | null {
  return moduleErrorCode(e) === 'duplicate' ? 'books.err.duplicate' : null;
}
