/**
 * Verses of a selection as text and as a passage reference (model: `quote.ts` and
 * `reader/selection/passageText.ts` of the Socinus Bible): several verses carry superscript verse
 * numbers, gaps in the selection "…", references "Johannes 3,16–18" / "John 3:16, 18–20".
 */

export type RefLang = 'de' | 'en' | 'pl';

export interface PassageVerse {
  book: number;
  chapter: number;
  /** 0 = heading (psalm title). */
  verse: number;
  text: string;
}

export interface BookNames {
  nameDe: string;
  nameEn: string;
  abbrDe: string;
  abbrEn: string;
  /** Name in the language of the edition (Biblia Gdańska), otherwise null. */
  nameLocal: string | null;
}

export type RefStyle = 'long' | 'short';

const SUPERSCRIPT_DIGITS = ['⁰', '¹', '²', '³', '⁴', '⁵', '⁶', '⁷', '⁸', '⁹'];

/** Verse number in superscript digits. */
export function superscriptNumber(value: number): string {
  return String(value)
    .split('')
    .map((digit) => SUPERSCRIPT_DIGITS[Number(digit)] ?? digit)
    .join('');
}

/** Language of the reference for an edition language: German and Polish, otherwise English. */
export function refLangOf(lang: string): RefLang {
  return lang === 'de' || lang === 'pl' ? lang : 'en';
}

/** An empty verse (omitted verses of the BSB, placeholders) is dropped. */
export function isEmptyVerse(text: string): boolean {
  return text.replace(/[\s ]+/g, '') === '' || /^[\s ]*[–—-]+[\s ]*$/.test(text);
}

export interface VerseRun {
  first: PassageVerse;
  last: PassageVerse;
  verses: PassageVerse[];
}

function compareVerses(a: PassageVerse, b: PassageVerse): number {
  return a.book - b.book || a.chapter - b.chapter || a.verse - b.verse;
}

/**
 * Ranges of consecutive verses. A verse joins on if it follows the previous one in the same chapter
 * or (with `chapterEnds`) is the first of the next chapter after its last.
 */
export function verseRuns(verses: readonly PassageVerse[], chapterEnds: ReadonlyMap<number, number> = new Map()): VerseRun[] {
  const sorted = [...verses].sort(compareVerses);
  const runs: VerseRun[] = [];
  for (const verse of sorted) {
    const run = runs.at(-1);
    const previous = run?.last;
    const follows =
      previous !== undefined &&
      previous.book === verse.book &&
      ((previous.chapter === verse.chapter && verse.verse === previous.verse + 1) ||
        (verse.chapter === previous.chapter + 1 && verse.verse <= 1 && chapterEnds.get(previous.chapter) === previous.verse));
    if (run !== undefined && follows) {
      run.verses.push(verse);
      run.last = verse;
    } else {
      runs.push({ first: verse, last: verse, verses: [verse] });
    }
  }
  return runs;
}

/** Only verses with text. */
export function nonEmpty(verses: readonly PassageVerse[]): PassageVerse[] {
  return verses.filter((v) => !isEmptyVerse(v.text));
}

/**
 * Verses as one text: a single verse without number, several with a superscript number before each
 * verse (psalm title without), ranges joined with spaces, gaps with "…".
 */
export function versesText(verses: readonly PassageVerse[], chapterEnds?: ReadonlyMap<number, number>, numbers = true): string {
  const filled = nonEmpty(verses);
  const numbered = numbers && filled.length > 1;
  return verseRuns(filled, chapterEnds)
    .map((run) =>
      run.verses.map((v) => (numbered && v.verse > 0 ? `${superscriptNumber(v.verse)}${v.text.trim()}` : v.text.trim())).join(' '),
    )
    .filter((part) => part !== '')
    .join(' … ');
}

/** Like `versesText`, but with ordinary digits ("16 Text") for text to copy. */
export function versesPlainNumbered(verses: readonly PassageVerse[], chapterEnds?: ReadonlyMap<number, number>): string {
  const filled = nonEmpty(verses);
  const numbered = filled.length > 1;
  return verseRuns(filled, chapterEnds)
    .map((run) => run.verses.map((v) => (numbered && v.verse > 0 ? `${v.verse} ${v.text.trim()}` : v.text.trim())).join(' '))
    .filter((part) => part !== '')
    .join(' … ');
}

/** One verse of a verse image. */
export interface VerseSegment {
  /** Verse number; null for a psalm title. */
  verse: number | null;
  text: string;
  /** A gap in the selection lies before this verse. */
  gap: boolean;
}

/** Verses as image segments: empty verses dropped, a gap flagged before each run after the first. */
export function verseSegments(verses: readonly PassageVerse[], chapterEnds?: ReadonlyMap<number, number>): VerseSegment[] {
  const segments: VerseSegment[] = [];
  for (const run of verseRuns(nonEmpty(verses), chapterEnds)) {
    run.verses.forEach((v, i) => {
      segments.push({ verse: v.verse > 0 ? v.verse : null, text: v.text.trim(), gap: i === 0 && segments.length > 0 });
    });
  }
  return segments;
}

export function bookLabel(names: BookNames, lang: RefLang, style: RefStyle): string {
  if (lang === 'de') return style === 'short' ? names.abbrDe : names.nameDe;
  if (lang === 'pl') return names.nameLocal ?? (style === 'short' ? names.abbrEn : names.nameEn);
  return style === 'short' ? names.abbrEn : names.nameEn;
}

const REF_WORDS: Record<RefLang, { title: string; chapterSep: string; verseSep: string; sameChapterSep: string }> = {
  // Chapter and verse separated by a comma, verses of one chapter by a period ("15,22.24"), other chapters by "; ".
  de: { title: 'Überschrift', chapterSep: ',', verseSep: '.', sameChapterSep: '; ' },
  pl: { title: 'tytuł', chapterSep: ',', verseSep: '.', sameChapterSep: '; ' },
  en: { title: 'title', chapterSep: ':', verseSep: ', ', sameChapterSep: '; ' },
};

/**
 * Passage reference of the selection: "Johannes 3,16–18", "Johannes 3,16.18", "Johannes 3,36–4,2",
 * "John 3:16, 18–20". A psalm title is "Psalm 3, Überschrift".
 */
export function passageReference(
  names: BookNames,
  verses: readonly PassageVerse[],
  lang: RefLang,
  style: RefStyle = 'long',
  chapterEnds?: ReadonlyMap<number, number>,
): string {
  const runs = verseRuns(nonEmpty(verses), chapterEnds);
  const firstRun = runs[0];
  if (firstRun === undefined) return '';
  const w = REF_WORDS[lang];
  const book = bookLabel(names, lang, style);
  const cv = (v: PassageVerse) => (v.verse === 0 ? `${v.chapter}, ${w.title}` : `${v.chapter}${w.chapterSep}${v.verse}`);
  if (runs.length === 1 && firstRun.first === firstRun.last) {
    return `${book} ${cv(firstRun.first)}`;
  }
  let text = '';
  let chapter: number | null = null;
  for (const run of runs) {
    const same = chapter === run.first.chapter;
    if (text !== '') text += same ? w.verseSep : w.sameChapterSep;
    text += same ? String(run.first.verse) : cv(run.first);
    if (run.first !== run.last) {
      const end = run.last.chapter === run.first.chapter ? String(run.last.verse) : cv(run.last);
      text += `–${end}`;
    }
    chapter = run.last.verse === 0 ? null : run.last.chapter;
  }
  return `${book} ${text}`;
}
