/**
 * Versifikation: Zuordnung zwischen der lokalen Zählung einer Bibelausgabe
 * (Luther 1912, TAHOT, TAGNT …) und der Kanon-ID nach KJV-Tradition
 * (Plan §3.2, §5.1). Die Tabellen erzeugt die Pipeline aus TVTMS.
 *
 * JSON-Format (genau dieses Format schreibt die Pipeline):
 * ```json
 * {
 *   "version": "LUT1912",
 *   "rows": [
 *     { "lb": 19, "lc": 3, "lv": 1, "canon": 19003000, "relation": "1:1" }
 *   ]
 * }
 * ```
 * `lb`/`lc`/`lv` sind lokales Buch, Kapitel und Vers, `canon` die Kanon-ID.
 * Vers 0 steht für Überschriften ohne Entsprechung in der KJV-Zählung.
 */
import { getBook } from './books';
import { canonId, fromCanonId } from './canon';
import type { VerseRef } from './types';

/** Eine Zeile der Versifikationstabelle. */
export interface VersificationRow {
  /** Lokales Buch 1-66. */
  lb: number;
  /** Lokales Kapitel. */
  lc: number;
  /** Lokaler Vers (0 für Überschriften). */
  lv: number;
  /** Kanon-ID nach KJV-Tradition. */
  canon: number;
  /** Art der Zuordnung, z. B. „1:1", „1:n", „n:1". */
  relation: string;
}

/** Inhalt einer Versifikationsdatei. */
export interface VersificationData {
  /** Kürzel der Ausgabe, z. B. „LUT1912". */
  version: string;
  /** Zeilen der Tabelle. */
  rows: VersificationRow[];
}

/** Optionen beim Laden einer Tabelle. */
export interface VersificationOptions {
  /**
   * Verhalten für Bücher ohne Zeilen in der Tabelle:
   * `'identity'` (Standard) bildet lokal = Kanon ab, `'none'` liefert nichts.
   */
  fallback?: 'identity' | 'none';
}

/** Standardbeziehung, wenn die Tabelle nichts anderes sagt. */
export const IDENTITY_RELATION = '1:1';

/** Kleinste und größte Kanon-ID eines Kapitels. */
export interface CanonBounds {
  from: number;
  to: number;
}

function localKey(ref: VerseRef): number {
  return ref.book * 1_000_000 + ref.chapter * 1_000 + ref.verse;
}

function chapterKey(book: number, chapter: number): number {
  return book * 1_000 + chapter;
}

function widen(bounds: Map<number, CanonBounds>, key: number, canon: number): void {
  const current = bounds.get(key);
  if (current === undefined) {
    bounds.set(key, { from: canon, to: canon });
    return;
  }
  if (canon < current.from) current.from = canon;
  if (canon > current.to) current.to = canon;
}

function assertRow(row: VersificationRow, position: number): void {
  const fields: Array<[string, number]> = [
    ['lb', row.lb],
    ['lc', row.lc],
    ['lv', row.lv],
    ['canon', row.canon],
  ];
  for (const [name, value] of fields) {
    if (!Number.isInteger(value) || value < 0) {
      throw new TypeError(
        `Versifikation: Zeile ${position} hat ungültiges Feld ${name}: ${String(value)}`,
      );
    }
  }
  if (getBook(row.lb) === undefined) {
    throw new RangeError(`Versifikation: Zeile ${position} nennt unbekanntes Buch ${row.lb}`);
  }
  if (typeof row.relation !== 'string' || row.relation === '') {
    throw new TypeError(`Versifikation: Zeile ${position} hat keine relation`);
  }
}

/**
 * Zuordnung lokaler Verse zur Kanon-ID.
 * Ohne passende Zeile gilt die identische Zuordnung (Standard).
 */
export class Versification {
  private readonly toCanonMap = new Map<number, VersificationRow>();

  /** Alle Kanon-IDs je lokalem Vers (1:n), aufsteigend. */
  private readonly toCanonAllMap = new Map<number, number[]>();

  private readonly fromCanonMap = new Map<number, VerseRef[]>();

  /** Kleinste und größte Kanon-ID je lokalem Kapitel (Schlüssel `buch*1000 + kapitel`). */
  private readonly localChapterBounds = new Map<number, CanonBounds>();

  /** Kleinste und größte Kanon-ID je Kapitel der Kanon-Zählung, soweit die Tabelle sie nennt. */
  private readonly canonChapterBounds = new Map<number, CanonBounds>();

  private readonly coveredBooks = new Set<number>();

  private readonly fallback: 'identity' | 'none';

  /** Kürzel der Ausgabe. */
  public readonly version: string;

