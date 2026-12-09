/**
 * Buchtabelle 1-66 in protestantischer Reihenfolge.
 *
 * `chapterCount` folgt der KJV-Tradition (Plan §3.2); abweichende Zählungen
 * (Luther 1912, TAHOT/TAGNT) laufen über `Versification`.
 * `abbrDe` follows the Loccum convention of the Luther Bible ("1Mo", "Joh", "Röm", "1Kor"),
 * `abbrEn` the SBL Handbook of Style ("Gen", "John", "1 Cor"). Both are display forms only:
 * links and stored data use canon ids or OSIS, and the parser keeps accepting the forms shown
 * before 0.2.0 ("Jhn", "Rö"; see `books.test.ts`). Mirrored in `src-tauri/src/modules/books.rs`.
 * `osis` ist die übliche OSIS-Kennung (Gen … Rev), wie sie in Goldlisten
 * als `erwartet_osis` steht.
 */
import type { BookEntry, DisplayLang } from './types';
import { ABBR_PL, NAME_PL } from './books.pl';

export const BOOKS: readonly BookEntry[] = Object.freeze([
  { id: 1, osis: 'Gen', testament: 'AT', chapterCount: 50, nameDe: '1. Mose', nameEn: 'Genesis', abbrDe: '1Mo', abbrEn: 'Gen' },
  { id: 2, osis: 'Exod', testament: 'AT', chapterCount: 40, nameDe: '2. Mose', nameEn: 'Exodus', abbrDe: '2Mo', abbrEn: 'Exod' },
  { id: 3, osis: 'Lev', testament: 'AT', chapterCount: 27, nameDe: '3. Mose', nameEn: 'Leviticus', abbrDe: '3Mo', abbrEn: 'Lev' },
  { id: 4, osis: 'Num', testament: 'AT', chapterCount: 36, nameDe: '4. Mose', nameEn: 'Numbers', abbrDe: '4Mo', abbrEn: 'Num' },
  { id: 5, osis: 'Deut', testament: 'AT', chapterCount: 34, nameDe: '5. Mose', nameEn: 'Deuteronomy', abbrDe: '5Mo', abbrEn: 'Deut' },
  { id: 6, osis: 'Josh', testament: 'AT', chapterCount: 24, nameDe: 'Josua', nameEn: 'Joshua', abbrDe: 'Jos', abbrEn: 'Josh' },
  { id: 7, osis: 'Judg', testament: 'AT', chapterCount: 21, nameDe: 'Richter', nameEn: 'Judges', abbrDe: 'Ri', abbrEn: 'Judg' },
  { id: 8, osis: 'Ruth', testament: 'AT', chapterCount: 4, nameDe: 'Ruth', nameEn: 'Ruth', abbrDe: 'Rut', abbrEn: 'Ruth' },
  { id: 9, osis: '1Sam', testament: 'AT', chapterCount: 31, nameDe: '1. Samuel', nameEn: '1 Samuel', abbrDe: '1Sam', abbrEn: '1 Sam' },
  { id: 10, osis: '2Sam', testament: 'AT', chapterCount: 24, nameDe: '2. Samuel', nameEn: '2 Samuel', abbrDe: '2Sam', abbrEn: '2 Sam' },
  { id: 11, osis: '1Kgs', testament: 'AT', chapterCount: 22, nameDe: '1. Könige', nameEn: '1 Kings', abbrDe: '1Kön', abbrEn: '1 Kgs' },
  { id: 12, osis: '2Kgs', testament: 'AT', chapterCount: 25, nameDe: '2. Könige', nameEn: '2 Kings', abbrDe: '2Kön', abbrEn: '2 Kgs' },
  { id: 13, osis: '1Chr', testament: 'AT', chapterCount: 29, nameDe: '1. Chronik', nameEn: '1 Chronicles', abbrDe: '1Chr', abbrEn: '1 Chr' },
  { id: 14, osis: '2Chr', testament: 'AT', chapterCount: 36, nameDe: '2. Chronik', nameEn: '2 Chronicles', abbrDe: '2Chr', abbrEn: '2 Chr' },
  { id: 15, osis: 'Ezra', testament: 'AT', chapterCount: 10, nameDe: 'Esra', nameEn: 'Ezra', abbrDe: 'Esra', abbrEn: 'Ezra' },
  { id: 16, osis: 'Neh', testament: 'AT', chapterCount: 13, nameDe: 'Nehemia', nameEn: 'Nehemiah', abbrDe: 'Neh', abbrEn: 'Neh' },
  { id: 17, osis: 'Esth', testament: 'AT', chapterCount: 10, nameDe: 'Esther', nameEn: 'Esther', abbrDe: 'Est', abbrEn: 'Esth' },
  { id: 18, osis: 'Job', testament: 'AT', chapterCount: 42, nameDe: 'Hiob', nameEn: 'Job', abbrDe: 'Hiob', abbrEn: 'Job' },
  { id: 19, osis: 'Ps', testament: 'AT', chapterCount: 150, nameDe: 'Psalm', nameEn: 'Psalm', abbrDe: 'Ps', abbrEn: 'Ps' },
  { id: 20, osis: 'Prov', testament: 'AT', chapterCount: 31, nameDe: 'Sprüche', nameEn: 'Proverbs', abbrDe: 'Spr', abbrEn: 'Prov' },
  { id: 21, osis: 'Eccl', testament: 'AT', chapterCount: 12, nameDe: 'Prediger', nameEn: 'Ecclesiastes', abbrDe: 'Pred', abbrEn: 'Eccl' },
  { id: 22, osis: 'Song', testament: 'AT', chapterCount: 8, nameDe: 'Hohelied', nameEn: 'Song of Solomon', abbrDe: 'Hld', abbrEn: 'Song' },
  { id: 23, osis: 'Isa', testament: 'AT', chapterCount: 66, nameDe: 'Jesaja', nameEn: 'Isaiah', abbrDe: 'Jes', abbrEn: 'Isa' },
  { id: 24, osis: 'Jer', testament: 'AT', chapterCount: 52, nameDe: 'Jeremia', nameEn: 'Jeremiah', abbrDe: 'Jer', abbrEn: 'Jer' },
  { id: 25, osis: 'Lam', testament: 'AT', chapterCount: 5, nameDe: 'Klagelieder', nameEn: 'Lamentations', abbrDe: 'Klgl', abbrEn: 'Lam' },
  { id: 26, osis: 'Ezek', testament: 'AT', chapterCount: 48, nameDe: 'Hesekiel', nameEn: 'Ezekiel', abbrDe: 'Hes', abbrEn: 'Ezek' },
  { id: 27, osis: 'Dan', testament: 'AT', chapterCount: 12, nameDe: 'Daniel', nameEn: 'Daniel', abbrDe: 'Dan', abbrEn: 'Dan' },
  { id: 28, osis: 'Hos', testament: 'AT', chapterCount: 14, nameDe: 'Hosea', nameEn: 'Hosea', abbrDe: 'Hos', abbrEn: 'Hos' },
  { id: 29, osis: 'Joel', testament: 'AT', chapterCount: 3, nameDe: 'Joel', nameEn: 'Joel', abbrDe: 'Joel', abbrEn: 'Joel' },
  { id: 30, osis: 'Amos', testament: 'AT', chapterCount: 9, nameDe: 'Amos', nameEn: 'Amos', abbrDe: 'Am', abbrEn: 'Amos' },
  { id: 31, osis: 'Obad', testament: 'AT', chapterCount: 1, nameDe: 'Obadja', nameEn: 'Obadiah', abbrDe: 'Obd', abbrEn: 'Obad' },
  { id: 32, osis: 'Jonah', testament: 'AT', chapterCount: 4, nameDe: 'Jona', nameEn: 'Jonah', abbrDe: 'Jona', abbrEn: 'Jonah' },
  { id: 33, osis: 'Mic', testament: 'AT', chapterCount: 7, nameDe: 'Micha', nameEn: 'Micah', abbrDe: 'Mi', abbrEn: 'Mic' },
  { id: 34, osis: 'Nah', testament: 'AT', chapterCount: 3, nameDe: 'Nahum', nameEn: 'Nahum', abbrDe: 'Nah', abbrEn: 'Nah' },
  { id: 35, osis: 'Hab', testament: 'AT', chapterCount: 3, nameDe: 'Habakuk', nameEn: 'Habakkuk', abbrDe: 'Hab', abbrEn: 'Hab' },
  { id: 36, osis: 'Zeph', testament: 'AT', chapterCount: 3, nameDe: 'Zefanja', nameEn: 'Zephaniah', abbrDe: 'Zef', abbrEn: 'Zeph' },
  { id: 37, osis: 'Hag', testament: 'AT', chapterCount: 2, nameDe: 'Haggai', nameEn: 'Haggai', abbrDe: 'Hag', abbrEn: 'Hag' },
  { id: 38, osis: 'Zech', testament: 'AT', chapterCount: 14, nameDe: 'Sacharja', nameEn: 'Zechariah', abbrDe: 'Sach', abbrEn: 'Zech' },
  { id: 39, osis: 'Mal', testament: 'AT', chapterCount: 4, nameDe: 'Maleachi', nameEn: 'Malachi', abbrDe: 'Mal', abbrEn: 'Mal' },
  { id: 40, osis: 'Matt', testament: 'NT', chapterCount: 28, nameDe: 'Matthäus', nameEn: 'Matthew', abbrDe: 'Mt', abbrEn: 'Matt' },
  { id: 41, osis: 'Mark', testament: 'NT', chapterCount: 16, nameDe: 'Markus', nameEn: 'Mark', abbrDe: 'Mk', abbrEn: 'Mark' },
  { id: 42, osis: 'Luke', testament: 'NT', chapterCount: 24, nameDe: 'Lukas', nameEn: 'Luke', abbrDe: 'Lk', abbrEn: 'Luke' },
  { id: 43, osis: 'John', testament: 'NT', chapterCount: 21, nameDe: 'Johannes', nameEn: 'John', abbrDe: 'Joh', abbrEn: 'John' },
  { id: 44, osis: 'Acts', testament: 'NT', chapterCount: 28, nameDe: 'Apostelgeschichte', nameEn: 'Acts', abbrDe: 'Apg', abbrEn: 'Acts' },
  { id: 45, osis: 'Rom', testament: 'NT', chapterCount: 16, nameDe: 'Römer', nameEn: 'Romans', abbrDe: 'Röm', abbrEn: 'Rom' },
  { id: 46, osis: '1Cor', testament: 'NT', chapterCount: 16, nameDe: '1. Korinther', nameEn: '1 Corinthians', abbrDe: '1Kor', abbrEn: '1 Cor' },
  { id: 47, osis: '2Cor', testament: 'NT', chapterCount: 13, nameDe: '2. Korinther', nameEn: '2 Corinthians', abbrDe: '2Kor', abbrEn: '2 Cor' },
  { id: 48, osis: 'Gal', testament: 'NT', chapterCount: 6, nameDe: 'Galater', nameEn: 'Galatians', abbrDe: 'Gal', abbrEn: 'Gal' },
  { id: 49, osis: 'Eph', testament: 'NT', chapterCount: 6, nameDe: 'Epheser', nameEn: 'Ephesians', abbrDe: 'Eph', abbrEn: 'Eph' },
  { id: 50, osis: 'Phil', testament: 'NT', chapterCount: 4, nameDe: 'Philipper', nameEn: 'Philippians', abbrDe: 'Phil', abbrEn: 'Phil' },
  { id: 51, osis: 'Col', testament: 'NT', chapterCount: 4, nameDe: 'Kolosser', nameEn: 'Colossians', abbrDe: 'Kol', abbrEn: 'Col' },
  { id: 52, osis: '1Thess', testament: 'NT', chapterCount: 5, nameDe: '1. Thessalonicher', nameEn: '1 Thessalonians', abbrDe: '1Thess', abbrEn: '1 Thess' },
  { id: 53, osis: '2Thess', testament: 'NT', chapterCount: 3, nameDe: '2. Thessalonicher', nameEn: '2 Thessalonians', abbrDe: '2Thess', abbrEn: '2 Thess' },
  { id: 54, osis: '1Tim', testament: 'NT', chapterCount: 6, nameDe: '1. Timotheus', nameEn: '1 Timothy', abbrDe: '1Tim', abbrEn: '1 Tim' },
  { id: 55, osis: '2Tim', testament: 'NT', chapterCount: 4, nameDe: '2. Timotheus', nameEn: '2 Timothy', abbrDe: '2Tim', abbrEn: '2 Tim' },
  { id: 56, osis: 'Titus', testament: 'NT', chapterCount: 3, nameDe: 'Titus', nameEn: 'Titus', abbrDe: 'Tit', abbrEn: 'Titus' },
  { id: 57, osis: 'Phlm', testament: 'NT', chapterCount: 1, nameDe: 'Philemon', nameEn: 'Philemon', abbrDe: 'Phlm', abbrEn: 'Phlm' },
  { id: 58, osis: 'Heb', testament: 'NT', chapterCount: 13, nameDe: 'Hebräer', nameEn: 'Hebrews', abbrDe: 'Hebr', abbrEn: 'Heb' },
  { id: 59, osis: 'Jas', testament: 'NT', chapterCount: 5, nameDe: 'Jakobus', nameEn: 'James', abbrDe: 'Jak', abbrEn: 'Jas' },
  { id: 60, osis: '1Pet', testament: 'NT', chapterCount: 5, nameDe: '1. Petrus', nameEn: '1 Peter', abbrDe: '1Petr', abbrEn: '1 Pet' },
  { id: 61, osis: '2Pet', testament: 'NT', chapterCount: 3, nameDe: '2. Petrus', nameEn: '2 Peter', abbrDe: '2Petr', abbrEn: '2 Pet' },
  { id: 62, osis: '1John', testament: 'NT', chapterCount: 5, nameDe: '1. Johannes', nameEn: '1 John', abbrDe: '1Joh', abbrEn: '1 John' },
  { id: 63, osis: '2John', testament: 'NT', chapterCount: 1, nameDe: '2. Johannes', nameEn: '2 John', abbrDe: '2Joh', abbrEn: '2 John' },
  { id: 64, osis: '3John', testament: 'NT', chapterCount: 1, nameDe: '3. Johannes', nameEn: '3 John', abbrDe: '3Joh', abbrEn: '3 John' },
  { id: 65, osis: 'Jude', testament: 'NT', chapterCount: 1, nameDe: 'Judas', nameEn: 'Jude', abbrDe: 'Jud', abbrEn: 'Jude' },
  { id: 66, osis: 'Rev', testament: 'NT', chapterCount: 22, nameDe: 'Offenbarung', nameEn: 'Revelation', abbrDe: 'Offb', abbrEn: 'Rev' },
] as const satisfies readonly BookEntry[]);

