/**
 * Bibelstellen im Lexikontext (Plan §20.7.3 Nr. 2, ADR 0057 Nr. 6).
 *
 * Die Bedeutungen des Lexikons (`strong.def_en`, `def_de`, `strong_pl.def_pl` in `bible.db`) nennen ihre Belege
 * in einer festen, knappen Form der STEPBible-Lexika: Buchkürzel mit Punkt und Kapitel:Vers („Mat.10:11“,
 * „1Co.4:6“), in den hebräischen Einträgen auch Kapitel.Vers („1Ki.14.31“), dazu Folgestellen ohne Buch
 * („Mat.8:32 15:21 24:1“, „Luk.7:25, 26“), Bereiche („Gal.1:17-18“) und bei griechischen Einträgen (Abbott-Smith)
 * Psalmen mit doppelter Zählung („Psa.40 (41):13“, die Klammer ist die hebräische und englische Zählung). Seltener
 * stehen englische oder deutsche Kürzel mit Leerzeichen („Mt 2:1 6:5 13:19“, „Joh 3:21 Ro 1:12“, „Joh 3,16“).
 *
 * Dieser Parser ist bewusst eigen und streng, anders als `parseReferences` für Fließtext: Ein Treffer braucht
 * immer Buch, Kapitel und Vers (eine bloße Kapitelzahl wie „III Jn 10“ bleibt Text), das Kürzel beginnt groß, und
 * jede Stelle wird gegen die Verszahlen der KJV geprüft. Was nicht passt, bleibt Text: „u. a.“, „ua.“, „uva.“,
 * „al.“, „ff.“ und alles Übrige. Bücher außerhalb des 66er-Kanons (Sir., Wis., 1Ma. …) werden erkannt, damit ihre
 * Folgestellen nicht dem Buch davor zugeschlagen werden, aber nicht verlinkt.
 *
 * Septuaginta-Zählung der Königebücher (`kingdoms: 'lxx'`): Abbott-Smith zählt „1Ki“ bis „4Ki“ nach der
 * Septuaginta (1 Kön = 1 Sam … 4 Kön = 2 Kön; „1Ki.21:1“ zu Abjathar ist 1 Sam 21,1). Die griechischen Einträge
 * rufen den Parser deshalb mit dieser Option auf; „3Ki“ und „4Ki“ gibt es nur in dieser Zählung.
 *
 * Ohne Abhängigkeit von React Native; läuft unverändert unter Node, Jest und in der App.
 */
import type { AliasEntry } from './alias-types';
import { ALIASES_DE, RISKY_ALIASES_DE } from './aliases.de';
import { ALIASES_EN, RISKY_ALIASES_EN } from './aliases.en';
import { chapterCount } from './books';
import { canonId } from './canon';
import { kjvVerseCount } from './kjvVerseCounts';
import { foldForLookup } from './normalize';
import type { Lang } from './types';

/** Eine erkannte Stelle; `start`/`end` sind Zeichenpositionen im Eingabetext, `end` exklusiv. */
export interface LexiconRef {
  /** Rohtext der Stelle, genau `text.slice(start, end)`; bei Folgestellen nur die Zahlen („26“, „15:21“). */
  raw: string;
  start: number;
  end: number;
  /** Buch 1–66 in KJV-Zählung. */
  book: number;
  chapter: number;
  verse: number;
  /** Ende eines Bereichs (Kapitel und Vers), sonst gleich dem Anfang. */
  chapterTo: number;
  verseTo: number;
  canonFrom: number;
  canonTo: number;
}

export interface LexiconRefOptions {
  /**
   * Sprachen der Kürzel mit Leerzeichen („Mt 2:1“, „Joh 3,16“). Standard beide; die Kürzel der STEPBible-Lexika
   * mit Punkt gelten immer. Mit `de` gilt auch das Komma als Trenner von Kapitel und Vers.
   */
  langs?: readonly Lang[];
  /** Zählung von „1Ki“ und „2Ki“: `lxx` = 1 und 2 Samuel (Abbott-Smith), `hebrew` = 1 und 2 Könige (Standard). */
  kingdoms?: 'lxx' | 'hebrew';
}

