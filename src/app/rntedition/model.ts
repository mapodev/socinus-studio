/** Pure helpers of the RNT 1630 reading edition dialog: scope size, request and file name. */
import type { RntEditionBook, RntEditionFormat, RntEditionLayout, RntEditionRequest } from '../../ipc/api';

export const DEFAULT_LAYOUT: RntEditionLayout = {
  fontSize: 10.5,
  columns: 1,
  paper: 'a4',
  verseNumbers: 'superscript',
  paragraphs: true,
  notes: 'footnotes',
  headings: true,
  preface: true,
};

/** Font sizes offered (points). */
export const FONT_SIZES = [9, 10, 10.5, 11, 12, 14] as const;

/** Verses of the chosen books. */
export function scopeVerses(books: readonly RntEditionBook[], chosen: readonly number[]): number {
  const set = new Set(chosen);
  return books.filter((b) => set.has(b.id)).reduce((n, b) => n + b.verses, 0);
}

/** Why the export cannot start, or null: no book, or more verses than one export may hold. */
export function scopeProblem(books: readonly RntEditionBook[], chosen: readonly number[], max: number): 'empty' | 'tooLarge' | null {
  if (chosen.length === 0) return 'empty';
  return scopeVerses(books, chosen) > max ? 'tooLarge' : null;
}

/** Toggles a book; the list stays in canonical order. */
export function toggleBook(chosen: readonly number[], id: number): number[] {
  const set = new Set(chosen);
  if (set.has(id)) set.delete(id);
  else set.add(id);
  return [...set].sort((a, b) => a - b);
}

/** The request for Rust; options the format does not use are reset to their defaults. */
export function buildRequest(books: readonly number[], format: RntEditionFormat, lang: 'de' | 'en' | 'pl', layout: RntEditionLayout): RntEditionRequest {
  const l = { ...layout };
  if (format === 'epub') {
    l.columns = 1;
    l.paper = 'a4';
  }
  return { books: [...books].sort((a, b) => a - b), format, lang, layout: l };
}

/** Default file name without extension: "RNT 1630 – Johannes" or "RNT 1630 – Johannes, Römer". */
export function fileStem(books: readonly RntEditionBook[], chosen: readonly number[]): string {
  const set = new Set(chosen);
  const names = books.filter((b) => set.has(b.id)).map((b) => b.name);
  const scope = names.length <= 3 ? names.join(', ') : `${names[0]} – ${names[names.length - 1]}`;
  return `RNT 1630 – ${scope}`;
}
