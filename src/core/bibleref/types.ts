/**
 * Gemeinsame Typen des Pakets. Alle Zählungen folgen der Kanon-ID nach
 * KJV-Tradition (Plan §3.2); abweichende Zählungen laufen über `Versification`.
 */

/** Unterstützte Sprachen für Alias-Tabellen, Parser und Ausgabe. */
export type Lang = 'de' | 'en';

/** Languages of displayed references (`formatReference`, `bookAbbr`, `bookName`): Polish has own book forms. */
export type DisplayLang = Lang | 'pl';

/** Testament eines Buches. */
export type Testament = 'AT' | 'NT';

/** Eintrag der Buchtabelle (Bücher 1-66 in protestantischer Reihenfolge). */
export interface BookEntry {
  /** Buchnummer 1-66. */
  readonly id: number;
  /** OSIS-Kennung (Gen, Exod, ... Rev). */
  readonly osis: string;
  /** Altes oder Neues Testament. */
  readonly testament: Testament;
  /** Kapitelzahl nach KJV-Tradition. */
  readonly chapterCount: number;
  /** Deutscher Vollname. */
  readonly nameDe: string;
  /** Englischer Vollname. */
  readonly nameEn: string;
  /** Deutsche Kurzform nach Luther-Konvention (Vorbild-App). */
  readonly abbrDe: string;
  /** Englische Kurzform (Vorbild-App). */
  readonly abbrEn: string;
}

/** Lokale (versionsbezogene) Versreferenz oder Kanon-Referenz. */
export interface VerseRef {
  /** Buchnummer 1-66. */
  book: number;
  /** Kapitel (>= 0). */
  chapter: number;
  /** Vers (>= 0; 0 steht für Überschriften ohne KJV-Entsprechung). */
  verse: number;
}

/** Art einer erkannten Stellenangabe. */
export type RefKind = 'verse' | 'range' | 'chapter' | 'chapter-range';

/**
 * Eine im Text erkannte Bibelstelle.
 * `start`/`end` sind Zeichenpositionen im **Eingabetext** von `parseReferences`.
 */
export interface Ref {
  /** Rohtext der Stelle, exakt `text.slice(start, end)`. */
  raw: string;
  /** Erste Zeichenposition im Eingabetext (einschließlich). */
  start: number;
  /** Zeichenposition hinter der Stelle (ausschließlich). */
  end: number;
  /** Buchnummer 1-66. */
  book: number;
  /** Erstes Kapitel der Stelle. */
  chapter: number;
  /** Erster Vers, falls angegeben. */
  verseFrom?: number;
  /** Letzter Vers eines Bereichs, falls angegeben. */
  verseTo?: number;
  /** Letztes Kapitel eines Bereichs, falls angegeben. */
  chapterTo?: number;
  /** Kanon-ID des Bereichsanfangs. */
  canonFrom: number;
  /** Kanon-ID des Bereichsendes (bei Einzelversen gleich `canonFrom`). */
  canonTo: number;
  /** Art der Stelle. */
  kind: RefKind;
  /** Konfidenz 0-1; die App zeigt nur Stellen ab 0,9 (Plan §5.5). */
  confidence: number;
  /** Maschinenlesbare Hinweise, siehe docs/bibleref.md. */
  notes?: string[];
}

/** Optionen für `parseReferences`. */
export interface ParseOptions {
  /** Sprache der Alias-Tabelle und der Trennzeichenkonvention. */
  lang: Lang;
  /** Der Textabschnitt ist kursiv gesetzt (starkes Signal, Plan §5.5). */
  italic?: boolean;
  /** Untergrenze, ab der eine Stelle zurückgegeben wird (Standard 0,2). */
  minConfidence?: number;
  /**
   * Zusätzlich die Buchabkürzungen der Randanmerkungen von 1630 (`ALIASES_DE1630`:
   * „Luc.", „Esa.", „3 Reg." …), nur mit `lang: 'de'`. Ohne diese Option bleibt der
   * Parser unverändert.
   */
  historic?: boolean;
  /**
   * Versmarken (ADR 0015, Nachtrag 3; `docs/bibleref.md` §4.7): „1 Pet. 1. v. 1", „Joh. 3 v. 16",
   * „Gal. 2, Vers 3.4", „Jud. Vers 4", lateinisch „Joh. c. 1 v. 2" werden Verse der Stelle;
   * alleinstehende „V. 5", „verse 5", „vv. 2–4" übernehmen Buch und Kapitel der letzten Stelle
   * **desselben Textes** (ein Aufruf = ein Block bzw. eine Fußnote). Ohne die Option bleibt der
   * Parser unverändert.
   */
  verseMarkers?: boolean;
}

/** Optionen für `parseQuery`. */
export interface QueryOptions {
  /**
   * Kapitel gegen die Kapitelzahl der KJV prüfen (Standard `true`). `false` liest die Nummern in
   * der Zählung einer anderen Ausgabe (Luther 1912 hat Joel 4); nur die Kodierung begrenzt dann
   * die Kapitelnummer.
   */
  checkChapterCount?: boolean;
  /**
   * Eine vollständige Stelle (Buch und Kapitel, gegebenenfalls Vers) am Anfang der Eingabe auch dann
   * liefern, wenn weitere Wörter oder Zahlen folgen („Joh 3,16 Liebe"); der Vermerk `trailing-text`
   * zeigt das an, `raw` und `end` umfassen nur die Stelle. Ein bloßer Buchname mit weiteren Wörtern
   * bleibt `null` (Standard `false`: nur die ganze Eingabe ist eine Stelle).
   */
  allowTrailingText?: boolean;
}

/** Ausgabestil von `formatReference`. */
export type FormatStyle = 'short' | 'long';