const BY_ID = new Map<number, BookEntry>(BOOKS.map((b) => [b.id, b]));
const BY_OSIS = new Map<string, BookEntry>(BOOKS.map((b) => [b.osis.toLowerCase(), b]));

/** Buch nach Nummer 1-66; `undefined` außerhalb des Bereichs. */
export function getBook(id: number): BookEntry | undefined {
  return BY_ID.get(id);
}

/** Buch nach OSIS-Kennung (Groß-/Kleinschreibung egal). */
export function bookByOsis(osis: string): BookEntry | undefined {
  return BY_OSIS.get(osis.toLowerCase());
}

/** Kapitelzahl eines Buches nach KJV-Tradition; 0 bei unbekannter Nummer. */
export function chapterCount(bookId: number): number {
  return BY_ID.get(bookId)?.chapterCount ?? 0;
}

/** Kurzform eines Buches in der gewünschten Sprache. */
export function bookAbbr(bookId: number, lang: DisplayLang): string | undefined {
  const book = BY_ID.get(bookId);
  if (book === undefined) {
    return undefined;
  }
  if (lang === 'pl') return ABBR_PL[bookId - 1];
  return lang === 'de' ? book.abbrDe : book.abbrEn;
}

/** Vollname eines Buches in der gewünschten Sprache. */
export function bookName(bookId: number, lang: DisplayLang): string | undefined {
  const book = BY_ID.get(bookId);
  if (book === undefined) {
    return undefined;
  }
  if (lang === 'pl') return NAME_PL[bookId - 1];
  return lang === 'de' ? book.nameDe : book.nameEn;
}

/**
 * Höchste Versnummer, die im Kanon überhaupt vorkommt (Ps 119,176).
 * Dient nur der Plausibilitätsprüfung im Parser; die genaue Verszahl je
 * Kapitel steht in `bible.db`, nicht in diesem Paket.
 */
export const MAX_VERSE_IN_CANON = 176;