/** Kürzel der STEPBible-Lexika (Groß- und Kleinschreibung wie in der Quelle); „Eze“, „Joh“, „1Jo“, „1Cor“ kommen vor. */
const STEP_BOOKS: Readonly<Record<string, number>> = Object.freeze({
  Gen: 1, Exo: 2, Lev: 3, Num: 4, Deu: 5, Jos: 6, Jdg: 7, Rut: 8, '1Sa': 9, '2Sa': 10, '1Ki': 11, '2Ki': 12,
  '3Ki': 11, '4Ki': 12, '1Ch': 13, '2Ch': 14, Ezr: 15, Neh: 16, Est: 17, Job: 18, Psa: 19, Pro: 20, Ecc: 21,
  Sng: 22, Isa: 23, Jer: 24, Lam: 25, Ezk: 26, Eze: 26, Dan: 27, Hos: 28, Jol: 29, Amo: 30, Oba: 31, Jon: 32,
  Mic: 33, Nam: 34, Hab: 35, Zep: 36, Hag: 37, Zec: 38, Mal: 39,
  Mat: 40, Mrk: 41, Luk: 42, Jhn: 43, Joh: 43, Act: 44, Rom: 45, '1Co': 46, '1Cor': 46, '2Co': 47, '2Cor': 47,
  Gal: 48, Eph: 49, Php: 50, Col: 51, '1Th': 52, '2Th': 53, '1Ti': 54, '2Ti': 55, Tit: 56, Phm: 57, Heb: 58,
  Jas: 59, '1Pe': 60, '2Pe': 61, '1Jn': 62, '1Jo': 62, '2Jn': 63, '2Jo': 63, '3Jn': 64, '3Jo': 64, Jud: 65,
  Rev: 66,
});

/** Septuaginta-Zählung der Königebücher (Abbott-Smith): 1Ki/2Ki sind 1 und 2 Samuel. */
const LXX_KINGDOMS: Readonly<Record<string, number>> = Object.freeze({ '1Ki': 9, '2Ki': 10 });

/**
 * Bücher außerhalb des 66er-Kanons in den Lexika (Septuaginta, Apokryphen): erkannt, nie verlinkt. Ihre
 * Folgestellen („2Ma.4:47 13:4“) gehören zu ihnen und nicht zum Buch davor.
 */
const NON_CANONICAL: ReadonlySet<string> = new Set([
  'Sir', 'Wis', 'Tob', 'Jdth', 'Jdt', 'Bar', 'Sus', 'Su', 'Bel', 'Man', 'Odes', 'Ode', 'Sol', 'Ps Sol',
  '1Ma', '2Ma', '3Ma', '4Ma', '1Mac', '2Mac', '3Mac', '4Mac', '1Mach', '2Mach', '3Mach', '4Mach', '1Mch', '2Mch',
  '1Es', '2Es', '1Esd', '2Esd', 'Mac',
  // Abbott-Smith schreibt 1. und 2. Esra (Septuaginta) „I Est.4:10“, „II Est.7:6“; ohne diese Schlüssel läse der
  // Parser den Rest „Est.4:10“ als Ester.
  '1Est', '2Est',
]);

const ROMAN: Readonly<Record<string, number>> = Object.freeze({ I: 1, II: 2, III: 3, IV: 4 });

/**
 * Kopf einer Stelle: Ordinalzahl (Ziffer, angehängt oder mit Leerzeichen, deutsch auch mit Punkt „1. Könige“;
 * römisch mit Leerzeichen), Kürzel, Punkt oder Leerzeichen, Kapitel, wahlweise hebräische Zählung in Klammern,
 * Trenner, Vers. Gruppen: 1 Ziffer, 2 römisch, 3 Kürzel, 4 Punkt, 5 Kapitel, 6 Kapitel in Klammern, 7 Trenner,
 * 8 Vers.
 */
