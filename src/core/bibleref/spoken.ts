/**
 * Bibelstellen zum Vorlesen (ADR 0027, Vorlesen der Werke): Sprechnamen der Bücher und ausgeschriebene
 * Stellenangaben für eine Sprachausgabe.
 *
 * - **Sprechnamen** (`spokenBookName`): Ordinalzahlen als Wort („Erstes Buch Mose", „Erster
 *   Korintherbrief", „First Corinthians"), Briefe als Brief („Römerbrief"), Evangelien mit dem Namen
 *   („Johannes"). Nur Deutsch und Englisch: Stellen erkennt die Pipeline nur in diesen Sprachen.
 * - **Stellen** (`spokenReference`): „Joh 3,16" wird zu „Johannes, Kapitel 3, Vers 16", „John 3:16"
 *   zu „John chapter 3, verse 16"; Bereiche („Verse 4 bis 7"), Kapitelangaben, „ff." („und folgende"),
 *   Ein-Kapitel-Bücher („Judasbrief, Vers 5") und Psalmen („Psalm 23, Vers 1").
 *
 * Die Zahlen kommen aus dem Wortlaut der Stelle, nicht aus der Kanon-ID: Die Pipeline zählt manche
 * Stellen auf die KJV um (Luthers „Ps 7,9" ist KJV 7,8); vorgelesen wird, was im Text steht. Die
 * Kanon-ID bestimmt das Buch (für den Sprechnamen) und, wo der Wortlaut allein es offenlässt, ob eine
 * einzelne Zahl Kapitel oder Vers ist („Ps 23" gegen „Jud 5"). Stellen ohne Buchnamen im Wortlaut
 * („V. 5", „14", „27,11"; die Pipeline löst sie über die vorige Stelle auf) bleiben ohne Buch. Ein
 * Buchname, der schon ausgeschrieben dasteht („Apostelgeschichte", „zweiten Korintherbrief"), bleibt
 * wie geschrieben; Abkürzungen und Ziffern („1. Kor.", „Röm", „1 John") werden zum Sprechnamen.
 * Lässt sich der Wortlaut nicht lesen, spricht die Stelle nach der Kanon-ID.
 */
import { chapterCount, getBook } from './books';
import { fromCanonId } from './canon';
import type { Lang, VerseRef } from './types';

/** Sprechnamen der Bücher 1–66, Deutsch. */
const SPOKEN_DE: readonly string[] = [
  'Erstes Buch Mose',
  'Zweites Buch Mose',
  'Drittes Buch Mose',
  'Viertes Buch Mose',
  'Fünftes Buch Mose',
  'Josua',
  'Richter',
  'Ruth',
  'Erstes Buch Samuel',
  'Zweites Buch Samuel',
  'Erstes Buch der Könige',
  'Zweites Buch der Könige',
  'Erstes Buch der Chronik',
  'Zweites Buch der Chronik',
  'Esra',
  'Nehemia',
  'Esther',
  'Hiob',
  'Psalm',
  'Sprüche',
  'Prediger',
  'Hohelied',
  'Jesaja',
  'Jeremia',
  'Klagelieder',
  'Hesekiel',
  'Daniel',
  'Hosea',
  'Joel',
  'Amos',
  'Obadja',
  'Jona',
  'Micha',
  'Nahum',
  'Habakuk',
  'Zefanja',
  'Haggai',
  'Sacharja',
  'Maleachi',
  'Matthäus',
  'Markus',
  'Lukas',
  'Johannes',
  'Apostelgeschichte',
  'Römerbrief',
  'Erster Korintherbrief',
  'Zweiter Korintherbrief',
  'Galaterbrief',
  'Epheserbrief',
  'Philipperbrief',
  'Kolosserbrief',
  'Erster Thessalonicherbrief',
  'Zweiter Thessalonicherbrief',
  'Erster Timotheusbrief',
  'Zweiter Timotheusbrief',
  'Titusbrief',
  'Philemonbrief',
  'Hebräerbrief',
  'Jakobusbrief',
  'Erster Petrusbrief',
  'Zweiter Petrusbrief',
  'Erster Johannesbrief',
  'Zweiter Johannesbrief',
  'Dritter Johannesbrief',
  'Judasbrief',
  'Offenbarung',
];

