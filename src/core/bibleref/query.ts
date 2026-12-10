/**
 * Reference interpreter for the one box (B01, L31, L49, B23, L20): everything a person types
 * to reach a passage. Built on the bibleref book tables; adds what the strict parser leaves out:
 *
 * - Polish abbreviations and names (`Rz 8,28`, `1 Kor 13`, `J 1,1`, `Rdz 1,1`), also written out
 *   (`Pierwszy list św. Jana 4,8`, `Ewangelia według św. Mateusza 5,3`);
 * - the book names of the installed editions and modules (`nativeNames.ts`);
 * - one-letter and short forms that are ambiguous (`ph 1 1` offers Philippians and Philemon);
 * - verse lists (`Mt 5,3.5.7`, `Mt 5:3,5,7`), `f`/`ff`, chapter-crossing ranges (`Joh 3,16-4,2`);
 * - range words (`Joh 3 bis 5`, `John 3 to 5`, `Rz 8 do 9`);
 * - passages by name from a small bundled table (`Bergpredigt`, `Sermon on the Mount`).
 *
 * Pure functions, no I/O.
 */
import { canonId } from './canon';
import { bookName, chapterCount } from './books';
import { kjvVerseCount } from './kjvVerseCounts';
import { parseQuery } from './parser';
import { PERICOPES } from './pericopes';
import { foldKey, nativeBooks } from './nativeNames';
import type { Ref } from './types';

export type QueryLang = 'de' | 'en' | 'pl';

export interface CanonSpan {
  from: number;
  to: number;
}

export interface QueryHit {
  ref: Ref;
  /** The exact spans: several for lists such as `Mt 5,3.5.7`. `ref` encloses them all. */
  spans: CanonSpan[];
  /** `reference` for typed references, `pericope` for passages found by name. */
  kind: 'reference' | 'pericope';
  /** Index into `PERICOPES` for `pericope` hits. */
  pericope?: number;
}

export { foldKey };

/** Short forms with several possible books (no leading number). */
const AMBIGUOUS: Readonly<Record<string, readonly number[]>> = {
  ph: [50, 57],
  phi: [50, 57],
  jo: [43, 29, 32, 18],
  jud: [65, 7],
  ju: [65, 7],
};

/** Polish names, folded. Unnumbered. */
const PL_BOOKS: Readonly<Record<string, number>> = {
  rdz: 1, rodzaju: 1, wj: 2, wyjscia: 2, kpl: 3, kaplanska: 3, lb: 4, liczb: 4, pwt: 5, powtorzonego: 5,
  joz: 6, jozuego: 6, sdz: 7, sedziow: 7, rt: 8, rut: 8, ezd: 15, ezdrasza: 15, ne: 16, nehemiasza: 16,
  est: 17, estery: 17, hi: 18, hioba: 18, ps: 19, psalm: 19, psalmy: 19, prz: 20, przyslow: 20, przyslowia: 20,
  koh: 21, kohelet: 21, pnp: 22, piesn: 22, iz: 23, izajasza: 23, izajasz: 23, jr: 24, jeremiasza: 24, jeremiasz: 24,
  lm: 25, lamentacje: 25, ez: 26, ezechiela: 26, dn: 27, daniela: 27, daniel: 27, oz: 28, ozeasza: 28,
  jl: 29, joela: 29, am: 30, amosa: 30, ab: 31, abdiasza: 31, jon: 32, jonasza: 32, mi: 33, micheasza: 33,
  na: 34, nahuma: 34, ha: 35, habakuka: 35, so: 36, sofoniasza: 36, ag: 37, aggeusza: 37, za: 38, zachariasza: 38,
  ml: 39, malachiasza: 39, mt: 40, mateusza: 40, mk: 41, marka: 41, lk: 42, lukasza: 42, j: 43, jana: 43,
  dz: 44, dzieje: 44, rz: 45, rzymian: 45, ga: 48, galatow: 48, ef: 49, efezjan: 49, flp: 50, filipian: 50,
  kol: 51, kolosan: 51, tt: 56, tytusa: 56, flm: 57, filemona: 57, hbr: 58, hebrajczykow: 58, jk: 59, jakuba: 59,
  jud: 65, judy: 65, ap: 66, apokalipsa: 66, objawienie: 66,
  galacjan: 48, kolosensow: 51, przypowiesci: 20, kaznodziei: 21, koheleta: 21, treny: 25, psalmow: 19,
};