const HEAD_SOURCE = String.raw`(?<![\p{L}\p{N}])(?:([1-4])(?:\.?\s)?|(IV|I{1,3})\s)?(\p{Lu}\p{Ll}{1,11})(?:(\.)\s?|\s)(\d{1,3})(?:\s?\((\d{1,3})\))?([:.,])(\d{1,3})`;
const HEAD = new RegExp(HEAD_SOURCE, 'gu');
const HEAD_AT = new RegExp(HEAD_SOURCE, 'uy');
/** Bereich hinter einem Vers: „-18“, „–18“ oder „-2:3“. Gruppen: 1 Zahl, 2 Vers nach Doppelpunkt. */
const RANGE_AT = /[-–](\d{1,3})(?::(\d{1,3}))?(?!\d)/uy;
/**
 * Folgestelle ohne Buch: Trenner (Komma und/oder Leerraum), Zahl, wahlweise Klammerzählung und Kapitel:Vers.
 * Gruppen: 1 Trenner davor, 2 Zahl, 3 Kapitel in Klammern, 4 Trenner Kapitel/Vers, 5 Vers.
 */
const FOLLOW_AT = /(,\s*|\s+)(\d{1,3})(?:\s?\((\d{1,3})\))?(?:([:.])(\d{1,3}))?(?![\p{L}\d])/uy;

interface AliasTable {
  readonly byFold: ReadonlyMap<string, AliasEntry>;
}

const aliasCache = new Map<string, AliasTable>();

/** Kürzeltabelle der Sprachen, ohne die riskanten Kürzel (Wörter wie „am“, „da“, „is“). */
function aliasTable(langs: readonly Lang[]): AliasTable {
  const key = [...langs].sort().join(',');
  const cached = aliasCache.get(key);
  if (cached !== undefined) {
    return cached;
  }
  const byFold = new Map<string, AliasEntry>();
  const add = (aliases: readonly AliasEntry[], risky: readonly string[]) => {
    const skip = new Set(risky.map(foldForLookup));
    for (const alias of aliases) {
      const folded = foldForLookup(alias.stem);
      if (skip.has(folded) || byFold.has(folded)) {
        continue;
      }
      byFold.set(folded, alias);
    }
  };
  if (langs.includes('en')) {
    add(ALIASES_EN, RISKY_ALIASES_EN);
  }
  if (langs.includes('de')) {
    add(ALIASES_DE, RISKY_ALIASES_DE);
  }
  const table = { byFold };
  aliasCache.set(key, table);
  return table;
}

/** Buch eines Kopfs: Nummer, `null` außerhalb des Kanons, `undefined` ohne Treffer (dann ist es kein Kopf). */
interface BookHit {
  book: number | null;
  /** Kürzel mit Folge von Ordinalbüchern („Jn“ zu 1–3 Joh), für die Übernahme der Ordinalzahl der Stelle davor. */
  ordinals: readonly number[];
}

function resolveBook(
  ordinal: number | null,
  stem: string,
  table: AliasTable,
  kingdoms: 'lxx' | 'hebrew'
): BookHit | undefined {
  const key = `${ordinal ?? ''}${stem}`;
  if (NON_CANONICAL.has(key)) {
    return { book: null, ordinals: [] };
  }
  if (kingdoms === 'lxx' && LXX_KINGDOMS[key] !== undefined) {
    return { book: LXX_KINGDOMS[key] ?? null, ordinals: [] };
  }
  const step = STEP_BOOKS[key];
  if (step !== undefined) {
    return { book: step, ordinals: [] };
  }
  const alias = table.byFold.get(foldForLookup(stem));
  if (alias === undefined) {
    return undefined;
  }
  const ordinals = Object.values(alias.ordinals ?? {});
  if (ordinal === null) {
    return alias.plain === undefined ? undefined : { book: alias.plain, ordinals };
  }
  const book = alias.ordinals?.[ordinal];
  return book === undefined ? undefined : { book, ordinals: [] };
}

