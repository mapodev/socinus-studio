/**
 * Display and comparison helpers for the original-language editions (Greek NT editions, Hebrew
 * Westminster Leningrad Codex) of `bibles.szdb`.
 *
 * - Hebrew: cantillation marks (te'amim, U+0591–U+05AF) and vowel points (niqqud) can be hidden.
 *   Maqqef, paseq and sof pasuq are punctuation and stay.
 * - Greek: a word-level comparison of editions (TR ↔ Byzantine ↔ critical texts). Words are compared
 *   without accents, breathings, case and punctuation; movable nu and the οὕτω/οὕτως pair count as
 *   the same word, so only real textual differences are marked.
 */

/** Cantillation marks (accents) of the Hebrew block, plus the meteg. */
const HEB_ACCENT = /[֑-ֽ֯]/g;
/** Vowel points, dagesh, shin/sin dots, rafe, qamats qatan, holam haser, upper/lower dots. */
const HEB_POINT = /[ְ-ׇּֿׁׂׅׄ]/g;

export interface HebrewDisplay {
  /** Show the cantillation marks. */
  accents: boolean;
  /** Show the vowel points. */
  vowels: boolean;
}

/** Hebrew text with the marks hidden that `opts` turns off (hiding vowels also hides accents). */
export function hebrewDisplay(text: string, opts: HebrewDisplay): string {
  if (opts.accents && opts.vowels) return text;
  let out = text.replace(HEB_ACCENT, '');
  if (!opts.vowels) out = out.replace(HEB_POINT, '');
  return out;
}

type Lang3 = 'de' | 'en' | 'pl';

/** Names of the original-language editions in the interface languages (the package stores the English one). */
export const ORIGINAL_TITLES: Readonly<Record<string, Readonly<Record<Lang3, string>>>> = Object.freeze({
  TR1550: { de: 'Textus Receptus (Stephanus 1550)', en: 'Textus Receptus (Stephanus 1550)', pl: 'Textus Receptus (Stephanus 1550)' },
  ELZ1624: { de: 'Textus Receptus (Elzevir 1624)', en: 'Textus Receptus (Elzevir 1624)', pl: 'Textus Receptus (Elzevir 1624)' },
  SCR1894: { de: 'Textus Receptus (Scrivener 1894)', en: 'Textus Receptus (Scrivener 1894)', pl: 'Textus Receptus (Scrivener 1894)' },
  RP2018: {
    de: 'Byzantinischer Text (Robinson-Pierpont 2018)',
    en: 'Byzantine Textform (Robinson-Pierpont 2018)',
    pl: 'Tekst bizantyjski (Robinson-Pierpont 2018)',
  },
  TISCH8: {
    de: 'Tischendorf, 8. große kritische Ausgabe (1869–1872)',
    en: 'Tischendorf, 8th major critical edition (1869–1872)',
    pl: 'Tischendorf, 8. wielkie wydanie krytyczne (1869–1872)',
  },
  WH1881: { de: 'Westcott-Hort 1881', en: 'Westcott-Hort 1881', pl: 'Westcott-Hort 1881' },
  NES1904: { de: 'Nestle 1904', en: 'Nestle 1904', pl: 'Nestle 1904' },
  WLC: {
    de: 'Hebräische Bibel (Codex Leningradensis, WLC)',
    en: 'Hebrew Bible (Leningrad Codex, WLC)',
    pl: 'Biblia hebrajska (Kodeks Leningradzki, WLC)',
  },
});

/** Edition title in the interface language (other editions keep their own title). */
export function editionTitle(code: string, title: string, lang: string): string {
  const t = ORIGINAL_TITLES[code];
  return t ? (t[lang as Lang3] ?? t.en) : title;
}

/** Is `lang` an original-language edition language? */
export const isHebrew = (lang: string | undefined) => lang === 'hbo';
export const isGreek = (lang: string | undefined) => lang === 'grc';

// ---------------------------------------------------------------------------------------------
// Greek word comparison

/** Comparison key of a Greek word: no marks, lower case, final sigma folded, letters only. */
export function greekKey(word: string): string {
  return word
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/ς/g, 'σ')
    .replace(/[^\p{L}]/gu, '');
}

/** Movable nu, οὕτω(ς), and the elided forms count as the same word. */
export function sameGreekWord(a: string, b: string): boolean {
  if (a === b) return true;
  const [s, l] = a.length <= b.length ? [a, b] : [b, a];
  if (l.length === s.length + 1 && l.startsWith(s)) {
    const last = l[l.length - 1];
    const before = s[s.length - 1];
    if (last === 'ν' && (before === 'ε' || before === 'ι')) return true;
    if (last === 'σ' && s === 'ουτω') return true;
  }
  return false;
}

export interface GreekWord {
  /** `${verseKey}:${index}` – index of the word inside its verse. */
  id: string;
  key: string;
  start: number;
  end: number;
}

