/**
 * Passage field of the Copy Bible Verses dialog (F4): several references separated by `;`
 * ("Röm 8,28-30; Joh 3,16", "John 3:16; 4:1", "Rz 8,28-30"), each parsed with the one-box
 * interpreter (`core/bibleref/query`). A segment without a book ("4,1") continues the book of the
 * segment before. Also the size limits of one copy (free editions) and the chapter pieces the
 * loader fetches. Pure functions.
 */
import { canonId, fromCanonId, getBook, kjvVerseCount } from '../../core/bibleref';
import { parseReferenceHits, type QueryLang } from '../../core/bibleref/query';

/** One canonical verse range (both ends inclusive, real verse numbers). */
export interface Range {
  from: number;
  to: number;
}

export interface ParsedPassages {
  ranges: Range[];
  /** Segments that are not a reference (shown in the dialog). */
  invalid: string[];
}

/** At most this many chapters per copy (free editions). */
export const MAX_CHAPTERS = 10;
/** At most this many verses per copy (free editions). */
export const MAX_VERSES = 1000;
/** Verses of a protected edition asked from the guard per copy (one `user_export_quotes` call). */
export const MAX_PROTECTED_VERSES = 50;

/** Parses the passage field; ranges in input order, duplicates kept (the user asked for them). */
export function parsePassages(input: string, lang: QueryLang): ParsedPassages {
  const ranges: Range[] = [];
  const invalid: string[] = [];
  let lastBook: number | null = null;
  for (const raw of input.split(';')) {
    const seg = raw.trim();
    if (!seg) continue;
    let hit = parseReferenceHits(seg, lang)[0];
    if (!hit && lastBook !== null && /^\d/.test(seg)) {
      // "Joh 3,16; 4,1": the book carries over. OSIS ids parse in every language.
      const osis: string | undefined = getBook(lastBook)?.osis;
      if (osis) hit = parseReferenceHits(`${osis} ${seg}`, 'en')[0];
    }
    if (!hit) {
      invalid.push(seg);
      continue;
    }
    for (const s of hit.spans) ranges.push({ from: Math.min(s.from, s.to), to: Math.max(s.from, s.to) });
    lastBook = hit.ref.book;
  }
  return { ranges, invalid };
}

/** The pieces of a range inside one chapter each (the loader asks for one chapter at a time). */
export function chapterPieces(r: Range): Range[] {
  const out: Range[] = [];
  const a = fromCanonId(r.from);
  const b = fromCanonId(r.to);
  if (a.book !== b.book) {
    // Book-crossing ranges are not produced by the parser; keep the first book only.
    return chapterPieces({ from: r.from, to: canonId({ book: a.book, chapter: a.chapter, verse: kjvVerseCount(a.book, a.chapter) ?? 999 }) });
  }
  for (let ch = a.chapter; ch <= b.chapter; ch += 1) {
    const first = ch === a.chapter ? a.verse : 1;
    const last = ch === b.chapter ? b.verse : (kjvVerseCount(a.book, ch) ?? 999);
    out.push({ from: canonId({ book: a.book, chapter: ch, verse: first }), to: canonId({ book: a.book, chapter: ch, verse: last }) });
  }
  return out;
}

/** Verses (KJV counting) and distinct chapters of the ranges. */
export function sizeOf(ranges: readonly Range[]): { verses: number; chapters: number } {
  let verses = 0;
  const chapters = new Set<number>();
  for (const r of ranges) {
    for (const p of chapterPieces(r)) {
      verses += (p.to % 1000) - (p.from % 1000) + 1;
      chapters.add(Math.floor(p.from / 1000));
    }
  }
  return { verses, chapters: chapters.size };
}

/** The ranges exceed the limit of one copy. */
export function overLimit(ranges: readonly Range[]): boolean {
  const s = sizeOf(ranges);
  return s.verses > MAX_VERSES || s.chapters > MAX_CHAPTERS;
}

/** Canon ids of the ranges in order (one per verse, KJV counting), at most `max`. */
export function verseIds(ranges: readonly Range[], max: number): { ids: number[]; cut: boolean } {
  const ids: number[] = [];
  for (const r of ranges) {
    for (const p of chapterPieces(r)) {
      for (let id = p.from; id <= p.to; id += 1) {
        if (ids.length >= max) return { ids, cut: true };
        ids.push(id);
      }
    }
  }
  return { ids, cut: false };
}

/** The range covers whole chapters (formatted as "Joh 3" rather than "Joh 3,1–36"). */
export function wholeChapters(r: Range): boolean {
  const a = fromCanonId(r.from);
  const b = fromCanonId(r.to);
  return a.book === b.book && a.verse === 1 && b.verse === (kjvVerseCount(b.book, b.chapter) ?? -1);
}