/** Sprechnamen der Bücher 1–66, Englisch. */
const SPOKEN_EN: readonly string[] = [
  'Genesis',
  'Exodus',
  'Leviticus',
  'Numbers',
  'Deuteronomy',
  'Joshua',
  'Judges',
  'Ruth',
  'First Samuel',
  'Second Samuel',
  'First Kings',
  'Second Kings',
  'First Chronicles',
  'Second Chronicles',
  'Ezra',
  'Nehemiah',
  'Esther',
  'Job',
  'Psalm',
  'Proverbs',
  'Ecclesiastes',
  'Song of Solomon',
  'Isaiah',
  'Jeremiah',
  'Lamentations',
  'Ezekiel',
  'Daniel',
  'Hosea',
  'Joel',
  'Amos',
  'Obadiah',
  'Jonah',
  'Micah',
  'Nahum',
  'Habakkuk',
  'Zephaniah',
  'Haggai',
  'Zechariah',
  'Malachi',
  'Matthew',
  'Mark',
  'Luke',
  'John',
  'Acts',
  'Romans',
  'First Corinthians',
  'Second Corinthians',
  'Galatians',
  'Ephesians',
  'Philippians',
  'Colossians',
  'First Thessalonians',
  'Second Thessalonians',
  'First Timothy',
  'Second Timothy',
  'Titus',
  'Philemon',
  'Hebrews',
  'James',
  'First Peter',
  'Second Peter',
  'First John',
  'Second John',
  'Third John',
  'Jude',
  'Revelation',
];

/** Die Psalmen heißen beim Vorlesen „Psalm 23" statt „Psalm, Kapitel 23". */
const PSALMS = 19;

/** Sprechname eines Buches („Erster Korintherbrief", „First Corinthians"); wirft bei unbekannter Nummer. */
export function spokenBookName(book: number, lang: Lang): string {
  const name = (lang === 'de' ? SPOKEN_DE : SPOKEN_EN)[book - 1];
  if (name === undefined) {
    throw new RangeError(`Unbekanntes Buch: ${book}`);
  }
  return name;
}

/** Wörter der Stellenangabe, die das Folgende als Kapitel oder Vers ausweisen (ohne Punkt, klein). */
const CHAPTER_MARKERS: ReadonlySet<string> = new Set(['kap', 'kapitel', 'cap', 'c', 'ch', 'chap', 'chapter', 'chapters']);
const VERSE_MARKERS: ReadonlySet<string> = new Set(['v', 'vv', 'vs', 'ver', 'vers', 'verse', 'verses']);
/** „f." = und der folgende Vers, „ff." = und die folgenden. */
const FOLLOWING: ReadonlySet<string> = new Set(['f', 'ff']);

/** Ordinalzahlen als Wort vor einem Buchnamen, gebeugt („zweiten Korintherbrief", „first John"). */
const ORDINAL_WORDS: ReadonlySet<string> = new Set([
  'erste',
  'erster',
  'erstes',
  'ersten',
  'zweite',
  'zweiter',
  'zweites',
  'zweiten',
  'dritte',
  'dritter',
  'drittes',
  'dritten',
  'vierte',
  'vierter',
  'viertes',
  'vierten',
  'fünfte',
  'fünfter',
  'fünftes',
  'fünften',
  'first',
  'second',
  'third',
  'fourth',
  'fifth',
]);

/** Leerraum aller Art (auch geschützte und schmale Leerzeichen) wird zum gewöhnlichen Leerzeichen. */
const SPACES = /[\s  -​  　]+/gu;
/** Bindestriche und Gedankenstriche trennen Anfang und Ende eines Bereichs. */
const DASHES = /[‐-―−-]/u;
const TOKEN = /\d+|\p{L}+\.?|[,:;.()[\]‐-―−-]/gu;

type Token = { kind: 'number'; value: number } | { kind: 'word'; text: string; key: string; dotted: boolean } | { kind: 'mark'; text: string };

function tokenize(raw: string): Token[] {
  const tokens: Token[] = [];
  for (const [text] of raw.replace(SPACES, ' ').matchAll(TOKEN)) {
    if (/^\d/.test(text)) {
      tokens.push({ kind: 'number', value: Number(text) });
    } else if (/^\p{L}/u.test(text)) {
      const dotted = text.endsWith('.');
      const word = dotted ? text.slice(0, -1) : text;
      tokens.push({ kind: 'word', text: word, key: word.toLowerCase(), dotted });
    } else {
      tokens.push({ kind: 'mark', text: DASHES.test(text) ? '-' : text });
    }
  }
  return tokens;
}

function isMarkerWord(token: Token | undefined): boolean {
  return (
    token?.kind === 'word' && (CHAPTER_MARKERS.has(token.key) || VERSE_MARKERS.has(token.key) || FOLLOWING.has(token.key))
  );
}

