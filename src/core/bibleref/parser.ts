/**
 * Bibelstellen-Parser für Deutsch und Englisch (Plan §5.5).
 *
 * `parseReferences` läuft über Fließtext (Buchblöcke, Fußnoten) und liefert
 * Stellen mit Zeichenbereichen im **Eingabetext** und einer Konfidenz 0-1.
 * `parseQuery` ist die tolerante Variante für das Suchfeld (Plan §3.5).
 *
 * Trennzeichen: Deutsch Kapitel`,`Vers und `.` für Versaufzählungen,
 * Englisch Kapitel`:`Vers und `,` für Versaufzählungen.
 */
import { ALIASES_DE, RISKY_ALIASES_DE } from './aliases.de';
import { ALIASES_DE1630, SUPPRESSED_ALIASES_DE1630, UNRISKY_ALIASES_DE1630 } from './aliases.de1630';
import { ALIASES_EN, RISKY_ALIASES_EN } from './aliases.en';
import type { AliasEntry } from './alias-types';
import { MAX_VERSE_IN_CANON, bookAbbr, chapterCount, getBook } from './books';
import { MAX_VERSE_SLOT, canonId } from './canon';
import { foldForLookup, normalizeWithMap } from './normalize';
// Import cycle by design: `query.ts` uses `parseQuery` only inside functions, never at load time.
import { parseReferenceHits } from './query';
import type { DisplayLang, Lang, ParseOptions, QueryOptions, Ref, RefKind } from './types';

/** Untergrenze, unterhalb derer eine Stelle gar nicht erst gemeldet wird. */
export const DEFAULT_MIN_CONFIDENCE = 0.2;

/** Zeichen im Kanon, das ein ganzes Kapitel abschließt. */
const CHAPTER_END_VERSE = 999;

/** Wie viele zuletzt erkannte Bücher als Kontextfenster dienen. */
const CONTEXT_WINDOW = 3;

interface StemInfo {
  plain?: number;
  ordinals: Map<number, number>;
}

interface AliasIndex {
  regex: RegExp;
  /** Gleiches Muster, aber „sticky": prüft an genau einer Position. */
  sticky: RegExp;
  stems: Map<string, StemInfo>;
  risky: Set<string>;
  /** Versalien-Kürzel aus zwei oder drei Buchstaben sind keine Buchnamen (`isShortAcronym`). */
  acronymGuard: boolean;
}

const ORDINAL_VALUES: ReadonlyMap<string, number> = new Map<string, number>([
  ['1', 1], ['i', 1], ['1st', 1], ['first', 1],
  ['erste', 1], ['erster', 1], ['ersten', 1], ['erstes', 1],
  ['2', 2], ['ii', 2], ['2nd', 2], ['second', 2],
  ['zweite', 2], ['zweiter', 2], ['zweiten', 2], ['zweites', 2],
  ['3', 3], ['iii', 3], ['3rd', 3], ['third', 3],
  ['dritte', 3], ['dritter', 3], ['dritten', 3], ['drittes', 3],
  ['4', 4], ['4th', 4], ['fourth', 4],
  ['vierte', 4], ['vierter', 4], ['vierten', 4], ['viertes', 4],
  ['5', 5], ['5th', 5], ['fifth', 5],
  ['fuenfte', 5], ['fuenfter', 5], ['fuenften', 5], ['fuenftes', 5],
]);

const ORDINAL_PATTERN =
  '1st|2nd|3rd|4th|5th|First|Second|Third|Fourth|Fifth|' +
  'Erste[rns]?|Zweite[rns]?|Dritte[rns]?|Vierte[rns]?|Fünfte[rns]?|' +
  'III|II|I|[1-5]';