/** Polish names with a leading number (1 Kor, 2 Tm …): index = number - 1. */
const PL_NUMBERED: Readonly<Record<string, readonly number[]>> = {
  sm: [9, 10], samuela: [9, 10], krl: [11, 12], krolewska: [11, 12], krn: [13, 14], kronik: [13, 14],
  kor: [46, 47], koryntian: [46, 47], tes: [52, 53], tesaloniczan: [52, 53], tm: [54, 55], tymoteusza: [54, 55],
  p: [60, 61], piotra: [60, 61], j: [62, 63, 64], jana: [62, 63, 64],
  mojz: [1, 2, 3, 4, 5], mojzeszowa: [1, 2, 3, 4, 5], krolow: [11, 12],
};

/** Ordinal words of written-out Polish titles ("Pierwszy list", "Druga Księga"). */
const PL_ORDINALS: Readonly<Record<string, number>> = {
  pierwsza: 1, pierwszy: 1, pierwsze: 1, druga: 2, drugi: 2, drugie: 2, trzecia: 3, trzeci: 3, trzecie: 3,
  czwarta: 4, czwarty: 4, piata: 5, piaty: 5,
};

/** Words of written-out Polish titles that do not name the book ("List św. Pawła do …"). */
const PL_FILLERS = new Set([
  'ksiega', 'ksiegi', 'list', 'sw', 'swietego', 'pawla', 'apostola', 'do', 'ewangelia', 'wedlug', 'wg', 'nad',
  'piesniami', 'prawa', 'apostolskie', 'salomona',
]);

/** Fillers that are also ordinary words elsewhere ("what do Mark 3", "list"). */
const PL_WEAK_FILLERS = new Set(['do', 'list']);

const ROMAN: Readonly<Record<string, number>> = { i: 1, ii: 2, iii: 3 };

/**
 * A leading book number as digits: "2" → "2", "II" → "2". A lone lower-case "i" is the Polish
 * "and" in Polish queries ("i Jana 3"), not 1. Undefined: not a number.
 */
function leadNumber(token: string, lang: QueryLang): string | undefined {
  if (/^[1-5]$/.test(token)) return token;
  const roman = ROMAN[token.toLowerCase()];
  if (roman == null || (token === 'i' && lang === 'pl')) return undefined;
  return String(roman);
}

const BOOK_WORD = /^(?:([1-3]|i{1,3})\s*(?:\.\s*)?)?([\p{L}][\p{L}.]*?)\.?(?:\s+(.*))?$/iu;
const BOOK_GLUED = /^(?:([1-3])\s*)?([\p{L}]{2,}?)\.?(\d.*)$/u;

/** Books the strict parser reads, the query language's table first. */
function probeBooks(num: string | undefined, word: string, first: QueryLang): number[] {
  const out = new Set<number>();
  for (const lang of first === 'en' ? (['en', 'de'] as const) : (['de', 'en'] as const)) {
    const r = parseQuery(`${num ? `${num} ` : ''}${word} 1`, lang, { allowTrailingText: false });
    if (r) out.add(r.book);
  }
  return [...out];
}

/** Books a name token may mean, most plausible group first (empty: not a book). */
export function resolveBooks(num: string | undefined, word: string, lang: QueryLang): number[] {
  const key = foldKey(word);
  const n = num ? ({ i: 1, ii: 2, iii: 3 }[num.toLowerCase()] ?? Number(num)) : 0;
  const pl = n > 0 ? (PL_NUMBERED[key]?.[n - 1] != null ? [PL_NUMBERED[key]![n - 1]!] : []) : PL_BOOKS[key] != null ? [PL_BOOKS[key]!] : [];
  if (lang === 'pl' && pl.length > 0) return pl;
  if (n === 0 && AMBIGUOUS[key]) return [...AMBIGUOUS[key]!];
  const probed = probeBooks(n > 0 ? String(n) : undefined, word, lang);
  if (probed.length > 0) return probed;
  return pl;
}

