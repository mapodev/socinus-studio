/**
 * Umrechnung einer Stellenangabe aus der Zählung, in der ein Werk zitiert, in die Kanon-ID
 * (KJV-Zählung, Plan §3.2). Nachtrag „Zählung der Werkverweise" zu ADR 0015.
 *
 * Der Parser liest die Zahlen, wie sie dastehen, und kodiert sie wie eine Kanon-ID
 * (`buch*1_000_000 + kapitel*1_000 + vers`). Zitiert ein Werk etwa die Psalmen nach Luther
 * (Überschrift = Vers 1), meint „Ps 51,7" die KJV-Stelle 51,5. `renumberRange` rechnet solche
 * Zahlen über eine Versifikationstabelle (`Versification`, z. B. `LUT1912.json` der Pipeline)
 * in Kanon-IDs um.
 *
 * Regeln:
 * - Anfang einer Stelle: die kleinste Kanon-ID des lokalen Verses, Überschriften (Vers 0) nur,
 *   wenn der Vers nichts anderes enthält. Luther Ps 23,1 (= KJV 23,0 und 23,1) beginnt also bei
 *   KJV 23,1, wie `verse.canon_id` in `bible.db` (ADR 0005, Nachtrag); Luther Ps 3,1 ist nur die
 *   Überschrift und bleibt KJV 3,0.
 * - Ende einer Stelle: die größte Kanon-ID des lokalen Verses.
 * - Vers 0 am Anfang heißt „Kapitelanfang", Vers 999 am Ende „Kapitelende" (so kodiert der
 *   Parser Kapitelangaben und „Röm 8–9,5"); gemeint ist das ganze lokale Kapitel.
 * - Eine Kapitelangabe bleibt eine Kapitelangabe (`…000`–`…999`), wenn das lokale Kapitel genau
 *   ganze Kanon-Kapitel abdeckt (Luther Joel 4 = KJV Joel 3, Luther Mal 3 = KJV Mal 3–4); sonst
 *   wird sie zum Versbereich (Luther Joel 3 = KJV Joel 2,28–32).
 * - Gibt es den Anfangs- oder Endvers in der Zählung nicht, bleibt die Stelle unverändert
 *   (`missing`); liegt das Ende danach vor dem Anfang, ebenso (`ambiguous`). Beides entscheidet der
 *   Aufrufer (Konfidenz, Bericht), nie diese Funktion.
 */
import { CHAPTER_FACTOR, MAX_VERSE_SLOT, canonId, fromCanonId } from './canon';
import type { VerseRef } from './types';
import type { Versification } from './versification';

/** Ergebnis einer Umrechnung. */
export type RenumberStatus =
  /** Nichts zu tun: Buch nicht betroffen, oder die Zählung ergibt dieselben Kanon-IDs. */
  | 'unchanged'
  /** Umgerechnet, `canonFrom`/`canonTo` sind neu. */
  | 'converted'
  /** Anfangs- oder Endvers gibt es in der Zählung nicht; die Stelle bleibt wie geschrieben. */
  | 'missing'
  /** Die Umrechnung ergibt keinen gültigen Bereich; die Stelle bleibt wie geschrieben. */
  | 'ambiguous';

export interface RenumberResult {
  canonFrom: number;
  canonTo: number;
  status: RenumberStatus;
  /** Begründung bei `missing` und `ambiguous`. */
  reason?: string;
}

export interface RenumberOptions {
  /**
   * Nur Stellen in diesen Büchern umrechnen (etwa nur die Psalmen, Buch 19); alle anderen bleiben
   * unverändert. Ohne Angabe gilt die Tabelle für jedes Buch, das sie abdeckt.
   */
  books?: readonly number[];
}

function isTitle(canon: number): boolean {
  return canon % CHAPTER_FACTOR === 0;
}

function chapterOf(canon: number): number {
  return fromCanonId(canon).chapter;
}

function describe(ref: VerseRef): string {
  return `${ref.chapter},${ref.verse}`;
}

/** Erste Kanon-ID am Anfang einer Stelle; `undefined`, wenn es den Vers nicht gibt. */
function startCanon(source: Versification, ref: VerseRef): number | undefined {
  if (ref.verse === 0 && !source.has(ref)) {
    return source.localChapterRange(ref.book, ref.chapter)?.from;
  }
  const canons = source.toCanonAll(ref);
  const numbered = canons.filter((canon) => !isTitle(canon));
  return (numbered.length > 0 ? numbered : canons)[0];
}

/** Letzte Kanon-ID am Ende einer Stelle; `undefined`, wenn es den Vers nicht gibt. */
function endCanon(source: Versification, ref: VerseRef): number | undefined {
  if (ref.verse === MAX_VERSE_SLOT) {
    return source.localChapterRange(ref.book, ref.chapter)?.to;
  }
  const canons = source.toCanonAll(ref);
  return canons[canons.length - 1];
}

/**
 * Rechnet eine Stelle (`canonFrom`–`canonTo` in der Zählung des Werks, kodiert wie Kanon-IDs) in
 * Kanon-IDs der KJV-Zählung um. Die Tabelle `source` muss die betroffenen Bücher vollständig
 * enthalten, wie `LUT1912.json` (jede KJV-Stelle hat eine Zeile, ADR 0005).
 */
export function renumberRange(
  canonFrom: number,
  canonTo: number,
  source: Versification,
  options: RenumberOptions = {},
): RenumberResult {
  const from = fromCanonId(canonFrom);
  const to = fromCanonId(canonTo);
  const keep = (status: RenumberStatus, reason?: string): RenumberResult =>
    reason === undefined ? { canonFrom, canonTo, status } : { canonFrom, canonTo, status, reason };

  if (options.books !== undefined && !options.books.includes(from.book)) {
    return keep('unchanged');
  }
  if (from.book !== to.book) {
    return keep('ambiguous', 'Stelle über zwei Bücher');
  }
  if (!source.coversBook(from.book)) {
    return keep('unchanged');
  }

  const lo = startCanon(source, from);
  if (lo === undefined) {
    return keep('missing', `${describe(from)} gibt es in ${source.version} nicht`);
  }
  const hi = endCanon(source, to);
  if (hi === undefined) {
    return keep('missing', `${describe(to)} gibt es in ${source.version} nicht`);
  }
  if (lo > hi) {
    return keep('ambiguous', `${describe(from)}–${describe(to)} ergibt einen umgekehrten Bereich`);
  }

  let outFrom = lo;
  let outTo = hi;
  const chapterShaped = from.verse === 0 && to.verse === MAX_VERSE_SLOT;
  if (chapterShaped) {
    const first = source.canonChapterRange(from.book, chapterOf(lo));
    const last = source.canonChapterRange(from.book, chapterOf(hi));
    if (first !== undefined && last !== undefined && first.from === lo && last.to === hi) {
      outFrom = canonId({ book: from.book, chapter: chapterOf(lo), verse: 0 });
      outTo = canonId({ book: from.book, chapter: chapterOf(hi), verse: MAX_VERSE_SLOT });
    }
  }

  if (outFrom === canonFrom && outTo === canonTo) {
    return keep('unchanged');
  }
  return { canonFrom: outFrom, canonTo: outTo, status: 'converted' };
}