/** Buchteil am Anfang des Wortlauts: Ordinalzahl davor („1.", „2") und Wörter bis zur ersten Zahl. */
interface BookPart {
  /** Eine Ziffer steht vor dem Namen („1. Kor."). */
  ordinalDigit: boolean;
  words: { text: string; key: string; dotted: boolean }[];
  /** Erstes Token nach dem Buchteil. */
  rest: number;
}

function bookPart(tokens: readonly Token[]): BookPart {
  let position = 0;
  let ordinalDigit = false;
  const first = tokens[0];
  // Eine Zahl, auf die (nach einem Punkt) ein Wort folgt, das kein Kapitel- oder Verswort ist, ist
  // die Ordinalzahl des Buches („1. Thess.", „2 Joh"), keine Stelle („31 ff.", „25,2").
  if (first?.kind === 'number') {
    const next = tokens[1]?.kind === 'mark' && tokens[1].text === '.' ? 2 : 1;
    const word = tokens[next];
    if (word?.kind === 'word' && !isMarkerWord(word)) {
      ordinalDigit = true;
      position = next;
    }
  }
  const words: BookPart['words'] = [];
  while (position < tokens.length) {
    const token = tokens[position];
    if (token?.kind !== 'word' || isMarkerWord(token)) {
      break;
    }
    words.push({ text: token.text, key: token.key, dotted: token.dotted });
    position += 1;
  }
  return { ordinalDigit, words, rest: position };
}

/** Was eine Stelle nennt; Zahlen wie geschrieben. */
interface Locator {
  chapter?: number;
  verse?: number;
  chapterTo?: number;
  verseTo?: number;
  following?: 'f' | 'ff';
}

type Role = 'chapter' | 'verse';

interface Entry {
  value: number;
  role: Role | null;
  /** Hinter der Zahl steht ein Trennzeichen zwischen Kapitel und Vers (`,` oder `:`). */
  separated: boolean;
}

/**
 * Liest den Teil nach dem Buchnamen. `singleRole` entscheidet für eine einzelne Zahl ohne weiteren
 * Hinweis (aus der Kanon-ID). null, wenn der Wortlaut nicht in das Muster passt.
 */
function parseLocator(tokens: readonly Token[], singleRole: Role): Locator | null {
  const entries: Entry[] = [];
  let rangeAt = -1;
  let pending: Role | null = null;
  let following: Locator['following'];
  for (const token of tokens) {
    if (token.kind === 'number') {
      if (following !== undefined) {
        return null;
      }
      entries.push({ value: token.value, role: pending, separated: false });
      pending = null;
    } else if (token.kind === 'word') {
      if (CHAPTER_MARKERS.has(token.key)) {
        pending = 'chapter';
      } else if (VERSE_MARKERS.has(token.key)) {
        pending = 'verse';
      } else if (FOLLOWING.has(token.key) && entries.length > 0) {
        following = token.key === 'f' ? 'f' : 'ff';
      } else {
        return null;
      }
    } else if (token.text === ',' || token.text === ':') {
      const last = entries.at(-1);
      if (last !== undefined) {
        last.separated = true;
      }
    } else if (token.text === '-') {
      if (rangeAt !== -1 || entries.length === 0) {
        return null;
      }
      rangeAt = entries.length;
    } else if (token.text !== '.') {
      return null;
    }
  }
  const start = rangeAt === -1 ? entries : entries.slice(0, rangeAt);
  const end = rangeAt === -1 ? [] : entries.slice(rangeAt);
  if (start.length === 0 || start.length > 2 || end.length > 2 || (rangeAt !== -1 && end.length === 0)) {
    return null;
  }
  if (following !== undefined && end.length > 0) {
    return null;
  }
  const locator: Locator = following === undefined ? {} : { following };
  const [first, second] = start;
  if (first === undefined) {
    return null;
  }
  if (second !== undefined) {
    if (first.role === 'verse' || second.role === 'chapter') {
      return null;
    }
    locator.chapter = first.value;
    locator.verse = second.value;
  } else if ((first.role ?? (first.separated ? 'chapter' : singleRole)) === 'chapter') {
    locator.chapter = first.value;
  } else {
    locator.verse = first.value;
  }
  const [endFirst, endSecond] = end;
  if (endFirst !== undefined && endSecond !== undefined) {
    if (endFirst.role === 'verse' || endSecond.role === 'chapter') {
      return null;
    }
    locator.chapterTo = endFirst.value;
    locator.verseTo = endSecond.value;
  } else if (endFirst !== undefined) {
    const role = endFirst.role ?? (locator.verse !== undefined ? 'verse' : 'chapter');
    if (role === 'chapter') {
      locator.chapterTo = endFirst.value;
    } else {
      if (locator.verse === undefined) {
        return null;
      }
      locator.verseTo = endFirst.value;
    }
  }
  return locator;
}