/**
 * Wo die Suche nach einem verworfenen Kopf weitergeht. Eine römische oder direkt angehängte Ordinalzahl („I Est“,
 * „1Est“) gehört sicher zum Kürzel: weiter hinter dem Kürzel, sonst läse der Parser den Rest („Est.4:10“) als Buch
 * ohne Ordinalzahl. Eine Ziffer mit Leerzeichen oder Punkt kann auch ein Vers davor oder eine Gliederungsnummer
 * sein („Mrk.3:3, 4 Mrk.3:5“, „(1. Mat.1:21“): weiter beim nächsten Zeichen.
 */
function resumeAfterRejectedHead(match: RegExpExecArray): number {
  const stemStart = match[0].search(/\p{Lu}\p{Ll}/u);
  const certainOrdinal = match[2] !== undefined || (match[1] !== undefined && stemStart === 1);
  return match.index + (certainOrdinal ? stemStart + (match[3]?.length ?? 1) : 1);
}

/** Gibt es diesen Vers in der KJV-Zählung? */
function verseExists(book: number, chapter: number, verse: number): boolean {
  if (chapter < 1 || chapter > chapterCount(book) || verse < 1) {
    return false;
  }
  const count = kjvVerseCount(book, chapter);
  return count !== undefined && verse <= count;
}

/** Stelle mit Bereich; null, wenn Anfang oder Ende nicht in der KJV stehen oder das Ende vor dem Anfang liegt. */
function makeRef(
  text: string,
  start: number,
  end: number,
  book: number,
  chapter: number,
  verse: number,
  chapterTo: number,
  verseTo: number
): LexiconRef | null {
  if (!verseExists(book, chapter, verse) || !verseExists(book, chapterTo, verseTo)) {
    return null;
  }
  const canonFrom = canonId({ book, chapter, verse });
  const canonTo = canonId({ book, chapter: chapterTo, verse: verseTo });
  if (canonTo < canonFrom) {
    return null;
  }
  return { raw: text.slice(start, end), start, end, book, chapter, verse, chapterTo, verseTo, canonFrom, canonTo };
}

/** Liest einen Bereich ab `position` („-18“, „-2:3“); null ohne. */
function readRange(text: string, position: number, chapter: number): { chapterTo: number; verseTo: number; end: number } | null {
  RANGE_AT.lastIndex = position;
  const match = RANGE_AT.exec(text);
  if (match === null) {
    return null;
  }
  const first = Number(match[1]);
  if (match[2] !== undefined) {
    return { chapterTo: first, verseTo: Number(match[2]), end: RANGE_AT.lastIndex };
  }
  return { chapterTo: chapter, verseTo: first, end: RANGE_AT.lastIndex };
}

/**
 * Alle Stellen im Lexikontext, in Textfolge und ohne Überlappung. Folgestellen ohne Buch („26“, „15:21“) stehen
 * als eigene Stellen mit dem Buch (und bei bloßem Vers dem Kapitel) der Stelle davor.
 */
