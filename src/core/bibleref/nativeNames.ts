/**
 * Book names of the installed editions and imported modules in their own languages ("Księga
 * Rodzaju", "Évangile selon Jean", MyBible short names such as "Hbr"), so that the one box reads
 * a reference typed the way a reader's own Bible writes it. Filled by the app at run time
 * (`src/ipc/lookup.ts`); empty in tests unless a test fills it. Keys are folded with `foldKey`
 * (case, diacritics, dots), with and without spaces ("1 Kor" = "1Kor").
 */

export interface NativeBookName {
  book: number;
  name: string;
  abbr?: string | null;
}

let byKey = new Map<string, number[]>();

/** Longest name or short form taken from a module (longer ones are junk, not book names). */
export const MAX_NATIVE_NAME = 80;

/** Folded lookup key: lowercase, no diacritics, no dots, single spaces. */
export function foldKey(s: string): string {
  return s
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/ł/gi, 'l')
    .toLowerCase()
    .replace(/[.]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function add(map: Map<string, number[]>, key: string, book: number): void {
  if (!key) return;
  const list = map.get(key);
  if (!list) map.set(key, [book]);
  else if (!list.includes(book)) list.push(book);
}

/** Replaces the table (book 1-66 only: the parser's canon). */
export function setNativeBookNames(rows: readonly NativeBookName[]): void {
  const next = new Map<string, number[]>();
  for (const r of rows) {
    if (r.book < 1 || r.book > 66) continue;
    for (const n of [r.name, r.abbr ?? '']) {
      if (n.length > MAX_NATIVE_NAME) continue;
      const key = foldKey(n);
      // A one-letter or numeric "name" would swallow ordinary words and numbers.
      if (key.replace(/[\s\d]/g, '').length < 2 && !/^[1-5] ?\p{L}$/u.test(key)) continue;
      add(next, key, r.book);
      add(next, key.replace(/ /g, ''), r.book);
    }
  }
  byKey = next;
}

/** Books whose native name or short name is `phrase` (folded); empty if none. */
export function nativeBooks(phrase: string): number[] {
  const key = foldKey(phrase);
  return [...(byKey.get(key) ?? byKey.get(key.replace(/ /g, '')) ?? [])];
}