interface Words {
  chapter: string;
  chapters: string;
  verse: string;
  verses: string;
  to: string;
  psalm: string;
  psalms: string;
  following: Record<'f' | 'ff', string>;
}

const WORDS: Readonly<Record<Lang, Words>> = {
  de: {
    chapter: 'Kapitel',
    chapters: 'Kapitel',
    verse: 'Vers',
    verses: 'Verse',
    to: 'bis',
    psalm: 'Psalm',
    psalms: 'Psalmen',
    following: { f: 'und der folgende', ff: 'und folgende' },
  },
  en: {
    chapter: 'chapter',
    chapters: 'chapters',
    verse: 'verse',
    verses: 'verses',
    to: 'to',
    psalm: 'Psalm',
    psalms: 'Psalms',
    following: { f: 'and the following', ff: 'and following' },
  },
};

/** Sprechtext des Teils nach dem Buchnamen; `psalm`: „Psalm 23" statt „Kapitel 23". */
function spokenLocator(locator: Locator, lang: Lang, psalm: boolean): string {
  const words = WORDS[lang];
  const { chapter, verse, chapterTo, verseTo, following } = locator;
  const chapterWord = psalm ? words.psalm : words.chapter;
  let text: string;
  if (chapter === undefined) {
    text =
      verse === undefined
        ? ''
        : verseTo === undefined
          ? `${words.verse} ${verse}`
          : `${words.verses} ${verse} ${words.to} ${verseTo}`;
  } else if (verse === undefined) {
    text =
      chapterTo === undefined
        ? `${chapterWord} ${chapter}`
        : `${psalm ? words.psalms : words.chapters} ${chapter} ${words.to} ${chapterTo}`;
  } else if (chapterTo !== undefined) {
    text =
      verseTo === undefined
        ? `${chapterWord} ${chapter}, ${words.verse} ${verse} ${words.to} ${chapterWord} ${chapterTo}`
        : `${chapterWord} ${chapter}, ${words.verse} ${verse} ${words.to} ${chapterWord} ${chapterTo}, ${words.verse} ${verseTo}`;
  } else {
    text =
      verseTo === undefined
        ? `${chapterWord} ${chapter}, ${words.verse} ${verse}`
        : `${chapterWord} ${chapter}, ${words.verses} ${verse} ${words.to} ${verseTo}`;
  }
  return following === undefined || text === '' ? text : `${text} ${words.following[following]}`;
}

/** Stelle aus der Kanon-ID allein, falls der Wortlaut nicht zu lesen ist. */
function locatorFromCanon(from: VerseRef, to: VerseRef): Locator {
  const single = chapterCount(from.book) === 1;
  const wholeChapter = from.verse === 0 && to.verse >= 999;
  if (wholeChapter) {
    if (single) {
      return {};
    }
    return from.chapter === to.chapter ? { chapter: from.chapter } : { chapter: from.chapter, chapterTo: to.chapter };
  }
  const start: Locator = single ? { verse: from.verse } : { chapter: from.chapter, verse: from.verse };
  if (to.chapter === from.chapter && to.verse === from.verse) {
    return start;
  }
  if (to.chapter === from.chapter || single) {
    return { ...start, verseTo: to.verse };
  }
  return { ...start, chapterTo: to.chapter, ...(to.verse >= 999 ? {} : { verseTo: to.verse }) };
}

/** Schreibweisen, unter denen ein Buchname ausgeschrieben gilt (ohne Ordinalzahl, klein). */
function writtenForms(book: number): Set<string> {
  const entry = getBook(book);
  const forms = [entry?.nameDe, entry?.nameEn, SPOKEN_DE[book - 1], SPOKEN_EN[book - 1]];
  const result = new Set<string>();
  for (const form of forms) {
    if (form === undefined) {
      continue;
    }
    const words = form.toLowerCase().replace(/^\d+\.?\s+/, '').split(' ');
    while (words.length > 1 && ORDINAL_WORDS.has(words[0] ?? '')) {
      words.shift();
    }
    result.add(words.join(' '));
  }
  // Übliche ausgeschriebene Nebenformen: Ezechiel (Hesekiel), Psalmen, Korintherbrief …
  for (const extra of EXTRA_WRITTEN_FORMS[book] ?? []) {
    result.add(extra);
  }
  return result;
}