/** Kontextsignale, die für eine Bibelstelle sprechen („vgl.", „cf."). */
const CONTEXT_CUE = /(?:^|[\s(\[])(?:vgl|vergleiche|siehe|sieh|cf|cp|see|compare)\.?\s*$/i;

/** Maß-, Zeit- und Monatsangaben direkt hinter einer Zahl sprechen dagegen. */
const UNIT_AFTER = new RegExp(
  '^[\\s.,]{0,3}(?:%|€|(?:' +
    'Jahre|Jahren|Jahr|Jahrhundert|Jahrhunderts|Monate|Monaten|Monat|Wochen|Woche|' +
    'Tage|Tagen|Tag|Stunden|Stunde|Minuten|Minute|Sekunden|Sekunde|Prozent|' +
    'Millionen|Million|Mio|Milliarden|Mrd|Euro|Mark|Taler|Gulden|Pfund|' +
    'Meter|Kilometer|km|cm|mm|kg|Gramm|Grad|Uhr|Seiten|Seite|Auflage|Exemplare|' +
    'mal|Januar|Februar|März|Maerz|April|Mai|Juni|Juli|August|September|Oktober|' +
    'November|Dezember|' +
    'years?|months?|weeks?|days?|hours?|minutes?|seconds?|percent|millions?|' +
    'billions?|dollars?|pounds?|miles?|met(?:er|re)s?|kilomet(?:er|re)s?|pages?|' +
    'times?|January|February|March|May|June|July|October|December' +
    ')(?![\\p{L}]))',
  'iu',
);

/**
 * Versmarken (Option `verseMarkers`, ADR 0015 Nachtrag 3): `v.`, `V.`, `vv.`, `VV.`, `ver.`,
 * `vers.`, `vers`, `Vers`, `Verse`, `Verses`, `verse`, `verses` vor einer Versnummer.
 * Abkürzungen gelten nur mit Punkt („v 5" ist keine Marke), die Wörter mit oder ohne; „vs."
 * und „versus" gehören nicht dazu. Die Nummer muss folgen: „v. Chr.", „v. u. Z.", „v. a."
 * sind keine Marken.
 */
const VERSE_MARKER_SOURCE =
  '(?:(?:verses|Verses|verse|Verse)|(?:vers|Vers)\\.?|(?:vv|VV|ver|Ver|v|V)\\.)[ \\t]{0,2}(?=\\d)';
const VERSE_MARKER_STICKY = new RegExp(VERSE_MARKER_SOURCE, 'y');
/** Alleinstehende Versmarke im Fließtext: nicht Teil eines Worts oder einer Zahl. */
const VERSE_MARKER_FREE = new RegExp(`(?<![\\p{L}\\p{N}])${VERSE_MARKER_SOURCE}`, 'gu');
/** Kapitelmarke zwischen Buch und Kapitel („Joh. c. 1 v. 2", „Ioan. cap. 3. v. 16"). */
const CHAPTER_MARKER_STICKY = /(?:c|cap|Cap|Kap|ch|chap)\.[ \t]{0,2}(?=\d)/y;
/** Aufzählung weiterer Verse hinter einer Versmarke: „V. 18.19", „v. 2. 22", „vv. 2, 22", „V. 6 und 11". */
const MARKED_LIST_SEPARATOR = /(?:[.,][ \t]?|[ \t](?:und|and|et|u\.|&)[ \t])(?=\d)/y;
/**
 * „und", „and" oder „sowie" vor einer weiteren Stelle desselben Buches: „1 Kor 7,7–9 und 7,32–35",
 * „Rom 12:17 and 13:1", englisch auch mit Komma davor („1 Cor. 3:1, and 2:15"). Ob danach wirklich
 * Kapitel und Vers stehen, prüft `startsChapterVerseAt`.
 */
const CHAPTER_VERSE_CONJUNCTION = /,?[ \t]+(?:und|and|sowie)[ \t]+(?=\d)/y;
/** Ein Kapitel ist genannt („im vorhergehenden Kapitel", „chapter 5", „Kap. 4", „Canto 24"). */
const CHAPTER_WORD =
  /(?<![\p{L}])(?:Kap(?:itel[ns]?)?\.?|[Cc]hapters?|[Cc]hap\.|ch\.|[Cc]ap(?:ut|ite|\.)|c\.|Canto)(?![\p{L}])/gu;
/** … und zwar dasselbe: „demselben Kapitel", „desselben 9. Kapitels", „the same ninth chapter". */
const SAME_CHAPTER_BEFORE = /(?:selben|same|eodem|gleichen|diese[ms]?|this)(?:[ \t]+[\p{L}\d.]+)?[ \t]*$/iu;
/** „vv. 3 and 5 of Rom. 4": Die Verse gehören zur folgenden Stelle, nicht zur vorigen. */
const POINTS_FORWARD = /^[ \t,]*(?:of|in|im|des|der|bei|aus|from)[ \t]+(?:(?:the|dem|den|der|des)[ \t]+)?$/iu;

/** Konfidenz einer Versangabe mit Marke direkt an der Stelle („Joh. 3 v. 16"), wenn der Buchname sicher ist. */
export const ATTACHED_VERSE_CONFIDENCE = 0.95;
/** Konfidenz einer alleinstehenden Versangabe („V. 5"), die Buch und Kapitel übernimmt. */
export const ANAPHORIC_VERSE_CONFIDENCE = 0.9;
/**
 * Übernahme ohne eindeutiges Kapitel (voriger Verweis ist ein Kapitelbereich oder ein
 * einkapiteliges Buch): unter der Anzeigeschwelle, im Zweifelsfälle-Report.
 */
export const DOUBTFUL_ANAPHORA_CONFIDENCE = 0.6;

const indexCache = new Map<string, AliasIndex>();

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Alias-Tabelle einer Sprache. Mit `historic` (nur Deutsch) gelten zusätzlich die
 * Abkürzungen der Anmerkungen von 1630 (`aliases.de1630.ts`); wo sie dieselbe
 * Schreibweise anders belegen („Es." = Jesaja, „Jud." = Richter) oder eine Kurzform
 * unterdrücken („Ob." = oben), ersetzen sie den modernen Eintrag.
 */
function aliasEntries(lang: Lang, historic: boolean): readonly AliasEntry[] {
  if (lang === 'en') {
    return ALIASES_EN;
  }
  if (!historic) {
    return ALIASES_DE;
  }
  const replaced = new Set<string>([
    ...ALIASES_DE1630.map((entry) => foldForLookup(entry.stem)),
    ...SUPPRESSED_ALIASES_DE1630.map((stem) => foldForLookup(stem)),
  ]);
  return [...ALIASES_DE1630, ...ALIASES_DE.filter((entry) => !replaced.has(foldForLookup(entry.stem)))];
}

function buildIndex(lang: Lang, historic: boolean): AliasIndex {
  const entries = aliasEntries(lang, historic);
  const suppressed = new Set<string>(
    historic ? [...SUPPRESSED_ALIASES_DE1630, ...UNRISKY_ALIASES_DE1630].map((stem) => foldForLookup(stem)) : [],
  );
  const risky = new Set<string>(
    (lang === 'de' ? RISKY_ALIASES_DE : RISKY_ALIASES_EN).filter((stem) => !suppressed.has(stem)),
  );
  const stems = new Map<string, StemInfo>();

  for (const entry of entries) {
    const key = foldForLookup(entry.stem);
    let info = stems.get(key);
    if (info === undefined) {
      info = { ordinals: new Map<number, number>() };
      stems.set(key, info);
    }
    if (entry.plain !== undefined) {
      if (info.plain !== undefined && info.plain !== entry.plain) {
        throw new Error(
          `Alias-Konflikt (${lang}): „${entry.stem}" zeigt auf Buch ${info.plain} und ${entry.plain}`,
        );
      }
      info.plain = entry.plain;
    }
    if (entry.ordinals !== undefined) {
      for (const [ordinal, book] of Object.entries(entry.ordinals)) {
        const num = Number(ordinal);
        const existing = info.ordinals.get(num);
        if (existing !== undefined && existing !== book) {
          throw new Error(
            `Alias-Konflikt (${lang}): „${num} ${entry.stem}" zeigt auf Buch ${existing} und ${book}`,
          );
        }
        info.ordinals.set(num, book);
      }
    }
  }

  const patterns = entries
    .map((entry) => entry.stem)
    .sort((a, b) => (b.length - a.length !== 0 ? b.length - a.length : a.localeCompare(b)))
    .map((stem) => escapeRegExp(stem).replace(/ +/g, '[ \\t]+'));

  // Die Ordinalzahl wird nur genommen, wenn es ohne sie keinen Buchnamen gibt
  // („??" statt „?"). Sonst würde „Isa" als „I" + „Sa" (1. Samuel) und
  // „Ijob" als „I" + „Job" gelesen.
  const source = `(?:(${ORDINAL_PATTERN})\\.?[ \\t]{0,2})??(${patterns.join('|')})\\.?(?![\\p{L}])`;
  return {
    regex: new RegExp(source, 'giu'),
    sticky: new RegExp(source, 'yiu'),
    stems,
    risky,
    // Die Anmerkungen von 1630 setzen Siglen anders; dort gilt die Regel nicht.
    acronymGuard: !historic,
  };
}

function getIndex(lang: Lang, historic = false): AliasIndex {
  const key = historic ? `${lang}:1630` : lang;
  let index = indexCache.get(key);
  if (index === undefined) {
    index = buildIndex(lang, historic);
    indexCache.set(key, index);
  }
  return index;
}

function letterCount(value: string): number {
  return (value.match(/\p{L}/gu) ?? []).length;
}

function isDigit(ch: string): boolean {
  return ch >= '0' && ch <= '9';
}

interface IntRead {
  value: number;
  end: number;
}

/** Liest eine Zahl mit höchstens drei Ziffern; längere Zahlen sind Jahres- oder Seitenzahlen. */
function readInt(text: string, pos: number): IntRead | undefined {
  let p = pos;
  while (p < text.length && isDigit(text.charAt(p))) {
    p += 1;
  }
  if (p === pos || p - pos > 3) {
    return undefined;
  }
  return { value: Number(text.slice(pos, p)), end: p };
}

function skipSpaces(text: string, pos: number, max = 2): number {
  let p = pos;
  let seen = 0;
  while (p < text.length && text.charAt(p) === ' ' && seen < max) {
    p += 1;
    seen += 1;
  }
  return p;
}

interface Segment {
  chapter: number;
  verseFrom?: number;
  verseTo?: number;
  chapterTo?: number;
  start: number;
  end: number;
  implicitBook: boolean;
  openRange?: 'f' | 'ff';
  /** Vers über eine Versmarke direkt an der Stelle gelesen („Joh. 3 v. 16"). */
  marked?: boolean;
}

interface LangSyntax {
  /** Trennt Kapitel und Vers. */
  chapterVerse: readonly string[];
  /**
   * Komma direkt vor einer Ziffer trennt ebenfalls Kapitel und Vers („Col 1,20").
   * Englische Werke setzen Stellen teils in deutscher Schreibweise (Befund inhalt-02:
   * 108 Stellen, 101 im Bergpredigt-Kommentar, vorher nur als Kapitel gelesen). Mit
   * Leerraum bleibt das Komma im Englischen die Kapitelliste („Gen 1, 5 and 9",
   * ADR 0015 Nachtrag 2) bzw. die Versliste hinter einem Doppelpunkt.
   */
  tightComma: boolean;
  /** Trennt aufgezählte Verse desselben Kapitels. */
  verseList: string;
  /** Darf nach dem Aufzählungszeichen ein Leerzeichen stehen? */
  verseListAllowsSpace: boolean;
}

const SYNTAX: Readonly<Record<Lang, LangSyntax>> = {
  de: { chapterVerse: [',', ':'], tightComma: false, verseList: '.', verseListAllowsSpace: false },
  en: { chapterVerse: [':'], tightComma: true, verseList: ',', verseListAllowsSpace: true },
};

/**
 * Prüft, ob an dieser Stelle ein Buchname **mit** Ordinalzahl beginnt.
 *
 * Nötig, damit die Zahl einer Aufzählung nicht zur vorigen Angabe gezogen wird:
 * „Psalm 118, 2. Chronik 15" ist Ps 118 und 2Chr 15, nicht Ps 118,2;
 * „Rom. 15:25, 1 Cor. 16" ist Röm 15,25 und 1Kor 16, nicht Röm 15,25.1.
 * Ebenso bei „…; 1. Petrus 2,2" und „…; 1st Corinthians 13:6".
 */
function startsOrdinalBookAt(index: AliasIndex, text: string, pos: number): boolean {
  index.sticky.lastIndex = pos;
  const match = index.sticky.exec(text);
  const ordinalText = match?.[1];
  if (match === null || ordinalText === undefined) {
    return false;
  }
  // Die Ordinalzahl muss zu diesem Buch auch passen: „4 Mal" ist kein Buch
  // (Maleachi hat keine Ordinalzahl), „1 Röm" ebenso wenig.
  const ordinal = ORDINAL_VALUES.get(foldForLookup(ordinalText));
  if (ordinal === undefined) {
    return false;
  }
  const info = index.stems.get(foldForLookup(match[2] ?? ''));
  return info !== undefined && info.ordinals.get(ordinal) !== undefined;
}

/**
 * Beginnt an dieser Stelle eine vollständige Kapitel/Vers-Angabe („16:13", „16,13")?
 *
 * Nötig, damit eine Zahl nach dem Aufzählungszeichen nicht als Vers zur vorigen Angabe
 * gezogen wird: „John 14:26, 16:13" ist Joh 14,26 und Joh 16,13, nicht Joh 14,26 und
 * Joh 14,16 (Fund in `ueber-die-ehre-christi/en`); deutsch ebenso „Joh 14,26.16,13".
 * Das Trennzeichen muss unmittelbar vor einer Ziffer stehen: „18, 5. Mose" bleibt Vers 18.
 */
function startsChapterVerseAt(text: string, pos: number, syntax: LangSyntax): boolean {
  const chapter = readInt(text, pos);
  if (chapter === undefined) {
    return false;
  }
  return syntax.chapterVerse.includes(text.charAt(chapter.end)) && isDigit(text.charAt(chapter.end + 1));
}

/** Liest `f.` / `ff.` hinter einer Versangabe. */
function readFollowing(text: string, pos: number): { kind: 'f' | 'ff'; end: number } | undefined {
  const match = /^ ?(ff|f)\.?(?![\p{L}])/u.exec(text.slice(pos));
  if (match === null) {
    return undefined;
  }
  return { kind: match[1] === 'ff' ? 'ff' : 'f', end: pos + match[0].length };
}

/** Trennt dieses Zeichen hier Kapitel und Vers? Das enge Komma nur, wo die Stelle es schon nutzt. */
function separatesChapterVerse(text: string, pos: number, syntax: LangSyntax, tightComma: boolean): boolean {
  const c = text.charAt(pos);
  return syntax.chapterVerse.includes(c) || (tightComma && c === ',' && isDigit(text.charAt(pos + 1)));
}

/** Liest einen Bereich `- …` hinter Kapitel bzw. Vers. */
function readRangeTail(
  text: string,
  pos: number,
  syntax: LangSyntax,
  index: AliasIndex,
  tightComma = false,
): { second: number; third?: number; end: number } | undefined {
  let p = skipSpaces(text, pos, 1);
  if (p >= text.length || text.charAt(p) !== '-') {
    return undefined;
  }
  p = skipSpaces(text, p + 1, 1);
  const first = readInt(text, p);
  if (first === undefined) {
    return undefined;
  }
  p = first.end;
  if (p < text.length && separatesChapterVerse(text, p, syntax, tightComma)) {
    const afterSep = skipSpaces(text, p + 1, 1);
    const enumeration = afterSep > p + 1 && startsOrdinalBookAt(index, text, afterSep);
    if (!enumeration) {
      const second = readInt(text, afterSep);
      if (second !== undefined) {
        return { second: first.value, third: second.value, end: second.end };
      }
    }
  }
  return { second: first.value, end: p };
}

/** Liest ein vollständiges Segment `Kapitel[,Vers][Bereich]`. */
function readSegment(
  text: string,
  pos: number,
  syntax: LangSyntax,
  index: AliasIndex,
): Segment | undefined {
  const chapterRead = readInt(text, pos);
  if (chapterRead === undefined) {
    return undefined;
  }
  const segment: Segment = {
    chapter: chapterRead.value,
    start: pos,
    end: chapterRead.end,
    implicitBook: false,
  };
  let p = chapterRead.end;

  let hasVerse = false;
  // „Col 1,20" in einem englischen Werk: deutsche Schreibweise, Kapitel und Vers.
  const tightComma = syntax.tightComma && text.charAt(p) === ',' && isDigit(text.charAt(p + 1));
  if (p < text.length && (syntax.chapterVerse.includes(text.charAt(p)) || tightComma)) {
    const afterSep = skipSpaces(text, p + 1, 1);
    // „Psalm 118, 2. Chronik 15": das Komma trennt die Aufzählung, nicht
    // Kapitel und Vers. Erkennbar am Leerzeichen — die Versangabe steht ohne
    // („Joh 3,16"), die Aufzählung mit Leerzeichen.
    const enumeration = afterSep > p + 1 && startsOrdinalBookAt(index, text, afterSep);
    if (!enumeration) {
      const verseRead = readInt(text, afterSep);
      if (verseRead !== undefined) {
        segment.verseFrom = verseRead.value;
        p = verseRead.end;
        hasVerse = true;
      } else if (isDigit(text.charAt(afterSep))) {
        // „Joh 3,1234": hinter dem Trennzeichen steht eine unplausible Zahl.
        return undefined;
      }
    }
  }

  const range = readRangeTail(text, p, syntax, index, tightComma && hasVerse);
  if (range !== undefined) {
    if (hasVerse) {
      if (range.third !== undefined) {
        segment.chapterTo = range.second;
        segment.verseTo = range.third;
      } else {
        segment.verseTo = range.second;
      }
    } else if (range.third !== undefined) {
      segment.chapterTo = range.second;
      segment.verseTo = range.third;
    } else {
      segment.chapterTo = range.second;
    }
    p = range.end;
  } else {
    const following = readFollowing(text, p);
    if (following !== undefined) {
      segment.openRange = following.kind;
      const step = following.kind === 'ff' ? 2 : 1;
      if (hasVerse && segment.verseFrom !== undefined) {
        segment.verseTo = segment.verseFrom + step;
      } else {
        segment.chapterTo = segment.chapter + step;
      }
      p = following.end;
    }
  }

  segment.end = p;
  return segment;
}

/** Liest ein Fortsetzungssegment, das nur aus einer Versangabe besteht. */
function readVerseContinuation(
  text: string,
  pos: number,
  chapter: number,
  syntax: LangSyntax,
  index: AliasIndex,
): Segment | undefined {
  const verseRead = readInt(text, pos);
  if (verseRead === undefined) {
    return undefined;
  }
  const segment: Segment = {
    chapter,
    verseFrom: verseRead.value,
    start: pos,
    end: verseRead.end,
    implicitBook: true,
  };
  let p = verseRead.end;

  const range = readRangeTail(text, p, syntax, index);
  if (range !== undefined && range.third === undefined) {
    segment.verseTo = range.second;
    p = range.end;
  } else {
    const following = readFollowing(text, p);
    if (following !== undefined) {
      segment.openRange = following.kind;
      segment.verseTo = verseRead.value + (following.kind === 'ff' ? 2 : 1);
      p = following.end;
    }
  }
  segment.end = p;
  return segment;
}

/** Reine Kapitelzahl ohne Vers, Bereich oder „f."/„ff.". */
function isBare(segment: Segment): boolean {
  return (
    segment.verseFrom === undefined &&
    segment.chapterTo === undefined &&
    segment.openRange === undefined
  );
}

/**
 * Liest die Verse hinter einer Versmarke: Vers, Bereich („7–8") oder „f."/„ff.", dann weitere
 * Verse der Aufzählung („18.19", „2. 22", „2, 22", „6 und 11"). Die Aufzählung endet vor einer
 * Kapitel/Vers-Angabe und vor einem Buchnamen mit Ordinalzahl („V. 5, 1. Kor. 3").
 * `pos` steht hinter der Marke; jedes Segment beginnt an seiner Zahl.
 */
function readMarkedVerseList(
  text: string,
  pos: number,
  chapter: number,
  syntax: LangSyntax,
  index: AliasIndex,
): Segment[] {
  const segments: Segment[] = [];
  let p = pos;
  for (;;) {
    // „Verses 6:4–5" nennt Kapitel und Vers einer anderen Stelle.
    if (startsChapterVerseAt(text, p, syntax)) {
      break;
    }
    const verse = readInt(text, p);
    if (verse === undefined) {
      break;
    }
    const segment: Segment = {
      chapter,
      verseFrom: verse.value,
      start: p,
      end: verse.end,
      implicitBook: segments.length > 0,
      marked: true,
    };
    const range = readRangeTail(text, verse.end, syntax, index);
    if (range !== undefined && range.third === undefined) {
      segment.verseTo = range.second;
      segment.end = range.end;
    } else if (range === undefined) {
      const following = readFollowing(text, verse.end);
      if (following !== undefined) {
        segment.openRange = following.kind;
        segment.verseTo = verse.value + (following.kind === 'ff' ? 2 : 1);
        segment.end = following.end;
      }
    }
    segments.push(segment);
    MARKED_LIST_SEPARATOR.lastIndex = segment.end;
    const separator = MARKED_LIST_SEPARATOR.exec(text);
    if (separator === null) {
      break;
    }
    const next = segment.end + separator[0].length;
    if (startsOrdinalBookAt(index, text, next)) {
      break;
    }
    p = next;
  }
  return segments;
}

/**
 * Versmarke direkt hinter einer Kapitelangabe: „1 Pet. 1. v. 1", „Gal. 2, Vers 3.4", „Joh. 3 v. 16".
 * `pos` steht hinter der Kapitelzahl; davor darf ein Punkt oder Komma stehen.
 */
function readAttachedVerses(
  text: string,
  pos: number,
  chapter: number,
  syntax: LangSyntax,
  index: AliasIndex,
): Segment[] {
  let p = pos;
  if (text.charAt(p) === '.' || text.charAt(p) === ',') {
    p += 1;
  }
  p = skipSpaces(text, p, 2);
  VERSE_MARKER_STICKY.lastIndex = p;
  const marker = VERSE_MARKER_STICKY.exec(text);
  if (marker === null) {
    return [];
  }
  return readMarkedVerseList(text, p + marker[0].length, chapter, syntax, index);
}

/**
 * Marken direkt hinter dem Buchnamen: lateinisch „Joh. c. 1 v. 2" (Kapitelmarke, Kapitel,
 * Versmarke, Vers) und bei einkapiteligen Büchern „Jud. Vers 4", „3 John v. 11". Bei einem Buch
 * mit mehreren Kapiteln fehlt ohne Kapitelmarke das Kapitel; daraus wird keine Stelle.
 */
function readLeadingMarkers(
  text: string,
  pos: number,
  syntax: LangSyntax,
  index: AliasIndex,
  book: number,
): Segment[] {
  CHAPTER_MARKER_STICKY.lastIndex = pos;
  const chapterMarker = CHAPTER_MARKER_STICKY.exec(text);
  if (chapterMarker !== null) {
    const chapter = readInt(text, pos + chapterMarker[0].length);
    if (chapter === undefined) {
      return [];
    }
    const verses = readAttachedVerses(text, chapter.end, chapter.value, syntax, index);
    const head = verses[0];
    if (head !== undefined) {
      head.start = pos;
    }
    return verses;
  }
  if (chapterCount(book) !== 1) {
    return [];
  }
  // „Jude, v. 8" wie „Jude v. 8".
  const at = text.charAt(pos) === ',' ? skipSpaces(text, pos + 1, 2) : pos;
  VERSE_MARKER_STICKY.lastIndex = at;
  const marker = VERSE_MARKER_STICKY.exec(text);
  if (marker === null) {
    return [];
  }
  const verses = readMarkedVerseList(text, at + marker[0].length, 1, syntax, index);
  const head = verses[0];
  if (head !== undefined) {
    head.start = pos;
  }
  return verses;
}

/** Liest alle Segmente hinter einem Buchnamen. */
function readSegments(
  text: string,
  pos: number,
  syntax: LangSyntax,
  index: AliasIndex,
  markers = false,
  book = 0,
): Segment[] {
  const start = skipSpaces(text, pos, 2);
  if (markers) {
    const leading = readLeadingMarkers(text, start, syntax, index, book);
    if (leading.length > 0) {
      return leading;
    }
  }
  const first = readSegment(text, start, syntax, index);
  if (first === undefined) {
    return [];
  }
  if (isBare(first) && startsOrdinalBookAt(index, text, first.start)) {
    // „wie Petrus 1. Petr. 5,8": die Zahl ist die Ordinalzahl des folgenden Buchnamens,
    // nicht das Kapitel zu „Petrus". Der Buchname davor ergibt keine Stelle; die Suche
    // läuft hinter ihm weiter und findet „1. Petr. 5,8" vollständig.
    return [];
  }
  const segments: Segment[] = [first];
  let cursor = first.end;

  for (;;) {
    const previous = segments[segments.length - 1];
    if (previous === undefined) {
      break;
    }
    // Versmarke hinter der Kapitelzahl: „1 Pet. 1. v. 1", „Gal. 2, Vers 3.4" (Option `verseMarkers`).
    if (markers && isBare(previous)) {
      const [head, ...more] = readAttachedVerses(text, previous.end, previous.chapter, syntax, index);
      if (head?.verseFrom !== undefined) {
        previous.verseFrom = head.verseFrom;
        if (head.verseTo !== undefined) {
          previous.verseTo = head.verseTo;
        }
        if (head.openRange !== undefined) {
          previous.openRange = head.openRange;
        }
        previous.end = head.end;
        previous.marked = true;
        segments.push(...more);
        cursor = (more[more.length - 1] ?? previous).end;
        continue;
      }
    }
    // Neues Kapitel desselben Buches: „; 6,1" oder „; 9"
    if (text.charAt(cursor) === ';') {
      const afterSemicolon = skipSpaces(text, cursor + 1, 2);
      const next = readSegment(text, afterSemicolon, syntax, index);
      if (next !== undefined) {
        if (isBare(next) && startsOrdinalBookAt(index, text, next.start)) {
          // Die Zahl gehört zum folgenden Buchnamen, nicht zu diesem Verweis.
          break;
        }
        next.implicitBook = true;
        segments.push(next);
        cursor = next.end;
        continue;
      }
      break;
    }
    // Weitere Stelle desselben Buches nach „und": „1 Kor 7,7–9 und 7,32–35", „Rom 12:17 and 13:1".
    // Nur hinter einer Angabe mit Vers und nur vor einer vollständigen Kapitel/Vers-Angabe; „Joh 3,16
    // und 17" (Vers oder Kapitel?) und „Ps 23 und 24,1" bleiben, wie sie waren.
    if (previous.verseFrom !== undefined) {
      CHAPTER_VERSE_CONJUNCTION.lastIndex = cursor;
      const conjunction = CHAPTER_VERSE_CONJUNCTION.exec(text);
      const afterConjunction = cursor + (conjunction?.[0].length ?? 0);
      if (conjunction !== null && startsChapterVerseAt(text, afterConjunction, syntax)) {
        const next = readSegment(text, afterConjunction, syntax, index);
        if (next !== undefined) {
          next.implicitBook = true;
          segments.push(next);
          cursor = next.end;
          continue;
        }
      }
    }
    // Aufzählung weiterer Verse desselben Kapitels: „,16.18" bzw. „:16, 18"
    if (text.charAt(cursor) === syntax.verseList && previous.verseFrom !== undefined) {
      const afterList = syntax.verseListAllowsSpace
        ? skipSpaces(text, cursor + 1, 1)
        : cursor + 1;
      if (isDigit(text.charAt(afterList)) && !startsOrdinalBookAt(index, text, afterList)) {
        if (startsChapterVerseAt(text, afterList, syntax)) {
          // „John 14:26, 16:13": neues Kapitel desselben Buches, kein weiterer Vers.
          const next = readSegment(text, afterList, syntax, index);
          if (next !== undefined) {
            next.implicitBook = true;
            segments.push(next);
            cursor = next.end;
            continue;
          }
          break;
        }
        const next = readVerseContinuation(
          text,
          afterList,
          previous.chapter,
          syntax,
          index,
        );
        if (next !== undefined) {
          segments.push(next);
          cursor = next.end;
          continue;
        }
      }
      break;
    }
    break;
  }

  return segments;
}

interface ConfidenceInput {
  hasVerse: boolean;
  fullName: boolean;
  contextCue: boolean;
  inBrackets: boolean;
  italic: boolean;
  candidates: number;
  resolvedFromContext: boolean;
  riskyAlias: boolean;
  unitAfter: boolean;
}

/** Grundwert einer strukturell eindeutigen Stelle. */
export const BASE_CONFIDENCE = 0.9;

/**
 * Konfidenz einer erkannten Stelle.
 *
 * Kalibrierung: Eine strukturell eindeutige Stelle erreicht mindestens
 * `BASE_CONFIDENCE` (0,90) — auch die reine Kapitelangabe („Joh 20"), die im
 * Korpus die Regel ist (docs/refs-count.md: 3858 von 16593 Kandidaten, bei
 * `ueber-die-trinitaet` 824 von 876). Dass ein Vers fehlt, ist die
 * Zitierweise des 16. Jahrhunderts und kein Zeichen von Unsicherheit.
 *
 * Unsicherheit kommt aus dem Buchnamen, nicht aus der Zahl: fehlende
 * Ordinalzahl (`candidates > 1`) und Kurzformen, die zugleich häufige Wörter
 * sind (`riskyAlias`), drücken sicher unter 0,90 und damit in den
 * Zweifelsfälle-Report (Plan §5.5). Eine Maß-, Zeit- oder Monatsangabe direkt
 * dahinter wirft die Stelle ganz aus der Wertung.
 */
function scoreConfidence(input: ConfidenceInput): number {
  let value = BASE_CONFIDENCE;
  const signal = input.contextCue || input.inBrackets;

  if (input.hasVerse) {
    value += 0.04;
  }
  if (input.fullName) {
    value += 0.02;
  }
  if (signal) {
    value += 0.03;
  }
  if (input.italic) {
    value += 0.02;
  }
  if (input.candidates > 1) {
    value -= 0.28 + 0.04 * (input.candidates - 2);
  }
  if (input.resolvedFromContext) {
    value += 0.14;
  }
  if (input.riskyAlias) {
    value -= signal ? 0.15 : 0.3;
  }
  if (input.unitAfter) {
    value -= 0.45;
  }

  return Math.min(1, Math.max(0.05, Math.round(value * 1000) / 1000));
}

interface BuiltRange {
  chapter: number;
  verseFrom?: number;
  verseTo?: number;
  chapterTo?: number;
  kind: RefKind;
  canonFrom: number;
  canonTo: number;
  notes: string[];
}

/**
 * Prüft ein Segment gegen die Buchtabelle und rechnet die Kanon-IDs aus. `maxChapter` ist die
 * höchste zulässige Kapitelnummer, ohne Angabe die Kapitelzahl der KJV.
 */
function buildRange(book: number, segment: Segment, maxChapter?: number): BuiltRange | undefined {
  const entry = getBook(book);
  if (entry === undefined) {
    return undefined;
  }
  const chapterLimit = maxChapter ?? entry.chapterCount;
  const notes: string[] = [];
  let chapter = segment.chapter;
  let verseFrom = segment.verseFrom;
  let verseTo = segment.verseTo;
  let chapterTo = segment.chapterTo;

  if (entry.chapterCount === 1 && verseFrom === undefined) {
    // „Jud 1", „Jud 3" bzw. „Jud 3-5" meinen Verse des einzigen Kapitels
    // (docs/bibleref.md §4.1) — auch die 1, die sonst als Kapitel gälte.
    verseFrom = chapter;
    verseTo = chapterTo;
    chapterTo = undefined;
    chapter = 1;
    notes.push('single-chapter-book-verse');
  }

  if (chapter < 1 || chapter > chapterLimit) {
    return undefined;
  }
  if (chapterTo !== undefined && (chapterTo <= chapter || chapterTo > chapterLimit)) {
    return undefined;
  }
  if (verseFrom !== undefined && (verseFrom < 0 || verseFrom > MAX_VERSE_IN_CANON)) {
    return undefined;
  }
  if (verseTo !== undefined && (verseTo < 0 || verseTo > MAX_VERSE_IN_CANON)) {
    return undefined;
  }
  if (verseFrom !== undefined && verseTo !== undefined && chapterTo === undefined) {
    if (verseTo < verseFrom) {
      return undefined;
    }
    if (verseTo === verseFrom) {
      verseTo = undefined;
    }
  }

  if (segment.openRange !== undefined) {
    notes.push(segment.openRange === 'ff' ? 'open-range-ff' : 'open-range-f');
  }

  let kind: RefKind;
  let canonFrom: number;
  let canonTo: number;

  if (verseFrom === undefined) {
    if (chapterTo === undefined) {
      kind = 'chapter';
      canonFrom = canonId({ book, chapter, verse: 0 });
      canonTo = canonId({ book, chapter, verse: CHAPTER_END_VERSE });
    } else if (verseTo === undefined) {
      kind = 'chapter-range';
      canonFrom = canonId({ book, chapter, verse: 0 });
      canonTo = canonId({ book, chapter: chapterTo, verse: CHAPTER_END_VERSE });
    } else {
      kind = 'range';
      canonFrom = canonId({ book, chapter, verse: 0 });
      canonTo = canonId({ book, chapter: chapterTo, verse: verseTo });
      notes.push('cross-chapter-range');
    }
  } else if (verseTo === undefined) {
    kind = 'verse';
    canonFrom = canonId({ book, chapter, verse: verseFrom });
    canonTo = canonFrom;
  } else if (chapterTo === undefined) {
    kind = 'range';
    canonFrom = canonId({ book, chapter, verse: verseFrom });
    canonTo = canonId({ book, chapter, verse: verseTo });
  } else {
    kind = 'range';
    canonFrom = canonId({ book, chapter, verse: verseFrom });
    canonTo = canonId({ book, chapter: chapterTo, verse: verseTo });
    notes.push('cross-chapter-range');
  }

  const result: BuiltRange = { chapter, kind, canonFrom, canonTo, notes };
  if (verseFrom !== undefined) {
    result.verseFrom = verseFrom;
  }
  if (verseTo !== undefined) {
    result.verseTo = verseTo;
  }
  if (chapterTo !== undefined) {
    result.chapterTo = chapterTo;
  }
  return result;
}

function hasContextCue(text: string, at: number): boolean {
  const from = Math.max(0, at - 24);
  return CONTEXT_CUE.test(text.slice(from, at));
}

function isInBrackets(text: string, start: number, end: number): boolean {
  let open = false;
  for (let i = start - 1; i >= Math.max(0, start - 300); i -= 1) {
    const ch = text.charAt(i);
    if (ch === ')' || ch === ']') {
      return false;
    }
    if (ch === '(' || ch === '[') {
      open = true;
      break;
    }
  }
  if (!open) {
    return false;
  }
  for (let i = end; i < Math.min(text.length, end + 300); i += 1) {
    const ch = text.charAt(i);
    if (ch === '(' || ch === '[') {
      return false;
    }
    if (ch === ')' || ch === ']') {
      return true;
    }
  }
  return false;
}

function hasUnitAfter(text: string, end: number): boolean {
  return UNIT_AFTER.test(text.slice(end, Math.min(text.length, end + 32)));
}

function firstLetterIsUpper(value: string): boolean {
  const match = /\p{L}/u.exec(value);
  if (match === null) {
    return false;
  }
  const letter = match[0];
  return letter === letter.toUpperCase() && letter !== letter.toLowerCase();
}

/**
 * Zwei oder drei Buchstaben, alle in Versalien („NE", „EN", „MT"): in heutigem Fließtext ein Kürzel
 * (Nikomachische Ethik „NE 1.6", masoretischer Text „MT"), kein Buchname. Die Buchnamen der Werke
 * stehen nie so (kein Treffer im Korpus, 2026-09-24); ohne die Regel las der Parser „NE 1.6" als
 * Nehemia 1.
 */
function isShortAcronym(stemText: string): boolean {
  const letters = stemText.replace(/[^\p{L}]/gu, '');
  return letters.length >= 2 && letters.length <= 3 && letters === letters.toUpperCase() && letters !== letters.toLowerCase();
}

interface BookMatch {
  book: number;
  stemText: string;
  candidates: number[];
  resolvedFromContext: boolean;
  start: number;
  end: number;
}

function resolveBook(
  info: StemInfo,
  ordinal: number | undefined,
  stemText: string,
  recent: readonly number[],
): { book: number; candidates: number[]; resolvedFromContext: boolean } | undefined {
  if (ordinal !== undefined) {
    const book = info.ordinals.get(ordinal);
    if (book === undefined) {
      return undefined;
    }
    return { book, candidates: [book], resolvedFromContext: false };
  }
  if (info.plain !== undefined) {
    return { book: info.plain, candidates: [info.plain], resolvedFromContext: false };
  }
  if (info.ordinals.size === 0) {
    return undefined;
  }
  // Buch ohne Ordinalzahl („Tim 3,15"): nur bei ausreichend langem Stamm,
  // damit „Ch. 2" oder „Th. 1" keine Bibelstellen werden.
  if (letterCount(stemText) < 3) {
    return undefined;
  }
  const candidates = [...info.ordinals.values()].sort((a, b) => a - b);
  for (let i = recent.length - 1; i >= 0; i -= 1) {
    const candidate = recent[i];
    if (candidate !== undefined && candidates.includes(candidate)) {
      return { book: candidate, candidates, resolvedFromContext: true };
    }
  }
  const first = candidates[0];
  if (first === undefined) {
    return undefined;
  }
  return { book: first, candidates, resolvedFromContext: false };
}

function candidateNote(candidates: readonly number[], lang: Lang): string {
  const names = candidates
    .map((id) => bookAbbr(id, lang) ?? String(id))
    .join(',');
  return `ambiguous-ordinal:${names}`;
}

/**
 * Sucht alle Bibelstellen in einem Text.
 * `start`/`end` der Ergebnisse beziehen sich auf den **Eingabetext**.
 */
export function parseReferences(text: string, opts: ParseOptions): Ref[] {
  const historic = opts.historic === true;
  if (historic && opts.lang !== 'de') {
    throw new RangeError('parseReferences: die Option historic gibt es nur für lang "de" (Anmerkungen von 1630)');
  }
  const syntax = SYNTAX[opts.lang];
  const index = getIndex(opts.lang, historic);
  const norm = normalizeWithMap(text);
  const minConfidence = opts.minConfidence ?? DEFAULT_MIN_CONFIDENCE;
  const italic = opts.italic === true;
  const markers = opts.verseMarkers === true;
  const spans: RefSpan[] = [];
  const mentions: BookMention[] = [];
  const recent: number[] = [];

  index.regex.lastIndex = 0;
  let match: RegExpExecArray | null = index.regex.exec(norm.text);

  while (match !== null) {
    const matchStart = match.index;

    const bookMatch = evaluateMatch(match, matchStart, norm.text, index, recent);
    // „bei Jesaja 53,5": das „i" am Wortende sah wie die Ordinalzahl I aus; der Treffer fiel am
    // Wortanfang durch und nahm den Buchnamen mit. Weiter ab dem nächsten Zeichen suchen.
    if (bookMatch === undefined && match[1] !== undefined && /[\p{L}\p{N}]/u.test(norm.text.charAt(matchStart - 1))) {
      index.regex.lastIndex = matchStart + 1;
    }
    if (bookMatch !== undefined) {
      const segments = readSegments(norm.text, bookMatch.end, syntax, index, markers, bookMatch.book);
      const last = segments[segments.length - 1];
      let produced: RefSpan[] = [];
      if (last !== undefined) {
        produced = emitSegments(
          segments,
          bookMatch,
          norm,
          text,
          opts.lang,
          index.risky,
          italic,
          minConfidence,
        );
        for (const span of produced) {
          spans.push(span);
        }
        index.regex.lastIndex = Math.max(index.regex.lastIndex, last.end);
        if (produced.length > 0) {
          recent.push(bookMatch.book);
          if (recent.length > CONTEXT_WINDOW) {
            recent.shift();
          }
        }
      }
      // Buchname ohne Stelle („in Matthew", „1 Tim. v. 3"): ein Verweis ohne Kapitel. Kurzformen,
      // die zugleich häufige Wörter sind („Da", „Es"), zählen nicht.
      if (markers && produced.length === 0 && !index.risky.has(foldForLookup(bookMatch.stemText))) {
        mentions.push({ book: bookMatch.book, normStart: bookMatch.start, normEnd: bookMatch.end });
      }
    }

    match = index.regex.exec(norm.text);
  }

  if (markers) {
    resolveAnaphoricVerses(norm, text, spans, mentions, syntax, index, minConfidence);
  }
  const refs = spans.map((span) => span.ref);
  refs.sort((a, b) => a.start - b.start);
  return refs;
}

/** Eine gemeldete Stelle mit ihrem Bereich im **normalisierten** Text. */
interface RefSpan {
  ref: Ref;
  normStart: number;
  normEnd: number;
}

/** Ein Buchname ohne Kapitel, aus dem keine Stelle wurde (nur mit `verseMarkers`). */
interface BookMention {
  book: number;
  normStart: number;
  normEnd: number;
}

/** Kapitel und Vers ohne Buchnamen („elsewhere 14:7"): ab hier kann ein anderes Kapitel gemeint sein. */
const BARE_CHAPTER_VERSE = /(?<![\p{L}\p{N}])\d{1,3}[:,]\d/u;
/** Ein Buch in Worten, das keine Kurzform ist („des Römerbriefes", „Brief an die", „Epistle to the"). */
const BOOK_IN_WORDS = /\p{Lu}\p{Ll}+brief(?:e?s|en)?(?![\p{L}])|Brief(?:e?s)?[ \t]+an[ \t]+die|[Ee]pistle[ \t]+to[ \t]+the/u;

/** Nennt der Text ein anderes als das gerade zitierte Kapitel („im vorhergehenden Kapitel")? */
function namesOtherChapter(text: string, from: number, to: number): boolean {
  const slice = text.slice(from, to);
  CHAPTER_WORD.lastIndex = 0;
  for (let hit = CHAPTER_WORD.exec(slice); hit !== null; hit = CHAPTER_WORD.exec(slice)) {
    if (!SAME_CHAPTER_BEFORE.test(text.slice(Math.max(0, from + hit.index - 30), from + hit.index))) {
      return true;
    }
  }
  return false;
}

/**
 * Alleinstehende Versmarken („V. 5", „verse 24", „vv. 2–4") übernehmen Buch und Kapitel der
 * letzten Stelle **davor im selben Text** (ADR 0015, Nachtrag 3). Ein Aufruf ist ein Block bzw.
 * eine Fußnote; über deren Grenze reicht nichts. Jede neue Stelle ersetzt den Kontext, auch eine
 * ohne eindeutiges Kapitel. Keine Stelle entsteht:
 *
 * - ohne Stelle davor (Überschriften „Vers 1." eines Kommentars),
 * - wenn zwischen Stelle und Marke oder direkt hinter den Versen ein anderes Kapitel genannt ist
 *   („im vorhergehenden Kapitel (V. 13)", „Kap. 4, V. 7", „Canto 24, V. 88", „V. 8 des 1. Kapitels";
 *   „demselben Kapitel" zählt nicht),
 * - wenn die Verse zur folgenden Stelle gehören („vv. 3 and 5 of Rom. 4"),
 * - wenn dazwischen Kapitel und Vers ohne Buch stehen („John 8:19; and elsewhere 14:7 … v. 6"; hinter
 *   „und"/„and" ist „14:7" seit Paket D4 selbst eine Stelle und setzt den Kontext),
 * - wenn dazwischen ein Buch in Worten steht („an der angeführten Stelle des Römerbriefes … V. 10"),
 * - wenn dazwischen ein anderes Buch ohne Kapitel genannt ist, zu dem es davor keine Stelle gibt.
 *
 * Ist das Kapitel der vorigen Stelle nicht eindeutig (Kapitelbereich, kapitelübergreifender
 * Bereich, einkapiteliges Buch wie „2. Joh. 6") oder kommt es über einen Buchnamen ohne Kapitel
 * („in Matthew, in the said place, v. 26" nach „Matt. 25:21"), sinkt die Konfidenz in den
 * Zweifelsfälle-Report.
 * Die Konfidenz übersteigt nie die der vorigen Stelle.
 */
function resolveAnaphoricVerses(
  norm: ReturnType<typeof normalizeWithMap>,
  source: string,
  spans: RefSpan[],
  mentions: readonly BookMention[],
  syntax: LangSyntax,
  index: AliasIndex,
  minConfidence: number,
): void {
  const text = norm.text;
  VERSE_MARKER_FREE.lastIndex = 0;
  for (let hit = VERSE_MARKER_FREE.exec(text); hit !== null; hit = VERSE_MARKER_FREE.exec(text)) {
    const at = hit.index;
    let context: RefSpan | undefined;
    let inside = false;
    for (const span of spans) {
      if (span.normStart <= at && at < span.normEnd) {
        inside = true;
      } else if (span.normEnd <= at && (context === undefined || span.normStart > context.normStart)) {
        context = span;
      }
    }
    if (inside || context === undefined) {
      continue;
    }
    // Ein Buchname danach ohne eigene Stelle ersetzt den Kontext („Gal. 5:14 … to the Romans …
    // v. 10"): Kapitel nur aus der letzten Stelle **dieses** Buches, und nur als Zweifelsfall.
    let bookOnly = false;
    const mention = mentions
      .filter((m) => m.normEnd <= at && m.normStart > (context?.normStart ?? 0))
      .reduce<BookMention | undefined>((latest, m) => (latest === undefined || m.normStart > latest.normStart ? m : latest), undefined);
    if (mention !== undefined) {
      const sameBook = spans
        .filter((span) => span.normEnd <= mention.normStart && span.ref.book === mention.book)
        .reduce<RefSpan | undefined>((latest, span) => (latest === undefined || span.normStart > latest.normStart ? span : latest), undefined);
      if (sameBook === undefined) {
        continue;
      }
      context = { ...sameBook, normEnd: mention.normEnd };
      bookOnly = true;
    }
    const verses = readMarkedVerseList(text, at + hit[0].length, context.ref.chapter, syntax, index);
    const last = verses[verses.length - 1];
    if (last === undefined) {
      continue;
    }
    if (
      namesOtherChapter(text, context.normEnd, at) ||
      namesOtherChapter(text, last.end, last.end + 30) ||
      BARE_CHAPTER_VERSE.test(text.slice(context.normEnd, at)) ||
      BOOK_IN_WORDS.test(text.slice(context.normEnd, at))
    ) {
      continue;
    }
    const pointsForward = spans.some(
      (span) => span.normStart >= last.end && POINTS_FORWARD.test(text.slice(last.end, span.normStart)),
    );
    if (pointsForward) {
      continue;
    }
    const { ref: previous } = context;
    const ambiguous =
      bookOnly ||
      previous.chapterTo !== undefined ||
      previous.notes?.includes('single-chapter-book-verse') === true ||
      previous.notes?.includes('anaphoric-ambiguous') === true;
    const confidence = Math.min(
      ambiguous ? DOUBTFUL_ANAPHORA_CONFIDENCE : ANAPHORIC_VERSE_CONFIDENCE,
      previous.confidence,
    );
    if (confidence < minConfidence) {
      continue;
    }
    verses.forEach((segment, i) => {
      const range = buildRange(previous.book, segment);
      if (range === undefined) {
        return;
      }
      const normStart = i === 0 ? at : segment.start;
      const start = norm.starts[normStart] ?? 0;
      const end = norm.ends[segment.end - 1] ?? norm.sourceLength;
      const notes = ['anaphoric', ...range.notes];
      if (ambiguous) {
        notes.push('anaphoric-ambiguous');
      }
      if (bookOnly) {
        notes.push('anaphoric-book-only');
      }
      const ref: Ref = {
        raw: source.slice(start, end),
        start,
        end,
        book: previous.book,
        chapter: range.chapter,
        canonFrom: range.canonFrom,
        canonTo: range.canonTo,
        kind: range.kind,
        confidence,
        notes,
      };
      if (range.verseFrom !== undefined) {
        ref.verseFrom = range.verseFrom;
      }
      if (range.verseTo !== undefined) {
        ref.verseTo = range.verseTo;
      }
      spans.push({ ref, normStart, normEnd: segment.end });
    });
  }
}

function evaluateMatch(
  match: RegExpExecArray,
  matchStart: number,
  normText: string,
  index: AliasIndex,
  recent: readonly number[],
): BookMatch | undefined {
  const previous = matchStart > 0 ? normText.charAt(matchStart - 1) : '';
  if (previous !== '' && /[\p{L}\p{N}]/u.test(previous)) {
    return undefined;
  }
  const stemText = match[2] ?? '';
  // In Fließtext stehen Buchnamen groß; „joh 3,16" ist Sache von `parseQuery`.
  if (!firstLetterIsUpper(stemText)) {
    return undefined;
  }
  if (index.acronymGuard && isShortAcronym(stemText)) {
    return undefined;
  }
  const info = index.stems.get(foldForLookup(stemText));
  if (info === undefined) {
    return undefined;
  }
  const ordinalText = match[1];
  const ordinal =
    ordinalText === undefined ? undefined : ORDINAL_VALUES.get(foldForLookup(ordinalText));
  if (ordinalText !== undefined && ordinal === undefined) {
    return undefined;
  }
  const resolved = resolveBook(info, ordinal, stemText, recent);
  if (resolved === undefined) {
    return undefined;
  }
  return {
    book: resolved.book,
    stemText,
    candidates: resolved.candidates,
    resolvedFromContext: resolved.resolvedFromContext,
    start: matchStart,
    end: matchStart + match[0].length,
  };
}

function emitSegments(
  segments: readonly Segment[],
  bookMatch: BookMatch,
  norm: ReturnType<typeof normalizeWithMap>,
  source: string,
  lang: Lang,
  risky: ReadonlySet<string>,
  italic: boolean,
  minConfidence: number,
): RefSpan[] {
  const produced: RefSpan[] = [];
  const foldedStem = foldForLookup(bookMatch.stemText);
  const riskyAlias = risky.has(foldedStem);
  const fullName = letterCount(bookMatch.stemText) >= 5;

  for (let i = 0; i < segments.length; i += 1) {
    const segment = segments[i];
    if (segment === undefined) {
      continue;
    }
    const range = buildRange(bookMatch.book, segment);
    if (range === undefined) {
      continue;
    }
    const normStart = i === 0 ? bookMatch.start : segment.start;
    const normEnd = segment.end;
    const start = norm.starts[normStart] ?? 0;
    const end = norm.ends[normEnd - 1] ?? norm.sourceLength;

    const contextCue = hasContextCue(norm.text, normStart);
    const inBrackets = isInBrackets(norm.text, normStart, normEnd);
    const unitAfter = hasUnitAfter(norm.text, normEnd);
    const scored = scoreConfidence({
      hasVerse: range.verseFrom !== undefined,
      fullName,
      contextCue,
      inBrackets,
      italic,
      candidates: bookMatch.candidates.length,
      resolvedFromContext: bookMatch.resolvedFromContext,
      riskyAlias,
      unitAfter,
    });
    // Versmarke direkt an der Stelle: 0,95, solange der Buchname nichts abzieht (ADR 0015, Nachtrag 3).
    const confidence = segment.marked === true && scored >= BASE_CONFIDENCE ? ATTACHED_VERSE_CONFIDENCE : scored;
    if (confidence < minConfidence) {
      continue;
    }

    const notes = [...range.notes];
    if (bookMatch.candidates.length > 1) {
      notes.push(candidateNote(bookMatch.candidates, lang));
      if (bookMatch.resolvedFromContext) {
        notes.push('resolved-from-context');
      }
    }
    if (segment.implicitBook) {
      notes.push('implicit-book');
    }
    if (segment.marked === true) {
      notes.push('verse-marker');
    }
    if (contextCue) {
      notes.push('context-cue');
    }
    if (inBrackets) {
      notes.push('context-brackets');
    }
    if (italic) {
      notes.push('context-italic');
    }
    if (riskyAlias) {
      notes.push('risky-alias');
    }
    if (unitAfter) {
      notes.push('followed-by-unit');
    }

    const ref: Ref = {
      raw: source.slice(start, end),
      start,
      end,
      book: bookMatch.book,
      chapter: range.chapter,
      canonFrom: range.canonFrom,
      canonTo: range.canonTo,
      kind: range.kind,
      confidence,
    };
    if (range.verseFrom !== undefined) {
      ref.verseFrom = range.verseFrom;
    }
    if (range.verseTo !== undefined) {
      ref.verseTo = range.verseTo;
    }
    if (range.chapterTo !== undefined) {
      ref.chapterTo = range.chapterTo;
    }
    if (notes.length > 0) {
      ref.notes = notes;
    }
    produced.push({ ref, normStart, normEnd });
  }

  return produced;
}

/** Rohstring „… Kapitel,␣Vers" am Ende: Komma, **ein** Leerraumzeichen, Versnummer. */
const COMMA_SPACE_VERSE = /^(.*?\d),\s(\d{1,3})$/u;

/**
 * Ist der Rohstring einer deutschen Einzelvers-Angabe mehrdeutig, weil zwischen Kapitel und Vers
 * ein Komma **mit** Leerraum steht („Gen 1, 5", „Römer 14, 17", auch ohne Buch „5, 24")?
 *
 * `parseReferences` liest das als Kapitel,Vers (Trennzeichen `,`, ein Leerzeichen erlaubt). So
 * zitieren manche Übersetzungen tatsächlich („Röm. 6, 5: Denn wenn wir …"), andere setzen so
 * Kapitellisten („Gen 1, 5 und 9" = Kapitel 1, 5 und 9). Am Rohstring allein ist das nicht zu
 * entscheiden; die Bücherstufe entscheidet mit der englischen Parallelausgabe (ADR 0015, Nachtrag
 * „Kapitellisten mit Komma"). „Joh 3,16" ohne Leerraum ist eindeutig, Englisch („John 1, 5")
 * liest der Parser ohnehin als Kapitel.
 *
 * Liefert die Länge des Kopfes „Buch Kapitel" im Rohstring (bis vor das Komma) oder `undefined`.
 */
export function commaSpaceHeadLength(raw: string, lang: Lang): number | undefined {
  if (lang !== 'de') {
    return undefined;
  }
  const match = COMMA_SPACE_VERSE.exec(raw);
  return match === null ? undefined : (match[1] ?? '').length;
}

const QUERY_SEPARATOR = /[\s,.:;–-]+/;

/** Buchstabe oder Ziffer; nach der Stelle macht eines davon die Eingabe zur Wortsuche. */
const QUERY_WORD_CHAR = /[\p{L}\p{N}]/u;

/** Teilvers oder Folgeverse direkt hinter Kapitel oder Vers („Joh 1,14a", „Röm 3,23ff"). */
const QUERY_VERSE_SUFFIX = /^ ?(?:ff?|[a-e])\.?/u;

interface QueryNumber {
  value: number;
  dashBefore: boolean;
}

/**
 * Tolerante Auswertung einer Sucheingabe („joh 3 16", „1kor13", „john 3:16").
 * Findet die Sprache nicht, wird die jeweils andere Alias-Tabelle versucht.
 *
 * Eine Stelle ist es nur, wenn die ganze Eingabe die Stelle ist: Folgen weitere Wörter oder Zahlen
 * („Johannes der Täufer", „mark of the beast", „Joh 3,16 Liebe"), liefert die Funktion `null`, und
 * der Aufrufer sucht im Volltext; Satzzeichen am Ende stören nicht. Ein reiner Buchname ergibt
 * Kapitel 1 mit dem Vermerk `book-only` (Befund 1 der Analyse vom 2026-09-30). Mit
 * `allowTrailingText` liefert eine vollständige Stelle mit weiteren Wörtern ihre Stelle mit dem
 * Vermerk `trailing-text` (Nachbesserung V2).
 *
 * Mit `checkChapterCount: false` gelten Kapitel und Vers als Stelle in der Zählung einer Ausgabe
 * mit eigener Verszählung (Luther 1912: Joel 4, Mal 3,19): Die Kapitelzahl der KJV wird nicht
 * geprüft, und `canonFrom`/`canonTo` kodieren dann die eingegebenen Nummern, keine Kanon-Stelle.
 * Ob es die Stelle gibt, entscheidet der Aufrufer an seiner Ausgabe (ADR 0005).
 */
/**
 * Polish passages typed by the user („J 3,16–21; Rz 8“): each part separated by „;“ through the
 * multilingual interpreter (`query.ts`). All parts or nothing, so that a typo is not dropped silently;
 * a part that may mean several books („Ph 1“) counts as not understood instead of taking a guess.
 * Whole chapters come back like `parseReferences` gives them (verse 0), not up to one edition's last verse.
 */
export function parsePolishReferences(input: string): Ref[] {
  const parts = input.split(';').map((p) => p.trim()).filter(Boolean);
  const refs: Ref[] = [];
  for (const part of parts) {
    const hits = parseReferenceHits(part, 'pl');
    const hit = hits.length === 1 ? hits[0] : undefined;
    if (!hit) return [];
    const r = hit.ref;
    const base = r.book * 1_000_000;
    refs.push(r.verseFrom === undefined ? { ...r, canonFrom: base + r.chapter * 1000, canonTo: base + (r.chapterTo ?? r.chapter) * 1000 } : r);
  }
  return refs;
}

export function parseQuery(input: string, queryLang: DisplayLang, options: QueryOptions = {}): Ref | null {
  // Polish has no alias table here: its book names and short forms ("J 3,16", "Rz 8,28", "Dz 2,1")
  // come from the multilingual interpreter of the one box (`query.ts`), which falls back to the
  // German and English tables itself. Whole-input references only (no trailing words).
  // An ambiguous Polish reading ("Ph 1") is no guess: the German table decides as before.
  if (queryLang === 'pl') {
    const hits = parseReferenceHits(input, 'pl');
    if (hits.length === 1) return hits[0]!.ref;
  }
  const lang: Lang = queryLang === 'en' ? 'en' : 'de'; // parsed back: the alias tables are German and English only
  const primary = parseQueryInLang(input, lang, options);
  if (primary !== null) {
    return primary;
  }
  return parseQueryInLang(input, lang === 'de' ? 'en' : 'de', options);
}

function parseQueryInLang(input: string, lang: Lang, options: QueryOptions): Ref | null {
  const norm = normalizeWithMap(input);
  const trimmedStart = norm.text.search(/\S/);
  if (trimmedStart < 0) {
    return null;
  }
  const index = getIndex(lang);
  index.regex.lastIndex = 0;
  const match = index.regex.exec(norm.text);
  if (match === null || match.index !== trimmedStart) {
    return null;
  }
  const stemText = match[2] ?? '';
  const info = index.stems.get(foldForLookup(stemText));
  if (info === undefined) {
    return null;
  }
  const ordinalText = match[1];
  const ordinal =
    ordinalText === undefined ? undefined : ORDINAL_VALUES.get(foldForLookup(ordinalText));
  if (ordinalText !== undefined && ordinal === undefined) {
    return null;
  }
  let book: number | undefined;
  let candidates: number[] = [];
  if (ordinal !== undefined) {
    book = info.ordinals.get(ordinal);
    if (book !== undefined) {
      candidates = [book];
    }
  } else if (info.plain !== undefined) {
    book = info.plain;
    candidates = [book];
  } else if (info.ordinals.size > 0) {
    candidates = [...info.ordinals.values()].sort((a, b) => a - b);
    book = candidates[0];
  }
  if (book === undefined) {
    return null;
  }

  const rest = norm.text.slice(match.index + match[0].length);
  const numbers = readQueryNumbers(rest);
  if (numbers === undefined) {
    return null;
  }
  const consumed = consumedQueryLength(rest, numbers.length);
  const tail = rest.slice(consumed);
  const trailingText = QUERY_WORD_CHAR.test(numbers.length > 0 ? tail.replace(QUERY_VERSE_SUFFIX, '') : tail);
  // Nach einem bloßen Buchnamen weitere Wörter: keine Stelle, auch mit `allowTrailingText`.
  if (trailingText && (options.allowTrailingText !== true || numbers.length === 0)) {
    return null;
  }

  const entry = getBook(book);
  if (entry === undefined) {
    return null;
  }

  const segment = queryNumbersToSegment(numbers, entry.chapterCount);
  if (segment === undefined) {
    return null;
  }
  segment.start = match.index;
  segment.end = match.index + match[0].length + consumed;

  const range = buildRange(book, segment, options.checkChapterCount === false ? MAX_VERSE_SLOT : undefined);
  if (range === undefined) {
    return null;
  }

  const notes: string[] = [...range.notes];
  let confidence = 0.9;
  if (numbers.length === 0) {
    notes.push('book-only');
    confidence = 0.7;
  }
  if (trailingText) {
    notes.push('trailing-text');
  }
  if (candidates.length > 1) {
    notes.push(candidateNote(candidates, lang));
    confidence = 0.5;
  }

  const start = norm.starts[segment.start] ?? 0;
  const end = norm.ends[Math.max(segment.start, segment.end - 1)] ?? norm.sourceLength;

  const ref: Ref = {
    raw: input.slice(start, end),
    start,
    end,
    book,
    chapter: range.chapter,
    canonFrom: range.canonFrom,
    canonTo: range.canonTo,
    kind: range.kind,
    confidence,
  };
  if (range.verseFrom !== undefined) {
    ref.verseFrom = range.verseFrom;
  }
  if (range.verseTo !== undefined) {
    ref.verseTo = range.verseTo;
  }
  if (range.chapterTo !== undefined) {
    ref.chapterTo = range.chapterTo;
  }
  if (notes.length > 0) {
    ref.notes = notes;
  }
  return ref;
}

function readQueryNumbers(rest: string): QueryNumber[] | undefined {
  const numbers: QueryNumber[] = [];
  let p = 0;
  while (p < rest.length && numbers.length < 3) {
    const separator = QUERY_SEPARATOR.exec(rest.slice(p));
    let dashBefore = false;
    if (separator !== null && separator.index === 0) {
      dashBefore = separator[0].includes('-');
      p += separator[0].length;
    } else if (numbers.length > 0) {
      break;
    }
    if (p >= rest.length || !isDigit(rest.charAt(p))) {
      break;
    }
    const read = readInt(rest, p);
    if (read === undefined) {
      return undefined;
    }
    numbers.push({ value: read.value, dashBefore });
    p = read.end;
  }
  return numbers;
}

function consumedQueryLength(rest: string, count: number): number {
  let p = 0;
  let seen = 0;
  while (p < rest.length && seen < count) {
    const separator = QUERY_SEPARATOR.exec(rest.slice(p));
    if (separator !== null && separator.index === 0) {
      p += separator[0].length;
    }
    const read = readInt(rest, p);
    if (read === undefined) {
      break;
    }
    p = read.end;
    seen += 1;
  }
  return p;
}

function queryNumbersToSegment(
  numbers: readonly QueryNumber[],
  chapters: number,
): Segment | undefined {
  const base: Segment = { chapter: 1, start: 0, end: 0, implicitBook: false };
  const first = numbers[0];
  const second = numbers[1];
  const third = numbers[2];

  if (first === undefined) {
    return base;
  }
  if (chapters === 1) {
    base.chapter = 1;
    // „Jud 1,5", „3 John 1:14": Kapitel 1 mit Vers, so zitiert die App selbst („Judas 1,5",
    // Befund 2 der Analyse vom 2026-09-30). „Jud 5" und „Jud 1-5" bleiben Verse des Kapitels.
    const chapterAndVerse = first.value === 1 && second !== undefined && !second.dashBefore;
    const from = chapterAndVerse ? second : first;
    const to = chapterAndVerse ? third : second;
    base.verseFrom = from.value;
    if (to !== undefined) {
      base.verseTo = to.value;
    }
    return base;
  }
  base.chapter = first.value;
  if (second === undefined) {
    return base;
  }
  if (second.dashBefore) {
    base.chapterTo = second.value;
    if (third !== undefined) {
      base.verseTo = third.value;
    }
    return base;
  }
  base.verseFrom = second.value;
  if (third !== undefined) {
    base.verseTo = third.value;
  }
  return base;
}
