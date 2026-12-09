/**
 * Typed passages of a custom reading plan ("Röm 1-8; Ps 1-41; Joh"). Own module so the reference
 * parser is only loaded with the plan builder, not with the generator (home card, tray).
 */
import { chapterCount, kjvVerseCount } from '../../../core/bibleref';
import { parseReferenceHits, type QueryLang } from '../../../core/bibleref/query';
import { rangeUnits } from './generate';

/**
 * Typed ranges, separated by `;` or new lines. A bare book name means the whole book. Returns the
 * ranges (real verses) and the parts that were not understood.
 */
export function parseRanges(text: string, lang: QueryLang): { ranges: [number, number][]; bad: string[] } {
  const ranges: [number, number][] = [];
  const bad: string[] = [];
  for (const raw of text.split(/[;\n]/)) {
    const part = raw.trim();
    if (!part) continue;
    if (/^([1-5]\.?\s*)?[^\d]+$/.test(part)) {
      const book = parseReferenceHits(`${part} 1`, lang)[0]?.ref.book;
      if (book && book <= 66) {
        const n = chapterCount(book);
        ranges.push([book * 1_000_000 + 1001, book * 1_000_000 + n * 1000 + (kjvVerseCount(book, n) ?? 0)]);
      } else bad.push(part);
      continue;
    }
    const hit = parseReferenceHits(part, lang)[0];
    const found: [number, number][] = [];
    // Several spans (verse lists) stay separate ranges.
    for (const sp of hit && hit.ref.book <= 66 ? hit.spans : []) {
      const us = rangeUnits(sp.from, sp.to);
      const a = us[0];
      const z = us[us.length - 1];
      if (a && z) found.push([a.book * 1_000_000 + a.chapter * 1000 + a.from, z.book * 1_000_000 + z.chapter * 1000 + z.to]);
    }
    if (found.length === 0) bad.push(part);
    ranges.push(...found);
  }
  return { ranges, bad };
}