  public constructor(data: VersificationData, options: VersificationOptions = {}) {
    if (typeof data.version !== 'string' || data.version === '') {
      throw new TypeError('Versifikation: Feld „version" fehlt');
    }
    if (!Array.isArray(data.rows)) {
      throw new TypeError('Versifikation: Feld „rows" fehlt oder ist kein Array');
    }
    this.version = data.version;
    this.fallback = options.fallback ?? 'identity';

    for (let i = 0; i < data.rows.length; i += 1) {
      const row = data.rows[i];
      if (row === undefined) {
        continue;
      }
      assertRow(row, i);
      const local: VerseRef = { book: row.lb, chapter: row.lc, verse: row.lv };
      this.toCanonMap.set(localKey(local), row);
      const all = this.toCanonAllMap.get(localKey(local));
      if (all === undefined) {
        this.toCanonAllMap.set(localKey(local), [row.canon]);
      } else if (!all.includes(row.canon)) {
        all.push(row.canon);
        all.sort((a, b) => a - b);
      }
      widen(this.localChapterBounds, chapterKey(row.lb, row.lc), row.canon);
      widen(this.canonChapterBounds, Math.floor(row.canon / 1_000), row.canon);
      this.coveredBooks.add(row.lb);
      const reverse = this.fromCanonMap.get(row.canon);
      if (reverse === undefined) {
        this.fromCanonMap.set(row.canon, [local]);
      } else {
        reverse.push(local);
      }
    }
  }

  /** Leere Tabelle: lokale Zählung und Kanon-ID sind identisch. */
  public static identity(version = 'IDENTITY'): Versification {
    return new Versification({ version, rows: [] });
  }

  /** Liest eine Tabelle aus JSON-Text oder einem bereits geparsten Objekt. */
  public static fromJSON(
    input: string | VersificationData,
    options: VersificationOptions = {},
  ): Versification {
    const data: VersificationData =
      typeof input === 'string' ? (JSON.parse(input) as VersificationData) : input;
    return new Versification(data, options);
  }

  /** Zahl der geladenen Zeilen. */
  public get size(): number {
    return this.toCanonMap.size;
  }

  /** Enthält die Tabelle eine Zeile für diesen lokalen Vers? */
  public has(local: VerseRef): boolean {
    return this.toCanonMap.has(localKey(local));
  }

  /**
   * Kanon-ID zu einem lokalen Vers.
   * Fehlt die Zeile, gilt für Bücher ohne Tabelleneinträge die identische
   * Zuordnung; sonst wird `undefined` geliefert.
   */
  public toCanon(local: VerseRef): number | undefined {
    const row = this.toCanonMap.get(localKey(local));
    if (row !== undefined) {
      return row.canon;
    }
    if (this.useFallback(local.book)) {
      return canonId(local);
    }
    return undefined;
  }

  /**
   * Lokale Verse zu einer Kanon-ID. Bei n:1-Zuordnungen sind es mehrere,
   * sortiert nach Buch, Kapitel und Vers.
   */
  public fromCanon(canon: number): VerseRef[] {
    const rows = this.fromCanonMap.get(canon);
    if (rows !== undefined) {
      return [...rows].sort((a, b) => localKey(a) - localKey(b));
    }
    const identity = fromCanonId(canon);
    if (this.useFallback(identity.book)) {
      return [identity];
    }
    return [];
  }

  /**
   * Alle Kanon-IDs eines lokalen Verses, aufsteigend. Bei 1:n sind es mehrere (Luther Ps 23,1 =
   * KJV 23,0 und 23,1); `toCanon` nennt dagegen nur eine. Für Bücher ohne Tabellenzeilen gilt die
   * identische Zuordnung, sonst ist die Liste leer, wenn es den Vers in dieser Zählung nicht gibt.
   */
  public toCanonAll(local: VerseRef): number[] {
    const all = this.toCanonAllMap.get(localKey(local));
    if (all !== undefined) {
      return [...all];
    }
    if (this.useFallback(local.book)) {
      return [canonId(local)];
    }
    return [];
  }

  /** Hat die Tabelle Zeilen für dieses Buch (sonst gilt die identische Zuordnung)? */
  public coversBook(book: number): boolean {
    return this.coveredBooks.has(book);
  }

  /** Kleinste und größte Kanon-ID eines lokalen Kapitels; nur für Bücher mit Tabellenzeilen. */
  public localChapterRange(book: number, chapter: number): CanonBounds | undefined {
    const bounds = this.localChapterBounds.get(chapterKey(book, chapter));
    return bounds === undefined ? undefined : { ...bounds };
  }

  /**
   * Kleinste und größte Kanon-ID eines Kapitels der Kanon-Zählung, soweit die Tabelle es nennt.
   * Eine vollständige Tabelle wie Luther 1912 nennt jede KJV-Stelle (ADR 0005), dann sind das die
   * Grenzen des KJV-Kapitels samt Psalmüberschrift (Vers 0).
   */
  public canonChapterRange(book: number, chapter: number): CanonBounds | undefined {
    const bounds = this.canonChapterBounds.get(chapterKey(book, chapter));
    return bounds === undefined ? undefined : { ...bounds };
  }

  /** Art der Zuordnung eines lokalen Verses („1:1", „1:n", „n:1"). */
  public relation(local: VerseRef): string | undefined {
    const row = this.toCanonMap.get(localKey(local));
    if (row !== undefined) {
      return row.relation;
    }
    if (this.useFallback(local.book)) {
      return IDENTITY_RELATION;
    }
    return undefined;
  }

  private useFallback(book: number): boolean {
    return this.fallback === 'identity' && !this.coveredBooks.has(book);
  }
}