/**
 * Books a written-out title may mean: the name of an installed edition ("Księga Rodzaju",
 * "Évangile selon Jean") or a Polish title with ordinal and filler words ("Pierwszy list św.
 * Pawła do Koryntian", "Ewangelia według św. Mateusza", "Objawienie św. Jana"). Empty: not a book.
 */
export function resolvePhrase(phrase: string, lang: QueryLang): number[] {
  // A leading Roman numeral is the book number only if a book with that number exists ("II Kor"
  // → "2 Kor", also for the native names); otherwise it stays a word.
  const lead = /^(\S+)\s+(\S.*)$/u.exec(phrase.trim());
  const num = lead && !/^\d$/.test(lead[1]!) ? leadNumber(lead[1]!, lang) : undefined;
  if (lead && num != null) {
    const books = resolveTitle(`${num} ${lead[2]}`, lang);
    if (books.length > 0) return books;
  }
  return resolveTitle(phrase, lang);
}

const isPolishBookKey = (w: string): boolean => PL_BOOKS[w] != null || PL_NUMBERED[w] != null;

function resolveTitle(phrase: string, lang: QueryLang): number[] {
  const native = nativeBooks(phrase);
  if (native.length > 0) return native;
  const words = foldKey(phrase).split(' ').filter(Boolean);
  let num: string | undefined;
  const first = words[0] ?? '';
  const ordinal = PL_ORDINALS[first];
  if (/^[1-5]$/.test(first)) num = words.shift();
  else if (ordinal != null) {
    words.shift();
    num = String(ordinal);
  }
  let rest = words.filter((w) => !PL_FILLERS.has(w));
  // Single words of a longer title ("Objawienie św. Jana") only for Polish titles, so that an
  // English "Wisdom of Solomon" does not become a book by one of its words. "do" and "list" alone
  // make a title Polish only before Polish book names ("List do Rzymian", not "what do Mark").
  const strong = words.some((w) => PL_FILLERS.has(w) && !PL_WEAK_FILLERS.has(w));
  const polish =
    lang === 'pl' || ordinal != null || strong || (rest.length > 0 && rest.length < words.length && rest.every(isPolishBookKey));
  if (!polish) rest = words.filter((w) => !PL_FILLERS.has(w) || PL_WEAK_FILLERS.has(w));
  if (rest.length === 0) return [];
  for (const word of polish ? [rest.join(' '), ...rest] : [rest.join(' ')]) {
    if (word.includes(' ')) {
      const books = nativeBooks(num ? `${num} ${word}` : word);
      if (books.length > 0) return books;
      continue;
    }
    const books = resolveBooks(num, word, lang);
    if (books.length > 0) return books;
  }
  return [];
}

/** "Pierwszy list św. Jana 4,8" → the title and "4,8" (the title ends at the last letter before the numbers). */
const PHRASE = /^(.*?\p{L})\.?\s*(\d.*)$/u;

/** Spoken range words and dashes become "-"; "f"/"ff" are kept for `parseTail`. */
export function normalizeTail(tail: string): string {
  return tail
    .trim()
    .replace(/\s+(?:bis|to|through|thru|do|until|till)\s+/gi, '-')
    .replace(/\s*[–—−-]\s*/g, '-')
    .replace(/\s*(,|:)\s*/g, '$1')
    .replace(/\s+/g, ' ');
}

interface Tail {
  chapter: number;
  chapterTo?: number;
  /** Verse spans within the chapter (and `chapterTo` for a crossing range). */
  verses?: { from: number; to: number; chapterTo?: number }[];
  /** "ff": to the end of the chapter. */
  toEnd?: boolean;
}

const NUM = '(\\d{1,3})';

