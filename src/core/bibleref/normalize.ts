/**
 * Textnormalisierung für Parser, Pipeline und Suche.
 *
 * Schritte (in dieser Reihenfolge):
 *   1. Unicode-NFC
 *   2. `~` (LaTeX-Festabstand) und alle schmalen oder geschützten Leerzeichen
 *      (U+00A0, U+1680, U+2000-U+200A, U+202F, U+205F, U+3000) -> normales
 *      Leerzeichen. U+2006 ist die pandoc-Ausgabe von `\,`.
 *   3. `--`, `---`, `–` (Halbgeviert), `‒`, `−` -> `-`
 *      (Der Geviertstrich `—` bleibt stehen: er ist im Deutschen ein
 *      Gedankenstrich und kein Bereichszeichen.)
 *   4. typografische Anführungszeichen werden entfernt
 *
 * `normalizeWithMap` liefert zusätzlich für jede Position des Ergebnisses die
 * Position im Eingabetext, damit der Parser Zeichenbereiche im **Original**
 * zurückgeben kann.
 */

/** Ergebnis von `normalizeWithMap`. */
export interface NormalizedText {
  /** Normalisierter Text. */
  text: string;
  /** `starts[i]` ist die erste Position im Eingabetext, aus der `text[i]` entstand. */
  starts: number[];
  /** `ends[i]` ist die Position hinter den Quellzeichen von `text[i]`. */
  ends: number[];
  /** Länge des Eingabetextes. */
  sourceLength: number;
}

/**
 * Geschützte und sonstige Sonderleerzeichen, die zu ' ' werden.
 * Der ganze Block U+2000-U+200A gehört dazu: pandoc setzt den LaTeX-Befehl
 * `\,` als U+2006 (SIX-PER-EM SPACE), und genau damit schreiben die Werke das
 * Ordinal („1\,Thess 1:5"). Ohne diese Faltung wird das Ordinal abgetrennt.
 */
const SPACE_LIKE = new Set([
  ' ', // NO-BREAK SPACE
  ' ', // OGHAM SPACE MARK
  ' ', // EN QUAD
  ' ', // EM QUAD
  ' ', // EN SPACE
  ' ', // EM SPACE
  ' ', // THREE-PER-EM SPACE
  ' ', // FOUR-PER-EM SPACE
  ' ', // SIX-PER-EM SPACE  (pandoc-Ausgabe von \,)
  ' ', // FIGURE SPACE
  ' ', // PUNCTUATION SPACE
  ' ', // THIN SPACE
  ' ', // HAIR SPACE
  ' ', // NARROW NO-BREAK SPACE
  ' ', // MEDIUM MATHEMATICAL SPACE
  '　', // IDEOGRAPHIC SPACE
  '~',
]);

/** Striche, die als Bereichszeichen gelten und zu '-' werden. */
const DASH_LIKE = new Set([
  '‐', // HYPHEN
  '‑', // NON-BREAKING HYPHEN
  '‒', // FIGURE DASH
  '–', // EN DASH
  '−', // MINUS SIGN
]);

/** Typografische Anführungszeichen, die entfernt werden. */
const QUOTE_LIKE = new Set([
  '„', // „
  '“', // “
  '”', // ”
  '‟', // ‟
  '‘', // ‘
  '’', // ’
  '‚', // ‚
  '‛', // ‛
  '«', // «
  '»', // »
  '‹', // ‹
  '›', // ›
  '′', // ′
  '″', // ″
]);

const HYPHEN = '-';

const COMBINING_MARK = /\p{M}/u;

interface CharMap {
  text: string;
  starts: number[];
  ends: number[];
}

/**
 * NFC-Normalisierung mit Positionszuordnung.
 * Schneller Weg: Ist der Text bereits NFC, bleiben die Positionen gleich.
 * Sonst wird je Basiszeichen samt folgenden kombinierenden Zeichen einzeln
 * normalisiert; alle entstehenden Zeichen zeigen auf diese Gruppe.
 */
function nfcWithMap(input: string): CharMap {
  if (input.normalize('NFC') === input) {
    const starts = new Array<number>(input.length);
    const ends = new Array<number>(input.length);
    for (let i = 0; i < input.length; i += 1) {
      starts[i] = i;
      ends[i] = i + 1;
    }
    return { text: input, starts, ends };
  }

  let out = '';
  const starts: number[] = [];
  const ends: number[] = [];
  let i = 0;
  while (i < input.length) {
    const groupStart = i;
    const first = String.fromCodePoint(input.codePointAt(i) as number);
    i += first.length;
    let cluster = first;
    while (i < input.length) {
      const next = String.fromCodePoint(input.codePointAt(i) as number);
      if (!COMBINING_MARK.test(next)) {
        break;
      }
      cluster += next;
      i += next.length;
    }
    const normalized = cluster.normalize('NFC');
    for (let k = 0; k < normalized.length; k += 1) {
      starts.push(groupStart);
      ends.push(i);
    }
    out += normalized;
  }
  return { text: out, starts, ends };
}

/** Normalisiert einen Text und liefert die Positionszuordnung zum Eingabetext. */
export function normalizeWithMap(input: string): NormalizedText {
  const nfc = nfcWithMap(input);
  let out = '';
  const starts: number[] = [];
  const ends: number[] = [];

  for (let i = 0; i < nfc.text.length; i += 1) {
    const ch = nfc.text.charAt(i);
    const from = nfc.starts[i] ?? 0;
    const to = nfc.ends[i] ?? from + 1;

    if (QUOTE_LIKE.has(ch)) {
      continue;
    }
    if (SPACE_LIKE.has(ch)) {
      out += ' ';
      starts.push(from);
      ends.push(to);
      continue;
    }
    if (DASH_LIKE.has(ch) || ch === HYPHEN) {
      if (out.endsWith(HYPHEN)) {
        // Strichfolge zusammenziehen: das bereits ausgegebene '-' deckt sie mit ab.
        ends[ends.length - 1] = to;
        continue;
      }
      out += HYPHEN;
      starts.push(from);
      ends.push(to);
      continue;
    }
    out += ch;
    starts.push(from);
    ends.push(to);
  }

  return { text: out, starts, ends, sourceLength: input.length };
}

/**
 * Normalisiert einen Text (Unicode-NFC, `~`/NBSP zu Leerzeichen,
 * `--`/`–` zu `-`, typografische Anführungszeichen entfernt).
 */
export function normalizeText(input: string): string {
  return normalizeWithMap(input).text;
}

/**
 * Faltet einen Text für den Vergleich von Buchnamen und Suchbegriffen:
 * Kleinschreibung, deutsche Umlaute und ß aufgelöst, Diakritika entfernt,
 * Punkte, Bindestriche und Leerzeichen entfernt.
 */
export function foldForLookup(input: string): string {
  return normalizeText(input)
    .toLowerCase()
    .replace(/ä/g, 'ae')
    .replace(/ö/g, 'oe')
    .replace(/ü/g, 'ue')
    .replace(/ß/g, 'ss')
    .normalize('NFD')
    .replace(/\p{M}+/gu, '')
    .replace(/[.·\s'’`-]/g, '');
}
