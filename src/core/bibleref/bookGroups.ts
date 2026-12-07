/**
 * Büchergruppen der Bibel (Paket W11, ADR 0068): Gesetz, Geschichte, Poesie, Große und Kleine Propheten,
 * Evangelien, Apostelgeschichte, Paulusbriefe, Allgemeine Briefe, Offenbarung und die Apokryphen.
 *
 * Grundlage ist die kanonische Buchnummer (`books.ts`, 1–66) bzw. für die Apokryphen die Nummer außerhalb des
 * Kanons (`books.extended.ts`, 67–86). Die Apokryphen gibt es nur in Modulen (ADR 0039 Nr. 5); die eingebauten
 * Ausgaben haben sie nicht, deshalb trägt die Gruppe `modulesOnly`.
 *
 * Der Hebräerbrief steht bei den Allgemeinen Briefen: Er nennt keinen Verfasser, und die Gruppen sollen Bücher
 * nach ihrer Form zusammenfassen, nicht eine Verfasserfrage entscheiden.
 *
 * Reine Daten und Funktionen ohne Laufzeit-Abhängigkeiten (App und Pipeline).
 */
import { FIRST_EXTENDED_BOOK, LAST_EXTENDED_BOOK } from './books.extended';
import { FIRST_BOOK, LAST_BOOK } from './canon';

/**
 * Testament einer Gruppe in der Schreibweise der App und der Tabelle `book` (`'OT'`/`'NT'`, wie
 * `ExtendedBookEntry.testament`), nicht `Testament` ('AT'/'NT') der Stellenangaben.
 */
export type GroupTestament = 'OT' | 'NT';

/** Kennung einer Büchergruppe; die Oberfläche übersetzt sie (`searchExtended.groups.<id>`). */
export type BookGroupId =
  | 'law'
  | 'history'
  | 'poetry'
  | 'majorProphets'
  | 'minorProphets'
  | 'gospels'
  | 'acts'
  | 'pauline'
  | 'generalEpistles'
  | 'revelation'
  | 'apocrypha';

/** Eine Büchergruppe mit ihren Büchern in kanonischer Folge. */
export interface BookGroup {
  readonly id: BookGroupId;
  readonly testament: GroupTestament;
  /** Buchnummern in aufsteigender Folge. */
  readonly books: readonly number[];
  /** Nur in Modulen vorhanden (Apokryphen), nicht in den eingebauten Ausgaben. */
  readonly modulesOnly: boolean;
}

function range(first: number, last: number): readonly number[] {
  return Object.freeze(Array.from({ length: last - first + 1 }, (_, index) => first + index));
}

function group(id: BookGroupId, testament: GroupTestament, first: number, last: number, modulesOnly = false): BookGroup {
  return Object.freeze({ id, testament, books: range(first, last), modulesOnly });
}

/** Alle Büchergruppen in der Folge der Bibel; die Apokryphen zuletzt. */
export const BOOK_GROUPS: readonly BookGroup[] = Object.freeze([
  group('law', 'OT', 1, 5),
  group('history', 'OT', 6, 17),
  group('poetry', 'OT', 18, 22),
  group('majorProphets', 'OT', 23, 27),
  group('minorProphets', 'OT', 28, 39),
  group('gospels', 'NT', 40, 43),
  group('acts', 'NT', 44, 44),
  group('pauline', 'NT', 45, 57),
  group('generalEpistles', 'NT', 58, 65),
  group('revelation', 'NT', 66, 66),
  group('apocrypha', 'OT', FIRST_EXTENDED_BOOK, LAST_EXTENDED_BOOK, true),
]);

/** Gruppen der eingebauten Ausgaben (ohne Apokryphen); zusammen genau die Bücher 1–66. */
export const CANON_BOOK_GROUPS: readonly BookGroup[] = Object.freeze(BOOK_GROUPS.filter((entry) => !entry.modulesOnly));

/** Die Gruppe mit dieser Kennung. */
export function bookGroup(id: BookGroupId): BookGroup {
  const found = BOOK_GROUPS.find((entry) => entry.id === id);
  if (found === undefined) {
    throw new RangeError(`Unbekannte Büchergruppe: ${id}`);
  }
  return found;
}

/** Die Gruppe eines Buches (1–86); null für Nummern außerhalb. */
export function bookGroupOf(book: number): BookGroup | null {
  return BOOK_GROUPS.find((entry) => entry.books.includes(book)) ?? null;
}

/**
 * Bücher als feste Menge: ohne Doppel, aufsteigend, nur gültige Nummern (1–66, mit `extended` auch 67–86).
 */
export function normalizeBookSet(books: Iterable<number>, extended = false): number[] {
  const last = extended ? LAST_EXTENDED_BOOK : LAST_BOOK;
  return [...new Set(books)].filter((book) => Number.isInteger(book) && book >= FIRST_BOOK && book <= last).sort((a, b) => a - b);
}

/** Die Bücher der genannten Gruppen als feste Menge (`normalizeBookSet`, mit Apokryphen). */
export function booksOfGroups(ids: Iterable<BookGroupId>): number[] {
  return normalizeBookSet(
    [...ids].flatMap((id) => bookGroup(id).books),
    true
  );
}

/** Wie weit eine Menge eine Gruppe abdeckt: ganz, teilweise oder gar nicht. */
export type GroupCoverage = 'all' | 'some' | 'none';

export function groupCoverage(books: Iterable<number>, id: BookGroupId): GroupCoverage {
  const set = new Set(books);
  const members = bookGroup(id).books;
  const inside = members.filter((book) => set.has(book)).length;
  return inside === 0 ? 'none' : inside === members.length ? 'all' : 'some';
}

/**
 * Nimmt eine ganze Gruppe in die Menge auf oder, wenn sie schon ganz darin ist, heraus. Ergebnis wie
 * `normalizeBookSet` (mit Apokryphen).
 */
export function toggleBookGroup(books: Iterable<number>, id: BookGroupId): number[] {
  const set = new Set(books);
  const members = bookGroup(id).books;
  if (groupCoverage(set, id) === 'all') {
    for (const book of members) {
      set.delete(book);
    }
  } else {
    for (const book of members) {
      set.add(book);
    }
  }
  return normalizeBookSet(set, true);
}

/**
 * Die Gruppen, aus denen die Menge genau besteht (jede ganz, keine Bücher außerhalb); null, wenn sie das
 * nicht tut. Für die Beschriftung („Evangelien“, „Gesetz und Geschichte“).
 */
export function exactGroupsOf(books: Iterable<number>): BookGroupId[] | null {
  const set = new Set(books);
  if (set.size === 0) {
    return null;
  }
  const ids = BOOK_GROUPS.filter((entry) => groupCoverage(set, entry.id) === 'all').map((entry) => entry.id);
  const covered = ids.reduce((sum, id) => sum + bookGroup(id).books.length, 0);
  return covered === set.size ? ids : null;
}

/** Das Testament, in dem alle Bücher der Menge liegen; null bei beiden oder einer leeren Menge. */
export function testamentOfBooks(books: Iterable<number>): GroupTestament | null {
  let testament: GroupTestament | null = null;
  for (const book of books) {
    const own: GroupTestament = book >= 40 && book <= LAST_BOOK ? 'NT' : 'OT';
    if (testament !== null && testament !== own) {
      return null;
    }
    testament = own;
  }
  return testament;
}