/** Parses the part after the book name. `singleChapter`: a bare number is a verse. */
export function parseTail(raw: string, singleChapter: boolean): Tail | null {
  let t = normalizeTail(raw);
  let f: '' | 'f' | 'ff' = '';
  const fm = /^(.*\d)\s*(ff|f)\.?$/i.exec(t);
  if (fm) {
    t = fm[1]!;
    f = fm[2]!.toLowerCase() as 'f' | 'ff';
  }
  let m: RegExpExecArray | null;
  if ((m = new RegExp(`^${NUM}$`).exec(t))) {
    const n = Number(m[1]);
    return singleChapter ? { chapter: 1, verses: [withF(n, n, f)] , toEnd: f === 'ff' } : { chapter: n, toEnd: false };
  }
  if ((m = new RegExp(`^${NUM}-${NUM}$`).exec(t))) {
    const a = Number(m[1]);
    const b = Number(m[2]);
    return singleChapter ? { chapter: 1, verses: [{ from: a, to: b }] } : { chapter: a, chapterTo: b };
  }
  m = new RegExp(`^${NUM}([,: ])(.+)$`).exec(t);
  if (!m) return null;
  const chapter = Number(m[1]);
  const sep = m[2]!;
  const rest = m[3]!;
  // Chapter-crossing range: 3,16-4,2 / 3:16-4:2
  const cross = new RegExp(`^${NUM}-${NUM}[,:]${NUM}$`).exec(rest);
  if (cross) return { chapter, verses: [{ from: Number(cross[1]), to: Number(cross[3]), chapterTo: Number(cross[2]) }] };
  const listSep = sep === ',' ? /[.;]/ : /[.,;]/;
  const verses: { from: number; to: number }[] = [];
  const parts = rest.split(listSep);
  for (let i = 0; i < parts.length; i += 1) {
    const item = new RegExp(`^${NUM}(?:-${NUM})?$`).exec(parts[i]!.trim());
    if (!item) return null;
    const from = Number(item[1]);
    verses.push({ from, to: item[2] ? Number(item[2]) : from });
  }
  const last = verses[verses.length - 1]!;
  if (f && parts.length > 0) verses[verses.length - 1] = withF(last.from, last.to, f);
  return { chapter, verses, toEnd: f === 'ff' };
}

function withF(from: number, to: number, f: '' | 'f' | 'ff'): { from: number; to: number } {
  return f === 'f' ? { from, to: to + 1 } : { from, to };
}

function buildHit(book: number, tail: Tail, raw: string): QueryHit | null {
  const chapters = chapterCount(book);
  const lastChapter = tail.chapterTo ?? tail.verses?.[0]?.chapterTo ?? tail.chapter;
  if (tail.chapter < 1 || lastChapter < tail.chapter || lastChapter > chapters) return null;
  const countOf = (ch: number) => kjvVerseCount(book, ch) ?? 999;
  const spans: CanonSpan[] = [];
  let verseFrom: number | undefined;
  let verseTo: number | undefined;
  if (!tail.verses) {
    spans.push({ from: canonId({ book, chapter: tail.chapter, verse: 1 }), to: canonId({ book, chapter: lastChapter, verse: countOf(lastChapter) }) });
  } else {
    for (const v of tail.verses) {
      const ch2 = v.chapterTo ?? tail.chapter;
      if (v.chapterTo != null && (v.chapterTo < tail.chapter || v.chapterTo > chapters)) return null;
      let to = v.to;
      if (tail.toEnd && v === tail.verses[tail.verses.length - 1]) to = countOf(ch2);
      if (v.from < 1 || (v.chapterTo == null && to < v.from) || to < 1 || to > countOf(ch2) || v.from > countOf(tail.chapter)) return null;
      spans.push({ from: canonId({ book, chapter: tail.chapter, verse: v.from }), to: canonId({ book, chapter: ch2, verse: to }) });
    }
    verseFrom = Math.min(...tail.verses.map((v) => v.from));
    verseTo = Math.max(...tail.verses.map((v) => v.to));
    if (tail.toEnd) verseTo = countOf(lastChapter);
    if (verseFrom === verseTo && lastChapter === tail.chapter) verseTo = undefined;
  }
  const canonFrom = Math.min(...spans.map((s) => s.from));
  const canonTo = Math.max(...spans.map((s) => s.to));
  const ref: Ref = {
    raw,
    start: 0,
    end: raw.length,
    book,
    chapter: tail.chapter,
    verseFrom,
    verseTo,
    chapterTo: lastChapter !== tail.chapter ? lastChapter : undefined,
    canonFrom,
    canonTo,
    kind: tail.verses ? (canonFrom === canonTo ? 'verse' : 'range') : lastChapter !== tail.chapter ? 'chapter-range' : 'chapter',
    confidence: 1,
  };
  return { ref, spans, kind: 'reference' };
}

/** Longest input read as one typed reference ("Pierwszy list św. Pawła do Koryntian 13,1-13" is 45). */
export const MAX_REFERENCE_CHARS = 200;

