/** Passages in library and passage guide: ranges, labels, matching Bible version. */
import { formatReference } from '../../core/bibleref';
import type { Passage } from '../../app/store';
import type { UiLang } from '../../app/i18n';

/** Free Bible version in the language of a work (verse text in the popover). */
export function bibleVersionForLang(lang: string): string {
  if (lang === 'de') return 'LUT1912';
  if (lang === 'pl') return 'PLBG';
  return 'KJV';
}

/** Canon range of a group passage: verse (range) or whole chapter. */
export function passageRange(p: Passage, scope: 'verse' | 'chapter'): [number, number] {
  const base = p.book * 1_000_000 + p.chapter * 1000;
  if (scope === 'chapter' || p.verse == null) return [base, base + 999];
  return [base + p.verse, base + (p.verseTo ?? p.verse)];
}

/** Group passage for a canon range (verse or verse range within the first chapter). */
export function passageOf(canonFrom: number, canonTo: number): Passage {
  const book = Math.floor(canonFrom / 1_000_000);
  const chapter = Math.floor(canonFrom / 1000) % 1000;
  const verse = canonFrom % 1000;
  const sameChapter = Math.floor(canonTo / 1000) === Math.floor(canonFrom / 1000);
  const verseTo = sameChapter && canonTo % 1000 !== verse && canonTo % 1000 < 999 ? canonTo % 1000 : undefined;
  return verse === 0 ? { book, chapter: Math.max(1, chapter) } : { book, chapter, verse, ...(verseTo ? { verseTo } : {}) };
}

/** Reference label 'Joh 1,1' or 'John 1:1' (Polish uses English abbreviations and a colon). */
export function refLabel(canonFrom: number, canonTo: number, lang: UiLang | string): string {
  try {
    return formatReference(canonFrom, canonTo, lang === 'de' ? 'de' : 'en', 'short');
  } catch {
    return String(canonFrom);
  }
}