export function parseLexiconReferences(text: string, options: LexiconRefOptions = {}): LexiconRef[] {
  const langs = options.langs ?? ['en', 'de'];
  const kingdoms = options.kingdoms ?? 'hebrew';
  const table = aliasTable(langs);
  const commaSeparator = langs.includes('de');
  const refs: LexiconRef[] = [];
  /** Letzte verlinkte Stelle und wo sie endet: für die Ordinalzahl von „Jn“ hinter „1Jn.1:10“. */
  let previous: LexiconRef | null = null;

  HEAD.lastIndex = 0;
  for (let match = HEAD.exec(text); match !== null; match = HEAD.exec(text)) {
    const start = match.index;
    const ordinal = match[1] !== undefined ? Number(match[1]) : match[2] !== undefined ? (ROMAN[match[2]] ?? null) : null;
    const stem = match[3] ?? '';
    const dotted = match[4] !== undefined;
    const separator = match[7] ?? ':';
    // Kapitel.Vers nur in der Punktform der Lexika („1Ki.14.31“), das Komma nur mit deutschen Kürzeln.
    if ((separator === '.' && !dotted) || (separator === ',' && !commaSeparator)) {
      HEAD.lastIndex = resumeAfterRejectedHead(match);
      continue;
    }
    const hit = resolveBook(ordinal, stem, table, kingdoms);
    if (hit === undefined) {
      HEAD.lastIndex = resumeAfterRejectedHead(match);
      continue;
    }
    // „1Jn.1:10 Jn 2:1“: ein Kürzel ohne Ordinalzahl direkt hinter einer Stelle seines Ordinalbuchs gehört zu ihm.
    let book = hit.book;
    if (
      book !== null &&
      ordinal === null &&
      previous !== null &&
      hit.ordinals.includes(previous.book) &&
      /^[\s,;]*$/u.test(text.slice(previous.end, start))
    ) {
      book = previous.book;
    }
    let chapter = Number(match[6] ?? match[5]);
    let verse = Number(match[8]);
    let end = start + match[0].length;
    const range = readRange(text, end, chapter);
    let chapterTo = chapter;
    let verseTo = verse;
    if (range !== null) {
      chapterTo = range.chapterTo;
      verseTo = range.verseTo;
      end = range.end;
    }
    let current: LexiconRef | null =
      book === null ? null : makeRef(text, start, end, book, chapter, verse, chapterTo, verseTo);
    if (current !== null) {
      refs.push(current);
      previous = current;
    } else if (book !== null) {
      // Ungültige Stelle (Vers fehlt in der KJV): kein Link und keine Folgestellen.
      HEAD.lastIndex = end;
      continue;
    }

    // Folgestellen ohne Buch, solange sie passen.
    for (;;) {
      FOLLOW_AT.lastIndex = end;
      const follow = FOLLOW_AT.exec(text);
      if (follow === null) {
        break;
      }
      const numberStart = end + (follow[1]?.length ?? 0);
      // Beginnt dort eine neue Stelle mit Buch („1Co.4:6“, „1 Kings 2:3“), ist die Zahl ihre Ordinalzahl. Gibt es
      // das Buch mit dieser Ordinalzahl nicht („3, 4 Mrk.3:5“), ist die Zahl ein Vers.
      HEAD_AT.lastIndex = numberStart;
      const nextHead = HEAD_AT.exec(text);
      if (nextHead !== null && nextHead[1] !== undefined && resolveBook(Number(nextHead[1]), nextHead[3] ?? '', table, kingdoms) !== undefined) {
        break;
      }
      const followEnd = FOLLOW_AT.lastIndex;
      if (follow[4] !== undefined) {
        if (follow[4] === '.' && !dotted) {
          break;
        }
        chapter = Number(follow[3] ?? follow[2]);
        verse = Number(follow[5]);
      } else {
        if (follow[3] !== undefined) {
          break;
        }
        verse = Number(follow[2]);
      }
      let followTo = followEnd;
      const followRange = readRange(text, followEnd, chapter);
      chapterTo = followRange?.chapterTo ?? chapter;
      verseTo = followRange?.verseTo ?? verse;
      followTo = followRange?.end ?? followEnd;
      if (book === null) {
        // Außerhalb des Kanons: Folgestellen verschlucken, nichts verlinken.
        end = followTo;
        continue;
      }
      current = makeRef(text, numberStart, followTo, book, chapter, verse, chapterTo, verseTo);
      if (current === null) {
        break;
      }
      refs.push(current);
      previous = current;
      end = followTo;
    }
    HEAD.lastIndex = Math.max(end, start + 1);
  }
  return refs;
}