/** Typed references only (no names): one hit per possible book. */
export function parseReferenceHits(input: string, lang: QueryLang): QueryHit[] {
  const text = input.trim();
  // No typed reference is this long; the cap keeps the regexes below linear on pasted junk.
  if (!text || text.length > MAX_REFERENCE_CHARS) return [];
  const glued = BOOK_GLUED.exec(text);
  const m = BOOK_WORD.exec(text);
  const candidates: { num?: string; word: string; tail: string; phrase?: string }[] = [];
  if (m && m[3] != null) {
    const numbered = { num: m[1] ? leadNumber(m[1], lang) : undefined, word: m[2]!, tail: m[3] };
    // "Is 5", "Isa 1:1": the leading letters may belong to the name, not be a Roman numeral.
    // Written without a gap ("Isa", not "I Sa"), the whole word is the likelier reading.
    const whole = m[1] && /^i/i.test(m[1]) ? { word: m[1] + m[2]!, tail: m[3] } : null;
    if (whole && text.startsWith(whole.word)) candidates.push(whole, numbered);
    else candidates.push(numbered, ...(whole ? [whole] : []));
  }
  if (glued) candidates.push({ num: glued[1], word: glued[2]!, tail: glued[3]! });
  const phrase = PHRASE.exec(text);
  if (phrase) candidates.push({ phrase: phrase[1]!, word: '', tail: phrase[2]! });
  const hits: QueryHit[] = [];
  const seen = new Set<number>();
  /** A book and a readable tail were found, only the numbers are out of range: no guessing. */
  let understood = false;
  for (const c of candidates) {
    const books = c.phrase != null ? resolvePhrase(c.phrase, lang) : resolveBooks(c.num, c.word, lang);
    for (const book of books) {
      if (seen.has(book)) continue;
      const tail = parseTail(c.tail, chapterCount(book) === 1);
      if (tail) understood = true;
      const hit = tail ? buildHit(book, tail, text) : null;
      if (hit) {
        seen.add(book);
        hits.push(hit);
      }
    }
    if (hits.length > 0) break;
  }
  if (hits.length === 0 && !understood) {
    // Fall back to the strict parser (long names, "Joh 3,16 Liebe" is not wanted here).
    for (const l of [lang === 'en' ? 'en' : 'de', lang === 'en' ? 'de' : 'en'] as const) {
      const r = parseQuery(text, l, { allowTrailingText: false });
      if (r) return [{ ref: r, spans: [{ from: r.canonFrom, to: r.canonTo }], kind: 'reference' }];
    }
  }
  return hits;
}

/** Name of a book in the UI language for labels of ambiguous hits. */
export function bookLabel(book: number, lang: QueryLang): string {
  return bookName(book, lang) ?? String(book);
}

/** Passages found by name ("Bergpredigt", "Prodigal son"), best matches first. */
export function findPericopes(input: string, max = 5): QueryHit[] {
  const q = foldKey(input);
  if (q.length < 3 || /^[\d\s,.:;-]+$/.test(q)) return [];
  const scored: { index: number; score: number }[] = [];
  PERICOPES.forEach((p, index) => {
    let best = 0;
    for (const name of [...p.names.de, ...p.names.en, ...p.names.pl]) {
      const f = foldKey(name);
      if (f === q) best = Math.max(best, 3);
      else if (f.startsWith(q)) best = Math.max(best, 2);
      else if (q.length >= 4 && f.split(' ').some((w) => w.startsWith(q))) best = Math.max(best, 1);
      else if (q.length >= 5 && f.includes(q)) best = Math.max(best, 1);
    }
    if (best > 0) scored.push({ index, score: best });
  });
  scored.sort((a, b) => b.score - a.score || a.index - b.index);
  const out: QueryHit[] = [];
  for (const s of scored.slice(0, max)) {
    const p = PERICOPES[s.index]!;
    const hit = parseReferenceHits(p.ref, 'en')[0];
    if (hit) out.push({ ...hit, kind: 'pericope', pericope: s.index });
  }
  return out;
}

/** Everything the one box can offer for `input`: references (several if ambiguous), then names. */
export function interpretQuery(input: string, lang: QueryLang): QueryHit[] {
  return [...parseReferenceHits(input, lang), ...findPericopes(input)];
}
