/**
 * Bücher außerhalb des 66er-Kanons (ADR 0039): Ids 67–86 nach der Paratext-/USFM-Buchnummer,
 * damit eine spätere USFM- oder SWORD-Quelle ohne neue Tabelle passt.
 *
 * Diese Ids gelten nur in Moduldateien und im Modulpfad der App (ADR 0039 Nr. 5). `BOOKS`,
 * `LAST_BOOK`, `canonId()`, `fromCanonId()`, `isCanonId()` und alle Alias-Tabellen bleiben
 * unverändert und lehnen Bücher ab 67 weiter ab; der Parser kennt keine Apokryphen-Aliase
 * (ADR 0039 Nr. 7).
 *
 * `testament` ist immer `'OT'`, der Wert, den die Tabelle `book` einer Moduldatei für diese
 * Bücher trägt (Plan §17.3); die Anzeigegruppe „Apokryphen“ steht in `module_book.grp`.
 * `abbrDe`/`abbrEn` follow `books.ts`: German without a space ("1Makk"), English in SBL style
 * ("1 Macc", "Add Esth").
 * `chapterCount` fehlt bewusst: Die Kapitelzahl dieser Bücher hängt von der Quelle ab und steht
 * in `book.chapter_count` der Moduldatei.
 */
import { getBook } from './books';
import { BOOK_FACTOR, CHAPTER_FACTOR, FIRST_BOOK, MAX_VERSE_SLOT } from './canon';
import type { BookEntry, VerseRef } from './types';

/** Eintrag der Tabelle der Bücher außerhalb des 66er-Kanons. */
export interface ExtendedBookEntry {
  /** Buchnummer 67–86. */
  readonly id: number;
  /** USFM-/Paratext-Kennung (TOB, JDT, … PSS). */
  readonly usfm: string;
  /** OSIS-Kennung (Tob, Jdt, AddEsth, … PssSol). */
  readonly osis: string;
  /** Deutscher Vollname. */
  readonly nameDe: string;
  /** Englischer Vollname. */
  readonly nameEn: string;
  /** Deutsche Kurzform. */
  readonly abbrDe: string;
  /** Englische Kurzform. */
  readonly abbrEn: string;
  /** Testament in der Tabelle `book` einer Moduldatei. */
  readonly testament: 'OT';
}

/** Buch aus `BOOKS` (1–66) oder `EXTENDED_BOOKS` (67–86). */
export type AnyBookEntry = BookEntry | ExtendedBookEntry;

/** Erste Buchnummer außerhalb des 66er-Kanons. */
export const FIRST_EXTENDED_BOOK = 67;
/** Letzte Buchnummer außerhalb des 66er-Kanons. */
export const LAST_EXTENDED_BOOK = 86;

export const EXTENDED_BOOKS: readonly ExtendedBookEntry[] = Object.freeze([
  { id: 67, usfm: 'TOB', osis: 'Tob', nameDe: 'Tobit', nameEn: 'Tobit', abbrDe: 'Tob', abbrEn: 'Tob', testament: 'OT' },
  { id: 68, usfm: 'JDT', osis: 'Jdt', nameDe: 'Judit', nameEn: 'Judith', abbrDe: 'Jdt', abbrEn: 'Jdt', testament: 'OT' },
  { id: 69, usfm: 'ESG', osis: 'AddEsth', nameDe: 'Zusätze zu Ester', nameEn: 'Additions to Esther', abbrDe: 'ZusEst', abbrEn: 'Add Esth', testament: 'OT' },
  { id: 70, usfm: 'WIS', osis: 'Wis', nameDe: 'Weisheit', nameEn: 'Wisdom of Solomon', abbrDe: 'Weish', abbrEn: 'Wis', testament: 'OT' },
  { id: 71, usfm: 'SIR', osis: 'Sir', nameDe: 'Jesus Sirach', nameEn: 'Sirach', abbrDe: 'Sir', abbrEn: 'Sir', testament: 'OT' },
  { id: 72, usfm: 'BAR', osis: 'Bar', nameDe: 'Baruch', nameEn: 'Baruch', abbrDe: 'Bar', abbrEn: 'Bar', testament: 'OT' },
  { id: 73, usfm: 'LJE', osis: 'EpJer', nameDe: 'Brief des Jeremia', nameEn: 'Letter of Jeremiah', abbrDe: 'BrJer', abbrEn: 'Ep Jer', testament: 'OT' },
  { id: 74, usfm: 'S3Y', osis: 'PrAzar', nameDe: 'Gebet Asarjas und Gesang der drei Männer', nameEn: 'Prayer of Azariah and Song of the Three', abbrDe: 'GebAs', abbrEn: 'Pr Azar', testament: 'OT' },
  { id: 75, usfm: 'SUS', osis: 'Sus', nameDe: 'Susanna', nameEn: 'Susanna', abbrDe: 'Sus', abbrEn: 'Sus', testament: 'OT' },
  { id: 76, usfm: 'BEL', osis: 'Bel', nameDe: 'Bel und der Drache', nameEn: 'Bel and the Dragon', abbrDe: 'Bel', abbrEn: 'Bel', testament: 'OT' },
  { id: 77, usfm: '1MA', osis: '1Macc', nameDe: '1. Makkabäer', nameEn: '1 Maccabees', abbrDe: '1Makk', abbrEn: '1 Macc', testament: 'OT' },
  { id: 78, usfm: '2MA', osis: '2Macc', nameDe: '2. Makkabäer', nameEn: '2 Maccabees', abbrDe: '2Makk', abbrEn: '2 Macc', testament: 'OT' },
  { id: 79, usfm: '3MA', osis: '3Macc', nameDe: '3. Makkabäer', nameEn: '3 Maccabees', abbrDe: '3Makk', abbrEn: '3 Macc', testament: 'OT' },
  { id: 80, usfm: '4MA', osis: '4Macc', nameDe: '4. Makkabäer', nameEn: '4 Maccabees', abbrDe: '4Makk', abbrEn: '4 Macc', testament: 'OT' },
  { id: 81, usfm: '1ES', osis: '1Esd', nameDe: '1. Esra (griechisch)', nameEn: '1 Esdras', abbrDe: '1Esr', abbrEn: '1 Esd', testament: 'OT' },
  { id: 82, usfm: '2ES', osis: '2Esd', nameDe: '2. Esra (4. Esra)', nameEn: '2 Esdras', abbrDe: '2Esr', abbrEn: '2 Esd', testament: 'OT' },
  { id: 83, usfm: 'MAN', osis: 'PrMan', nameDe: 'Gebet Manasses', nameEn: 'Prayer of Manasseh', abbrDe: 'GebMan', abbrEn: 'Pr Man', testament: 'OT' },
  { id: 84, usfm: 'PS2', osis: 'AddPs', nameDe: 'Psalm 151', nameEn: 'Psalm 151', abbrDe: 'Ps151', abbrEn: 'Ps 151', testament: 'OT' },
  { id: 85, usfm: 'ODA', osis: 'Odes', nameDe: 'Oden', nameEn: 'Odes', abbrDe: 'Od', abbrEn: 'Odes', testament: 'OT' },
  { id: 86, usfm: 'PSS', osis: 'PssSol', nameDe: 'Psalmen Salomos', nameEn: 'Psalms of Solomon', abbrDe: 'PsSal', abbrEn: 'Pss Sol', testament: 'OT' },
] as const satisfies readonly ExtendedBookEntry[]);

