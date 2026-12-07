/**
 * Kanon-IDs nach Plan §3.2: `buch*1_000_000 + kapitel*1_000 + vers`.
 * Bücher 1-66 in protestantischer Reihenfolge, Zählung nach KJV-Tradition.
 */
import type { VerseRef } from './types';

/** Faktor für die Buchnummer in der Kanon-ID. */
export const BOOK_FACTOR = 1_000_000;
/** Faktor für die Kapitelnummer in der Kanon-ID. */
export const CHAPTER_FACTOR = 1_000;
/** Höchster Vers, der in eine Kanon-ID passt (Platzhalter für „ganzes Kapitel"). */
export const MAX_VERSE_SLOT = 999;
/** Erste gültige Buchnummer. */
export const FIRST_BOOK = 1;
/** Letzte gültige Buchnummer. */
export const LAST_BOOK = 66;

function assertInteger(name: string, value: number): void {
  if (!Number.isInteger(value)) {
    throw new RangeError(`${name} muss eine ganze Zahl sein, war: ${String(value)}`);
  }
}

/**
 * Berechnet die Kanon-ID einer Referenz.
 * Vers 0 ist erlaubt und steht für Überschriften ohne KJV-Entsprechung.
 */
export function canonId(ref: VerseRef): number {
  assertInteger('book', ref.book);
  assertInteger('chapter', ref.chapter);
  assertInteger('verse', ref.verse);
  if (ref.book < FIRST_BOOK || ref.book > LAST_BOOK) {
    throw new RangeError(`book muss zwischen 1 und 66 liegen, war: ${ref.book}`);
  }
  if (ref.chapter < 0 || ref.chapter > MAX_VERSE_SLOT) {
    throw new RangeError(`chapter muss zwischen 0 und 999 liegen, war: ${ref.chapter}`);
  }
  if (ref.verse < 0 || ref.verse > MAX_VERSE_SLOT) {
    throw new RangeError(`verse muss zwischen 0 und 999 liegen, war: ${ref.verse}`);
  }
  return ref.book * BOOK_FACTOR + ref.chapter * CHAPTER_FACTOR + ref.verse;
}

/** Zerlegt eine Kanon-ID wieder in Buch, Kapitel und Vers. */
export function fromCanonId(id: number): VerseRef {
  assertInteger('canonId', id);
  const book = Math.floor(id / BOOK_FACTOR);
  if (book < FIRST_BOOK || book > LAST_BOOK) {
    throw new RangeError(`Kanon-ID gehört zu keinem Buch 1-66: ${id}`);
  }
  const rest = id - book * BOOK_FACTOR;
  const chapter = Math.floor(rest / CHAPTER_FACTOR);
  const verse = rest - chapter * CHAPTER_FACTOR;
  return { book, chapter, verse };
}

/** Prüft, ob eine Zahl eine wohlgeformte Kanon-ID ist. */
export function isCanonId(id: number): boolean {
  if (!Number.isInteger(id)) {
    return false;
  }
  const book = Math.floor(id / BOOK_FACTOR);
  return book >= FIRST_BOOK && book <= LAST_BOOK && id >= 0;
}
