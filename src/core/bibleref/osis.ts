/**
 * OSIS-Bereiche („John.3.16-John.3.18"), wie sie in den Goldlisten
 * (`pipeline/gold/refs-gold.<lang>.tsv`, Spalte `erwartet_osis`) stehen.
 *
 * Regeln:
 *   - Einzelvers        -> `Buch.Kapitel.Vers`
 *   - ganzes Kapitel    -> `Buch.Kapitel`      (Vers 0 bis 999)
 *   - Bereich           -> `Anfang-Ende`
 */
import { bookByOsis, getBook } from './books';
import { canonId, fromCanonId } from './canon';

const CHAPTER_END_VERSE = 999;

/** Ein Kanon-Bereich. */
export interface CanonRange {
  canonFrom: number;
  canonTo: number;
}

function formatPoint(canon: number, wholeChapter: boolean): string {
  const ref = fromCanonId(canon);
  const book = getBook(ref.book);
  if (book === undefined) {
    throw new RangeError(`Unbekanntes Buch in Kanon-ID ${canon}`);
  }
  if (wholeChapter) {
    return `${book.osis}.${ref.chapter}`;
  }
  return `${book.osis}.${ref.chapter}.${ref.verse}`;
}

/** Formatiert einen Kanon-Bereich als OSIS-Zeichenkette. */
export function osisRange(canonFrom: number, canonTo?: number): string {
  const to = canonTo ?? canonFrom;
  const from = fromCanonId(canonFrom);
  const end = fromCanonId(to);
  const wholeChapters = from.verse === 0 && end.verse >= CHAPTER_END_VERSE;

  if (canonFrom === to) {
    return formatPoint(canonFrom, false);
  }
  if (wholeChapters && from.book === end.book && from.chapter === end.chapter) {
    return formatPoint(canonFrom, true);
  }
  const left = formatPoint(canonFrom, wholeChapters);
  const right = formatPoint(to, wholeChapters);
  return `${left}-${right}`;
}

function parsePoint(value: string, isEnd: boolean): number | undefined {
  const parts = value.trim().split('.');
  const osis = parts[0];
  const chapterText = parts[1];
  if (osis === undefined || chapterText === undefined || parts.length > 3) {
    return undefined;
  }
  const book = bookByOsis(osis);
  if (book === undefined) {
    return undefined;
  }
  const chapter = Number(chapterText);
  if (!Number.isInteger(chapter) || chapter < 1 || chapter > book.chapterCount) {
    return undefined;
  }
  const verseText = parts[2];
  if (verseText === undefined) {
    return canonId({ book: book.id, chapter, verse: isEnd ? CHAPTER_END_VERSE : 0 });
  }
  const verse = Number(verseText);
  if (!Number.isInteger(verse) || verse < 0 || verse > CHAPTER_END_VERSE) {
    return undefined;
  }
  return canonId({ book: book.id, chapter, verse });
}

/** Liest eine OSIS-Zeichenkette als Kanon-Bereich; `undefined` bei Fehlern. */
export function parseOsisRange(value: string): CanonRange | undefined {
  const trimmed = value.trim();
  if (trimmed === '') {
    return undefined;
  }
  const parts = trimmed.split('-');
  if (parts.length > 2) {
    return undefined;
  }
  const left = parts[0];
  if (left === undefined) {
    return undefined;
  }
  const canonFrom = parsePoint(left, false);
  if (canonFrom === undefined) {
    return undefined;
  }
  const right = parts[1];
  if (right === undefined) {
    const single = parsePoint(left, true);
    if (single === undefined) {
      return undefined;
    }
    return { canonFrom, canonTo: single };
  }
  const canonTo = parsePoint(right, true);
  if (canonTo === undefined || canonTo < canonFrom) {
    return undefined;
  }
  return { canonFrom, canonTo };
}