/** Words of a verse with their offsets (letters with their marks; punctuation outside). */
export function greekWords(verseKey: string, text: string): GreekWord[] {
  const out: GreekWord[] = [];
  let i = 0;
  for (const m of text.matchAll(/[\p{L}\p{M}]+(?:[᾽’ʼ'][\p{L}\p{M}]*)?/gu)) {
    const key = greekKey(m[0]);
    if (key === '') continue;
    out.push({ id: `${verseKey}:${i}`, key, start: m.index, end: m.index + m[0].length });
    i += 1;
  }
  return out;
}

/**
 * IDs of the words of `a` and `b` that the longest common subsequence (over the comparison keys)
 * leaves unpaired: additions, omissions, substitutions and transpositions.
 */
export function diffGreek(a: readonly GreekWord[], b: readonly GreekWord[]): { a: Set<string>; b: Set<string> } {
  const n = a.length;
  const m = b.length;
  // Common prefix and suffix first (most verses agree almost entirely).
  let lo = 0;
  while (lo < n && lo < m && sameGreekWord(a[lo]!.key, b[lo]!.key)) lo += 1;
  let hiA = n;
  let hiB = m;
  while (hiA > lo && hiB > lo && sameGreekWord(a[hiA - 1]!.key, b[hiB - 1]!.key)) {
    hiA -= 1;
    hiB -= 1;
  }
  const ra = a.slice(lo, hiA);
  const rb = b.slice(lo, hiB);
  const w = rb.length + 1;
  const dp = new Uint16Array((ra.length + 1) * w);
  for (let i = ra.length - 1; i >= 0; i -= 1) {
    for (let j = rb.length - 1; j >= 0; j -= 1) {
      dp[i * w + j] = sameGreekWord(ra[i]!.key, rb[j]!.key)
        ? dp[(i + 1) * w + j + 1]! + 1
        : Math.max(dp[(i + 1) * w + j]!, dp[i * w + j + 1]!);
    }
  }
  const outA = new Set<string>();
  const outB = new Set<string>();
  let i = 0;
  let j = 0;
  while (i < ra.length && j < rb.length) {
    if (sameGreekWord(ra[i]!.key, rb[j]!.key)) {
      i += 1;
      j += 1;
    } else if (dp[(i + 1) * w + j]! >= dp[i * w + j + 1]!) {
      outA.add(ra[i]!.id);
      i += 1;
    } else {
      outB.add(rb[j]!.id);
      j += 1;
    }
  }
  for (; i < ra.length; i += 1) outA.add(ra[i]!.id);
  for (; j < rb.length; j += 1) outB.add(rb[j]!.id);
  return { a: outA, b: outB };
}

export interface DiffColumn {
  version: string;
  verses: readonly { chapter: number; verse: number; text: string }[];
}

export interface GreekDiff {
  /** Marked word IDs per version (`${version}:${chapter}:${verse}:${index}`). */
  marks: Map<string, Set<string>>;
  /** Number of differing words per version against the base (for the base: words missing elsewhere). */
  counts: Map<string, number>;
}

const verseKeyOf = (version: string, v: { chapter: number; verse: number }) => `${version}:${v.chapter}:${v.verse}`;

/** All words of a column, in reading order. */
export function columnWords(c: DiffColumn): GreekWord[] {
  return c.verses.flatMap((v) => greekWords(verseKeyOf(c.version, v), v.text));
}

/**
 * Every column against `base`: in the other columns the words the base lacks (or has otherwise) are
 * marked; in the base the words at least one other column lacks.
 */
export function diffAgainstBase(columns: readonly DiffColumn[], base: string): GreekDiff {
  const marks = new Map<string, Set<string>>();
  const counts = new Map<string, number>();
  const baseCol = columns.find((c) => c.version === base);
  if (!baseCol) return { marks, counts };
  const baseWords = columnWords(baseCol);
  const baseMarks = new Set<string>();
  for (const c of columns) {
    if (c.version === base) continue;
    const d = diffGreek(baseWords, columnWords(c));
    for (const id of d.a) baseMarks.add(id);
    marks.set(c.version, d.b);
    counts.set(c.version, d.b.size + d.a.size);
  }
  marks.set(base, baseMarks);
  counts.set(base, baseMarks.size);
  return { marks, counts };
}

/** Text of one verse split into plain and marked pieces for rendering. */
export function markedPieces(version: string, v: { chapter: number; verse: number; text: string }, marked: ReadonlySet<string> | undefined): { text: string; mark: boolean }[] {
  if (!marked || marked.size === 0) return [{ text: v.text, mark: false }];
  const out: { text: string; mark: boolean }[] = [];
  let pos = 0;
  for (const w of greekWords(verseKeyOf(version, v), v.text)) {
    if (!marked.has(w.id)) continue;
    if (w.start > pos) out.push({ text: v.text.slice(pos, w.start), mark: false });
    out.push({ text: v.text.slice(w.start, w.end), mark: true });
    pos = w.end;
  }
  if (pos < v.text.length) out.push({ text: v.text.slice(pos), mark: false });
  return out;
}