const EXTRA_WRITTEN_FORMS: Readonly<Record<number, readonly string[]>> = {
  19: ['psalmen', 'psalms'],
  26: ['ezechiel'],
  45: ['römer'],
  46: ['korinther', 'korintherbrief'],
  47: ['korinther', 'korintherbrief'],
  52: ['thessalonicher', 'thessalonicherbrief'],
  53: ['thessalonicher', 'thessalonicherbrief'],
  54: ['timotheus', 'timotheusbrief'],
  55: ['timotheus', 'timotheusbrief'],
  60: ['petrus', 'petrusbrief'],
  61: ['petrus', 'petrusbrief'],
  62: ['johannes', 'johannesbrief'],
  63: ['johannes', 'johannesbrief'],
  64: ['johannes', 'johannesbrief'],
  65: ['judas'],
};

/**
 * Buchname für die Sprachausgabe: wie geschrieben, wenn er schon ausgeschrieben dasteht (ohne
 * Punkt und Ziffer, eine bekannte Schreibweise des Buches, eine Ordinalzahl davor als Wort), sonst
 * der Sprechname.
 */
function spokenBook(part: BookPart, book: number, lang: Lang): string {
  if (!part.ordinalDigit && part.words.every((word) => !word.dotted)) {
    const keys = part.words.map((word) => word.key);
    const ordinalWord = keys.length > 1 && ORDINAL_WORDS.has(keys[0] ?? '');
    const name = (ordinalWord ? keys.slice(1) : keys).join(' ');
    if (writtenForms(book).has(name)) {
      return part.words.map((word) => word.text).join(' ');
    }
  }
  return spokenBookName(book, lang);
}

/** Setzt Buch und Stelle zusammen: „Johannes, Kapitel 3, Vers 16", „John chapter 3, verse 16". */
function join(book: string | null, locator: string, lang: Lang, psalm: boolean): string {
  if (book === null || psalm) {
    // Bei den Psalmen trägt die Stelle das Buch selbst („Psalm 23, Vers 1").
    return locator === '' ? (book ?? '') : locator;
  }
  if (locator === '') {
    return book;
  }
  return lang === 'de' ? `${book}, ${locator}` : `${book} ${locator}`;
}

/**
 * Stellenangabe zum Vorlesen. `raw` ist der Wortlaut der Stelle im Text, `canonFrom`/`canonTo` ihr
 * Bereich (KJV-Zählung, `ref.canon_from`/`canon_to`), `lang` die Sprache des Texts.
 */
export function spokenReference(raw: string, canonFrom: number, canonTo: number, lang: Lang): string {
  const from = fromCanonId(canonFrom);
  const to = fromCanonId(canonTo);
  const psalm = from.book === PSALMS && to.book === PSALMS;
  const tokens = tokenize(raw);
  const part = bookPart(tokens);
  const hasBook = part.ordinalDigit || part.words.length > 0;
  const wholeChapter = from.verse === 0 && to.verse >= 999;
  const singleRole: Role = wholeChapter ? 'chapter' : 'verse';
  const locator = from.book === to.book ? parseLocator(tokens.slice(part.rest), singleRole) : null;
  if (locator !== null && (hasBook || locator.chapter !== undefined || locator.verse !== undefined)) {
    const book = hasBook ? spokenBook(part, from.book, lang) : null;
    // Ohne Buch im Wortlaut steht bei den Psalmen das Wort „Psalm" nur vor einer Kapitelangabe.
    const psalmStyle = psalm && (hasBook || locator.chapter !== undefined);
    return join(book, spokenLocator(locator, lang, psalmStyle), lang, psalmStyle);
  }
  if (from.book !== to.book) {
    // Buchübergreifend (in den Werken nicht belegt): beide Enden nach der Kanon-ID.
    const start = spokenFromCanon(from, from.verse === 0 ? { ...from, verse: 999 } : from, lang);
    const end = spokenFromCanon(to.verse >= 999 ? { ...to, verse: 0 } : to, to, lang);
    return `${start} ${WORDS[lang].to} ${end}`;
  }
  return spokenFromCanon(from, to, lang);
}

/** Stelle allein nach der Kanon-ID, mit Sprechnamen. */
function spokenFromCanon(from: VerseRef, to: VerseRef, lang: Lang): string {
  const psalm = from.book === PSALMS;
  return join(spokenBookName(from.book, lang), spokenLocator(locatorFromCanon(from, to), lang, psalm), lang, psalm);
}
