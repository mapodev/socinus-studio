/**
 * `@socinus/bibleref` — Bibelstellen-Parser DE/EN, Kanon-IDs, Buchtabelle
 * und Versifikations-API. Wird von der Pipeline (Node) und von der App
 * (React Native) gemeinsam genutzt; keine Laufzeit-Abhängigkeiten.
 *
 * Siehe `docs/bibleref.md` für Formate, Konfidenzmodell und Goldlisten.
 */
export type {
  BookEntry,
  DisplayLang,
  FormatStyle,
  Lang,
  ParseOptions,
  QueryOptions,
  Ref,
  RefKind,
  Testament,
  VerseRef,
} from './types';
export type { AliasEntry } from './alias-types';

export {
  BOOK_FACTOR,
  CHAPTER_FACTOR,
  FIRST_BOOK,
  LAST_BOOK,
  MAX_VERSE_SLOT,
  canonId,
  fromCanonId,
  isCanonId,
} from './canon';

export {
  BOOKS,
  MAX_VERSE_IN_CANON,
  bookAbbr,
  bookByOsis,
  bookName,
  chapterCount,
  getBook,
} from './books';

export type { AnyBookEntry, ExtendedBookEntry } from './books.extended';
export {
  EXTENDED_BOOKS,
  FIRST_EXTENDED_BOOK,
  LAST_EXTENDED_BOOK,
  anyBookOf,
  canonIdExtended,
  extendedBookOf,
  fromCanonIdExtended,
  isExtendedCanonId,
} from './books.extended';

export type { BookGroup, BookGroupId, GroupCoverage, GroupTestament } from './bookGroups';
export {
  BOOK_GROUPS,
  CANON_BOOK_GROUPS,
  bookGroup,
  bookGroupOf,
  booksOfGroups,
  exactGroupsOf,
  groupCoverage,
  normalizeBookSet,
  testamentOfBooks,
  toggleBookGroup,
} from './bookGroups';

export { KJV_VERSE_COUNTS, kjvVerseCount } from './kjvVerseCounts';

export { ALIASES_DE, RISKY_ALIASES_DE } from './aliases.de';
export { ALIASES_DE1630, SUPPRESSED_ALIASES_DE1630, UNRISKY_ALIASES_DE1630 } from './aliases.de1630';
export { ALIASES_EN, RISKY_ALIASES_EN } from './aliases.en';

export type { NormalizedText } from './normalize';
export { foldForLookup, normalizeText, normalizeWithMap } from './normalize';

export {
  ANAPHORIC_VERSE_CONFIDENCE,
  ATTACHED_VERSE_CONFIDENCE,
  BASE_CONFIDENCE,
  DEFAULT_MIN_CONFIDENCE,
  DOUBTFUL_ANAPHORA_CONFIDENCE,
  commaSpaceHeadLength,
  parseQuery,
  parsePolishReferences,
  parseReferences,
} from './parser';

export { chapterVerse, formatReference, isDisplayLang, referenceLang } from './format';
export { parseTypedReferences } from './typed';

export type { LexiconRef, LexiconRefOptions } from './lexiconRefs';
export { parseLexiconReferences } from './lexiconRefs';

export { spokenBookName, spokenReference } from './spoken';

export type { CanonRange } from './osis';
export { osisRange, parseOsisRange } from './osis';

export type {
  CanonBounds,
  VersificationData,
  VersificationOptions,
  VersificationRow,
} from './versification';
export { IDENTITY_RELATION, Versification } from './versification';

export type { RenumberOptions, RenumberResult, RenumberStatus } from './renumber';
export { renumberRange } from './renumber';


// Die Kommandozeile (`./cli`, liest Dateien über `node:fs`) gehört bewusst nicht zu diesem
// Einstieg: Metro bündelt für die App `src/index.ts` (Feld `react-native`), und die
// React-Native-Laufzeit kennt keine Node-Module. Aufruf über `bin/bibleref.js`
// (`dist/cli.js`), in Tests über `../src/cli`. `test/entry.test.ts` hält den Einstieg frei
// von Node-Modulen.