const BY_ID = new Map<number, ExtendedBookEntry>(EXTENDED_BOOKS.map((b) => [b.id, b]));

/** Buch außerhalb des 66er-Kanons nach Nummer 67–86; `undefined` sonst (auch für 1–66). */
export function extendedBookOf(id: number): ExtendedBookEntry | undefined {
  return BY_ID.get(id);
}

/** Buch nach Nummer: 1–66 aus `BOOKS`, 67–86 aus `EXTENDED_BOOKS`; `undefined` sonst. */
export function anyBookOf(id: number): AnyBookEntry | undefined {
  return getBook(id) ?? BY_ID.get(id);
}

function assertInteger(name: string, value: number): void {
  if (!Number.isInteger(value)) {
    throw new RangeError(`${name} muss eine ganze Zahl sein, war: ${String(value)}`);
  }
}

/**
 * Kanon-ID bzw. Modulstellen-ID nach derselben Formel wie `canonId()`
 * (`buch·10⁶ + kapitel·10³ + vers`), aber für die Bücher 1–86 (ADR 0039 Nr. 4).
 * Vers 0 ist erlaubt wie bei `canonId()`.
 */
export function canonIdExtended(ref: VerseRef): number {
  assertInteger('book', ref.book);
  assertInteger('chapter', ref.chapter);
  assertInteger('verse', ref.verse);
  if (ref.book < FIRST_BOOK || ref.book > LAST_EXTENDED_BOOK) {
    throw new RangeError(`book muss zwischen 1 und ${LAST_EXTENDED_BOOK} liegen, war: ${ref.book}`);
  }
  if (ref.chapter < 0 || ref.chapter > MAX_VERSE_SLOT) {
    throw new RangeError(`chapter muss zwischen 0 und 999 liegen, war: ${ref.chapter}`);
  }
  if (ref.verse < 0 || ref.verse > MAX_VERSE_SLOT) {
    throw new RangeError(`verse muss zwischen 0 und 999 liegen, war: ${ref.verse}`);
  }
  return ref.book * BOOK_FACTOR + ref.chapter * CHAPTER_FACTOR + ref.verse;
}

/** Zerlegt eine Kanon-ID der Bücher 1–86 wieder in Buch, Kapitel und Vers. */
export function fromCanonIdExtended(id: number): VerseRef {
  assertInteger('canonId', id);
  const book = Math.floor(id / BOOK_FACTOR);
  if (book < FIRST_BOOK || book > LAST_EXTENDED_BOOK) {
    throw new RangeError(`Kanon-ID gehört zu keinem Buch 1-${LAST_EXTENDED_BOOK}: ${id}`);
  }
  const rest = id - book * BOOK_FACTOR;
  const chapter = Math.floor(rest / CHAPTER_FACTOR);
  const verse = rest - chapter * CHAPTER_FACTOR;
  return { book, chapter, verse };
}

/**
 * Prüft wie `isCanonId()`, ob eine Zahl eine wohlgeformte Kanon-ID ist, aber für die Bücher
 * 1–86. Ob die ID zu einem Buch außerhalb der 66 gehört, sagt
 * `extendedBookOf(fromCanonIdExtended(id).book) !== undefined`.
 */
export function isExtendedCanonId(id: number): boolean {
  if (!Number.isInteger(id)) {
    return false;
  }
  const book = Math.floor(id / BOOK_FACTOR);
  return book >= FIRST_BOOK && book <= LAST_EXTENDED_BOOK && id >= 0;
}
