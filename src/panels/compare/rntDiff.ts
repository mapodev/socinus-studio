/**
 * Word differences Racovian NT 1630 ↔ Luther 1912 (after `rntDiffQueries.ts`/`rntDiff/compare.ts` of
 * Socinus Bible, simplified).
 *
 * A difference is a different choice of word, not spelling or word order. Both versions are aligned
 * mechanically to the original text (`word_align`). Over the whole unit (all compared verses):
 * 1. Equal words at the same original-language word pair up.
 * 2. Equal words anywhere in the unit pair up (word order, alignment errors).
 * 3. Remaining content words (not function words) are differences.
 * "Equal" compares normalised forms (old spelling, umlauts, double letters, short endings).
 */
import { decodeTokens } from '../../core/tokens';

export interface DiffInputVerse {
  key: string;
  text: string;
  tokensJson: string;
  /** `[tokenIndex, srcWordId]`. */
  aligns: readonly (readonly [number, number])[];
}

export interface DiffToken {
  /** `${verseKey}:${tokenIndex}`. */
  id: string;
  form: string;
  lexeme: string;
  src: number[];
  content: boolean;
}

/** Normal form of a German word (old and modern spelling coincide). */
export function lexeme(form: string): string {
  return form
    .toLowerCase()
    .normalize('NFC')
    .replace(/[^a-zäöüßæœ]/g, '')
    .replace(/ß/g, 'ss')
    .replace(/[äæ]/g, 'a')
    .replace(/[öœ]/g, 'o')
    .replace(/ü/g, 'u')
    .replace(/v/g, 'u')
    .replace(/j/g, 'i')
    .replace(/y/g, 'i')
    .replace(/th/g, 't')
    .replace(/ck/g, 'k')
    .replace(/c(?=[aou])/g, 'k')
    .replace(/dt/g, 't')
    .replace(/([aeiou])h(?![aeiou])/g, '$1')
    .replace(/ie/g, 'i')
    .replace(/(.)\1+/g, '$1');
}

function differsByOne(a: string, b: string): boolean {
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  while (i < a.length && a[i] === b[i]) i += 1;
  return a.slice(i + 1) === b.slice(i + 1) || a.slice(i) === b.slice(i + 1) || a.slice(i + 1) === b.slice(i);
}

export function sameLexeme(a: string, b: string): boolean {
  if (a === b) return true;
  const [s, l] = a.length <= b.length ? [a, b] : [b, a];
  if (s.length >= 3 && l.startsWith(s) && l.length - s.length <= 2) return true;
  return s.length >= 6 && differsByOne(a, b);
}

const FUNCTION_WORDS = new Set(
  (
    'der die das des dem den ein eine einer eines einem einen kein keine und oder aber denn sondern so da dass daß ' +
    'wenn weil ob als wie auch noch nicht nun ia nein zu zum zur in im ins an am ans auf aus bei beim mit nach von vom ' +
    'vor für fur über uber unter durch gegen ohne um bis seit er sie es ihr ihm ihn ihnen sich ich du wir mich mir dich ' +
    'dir uns euch euer eure unser unsere sein seine seiner seinen seinem seines ihre ihrer ihren ihrem ihres mein meine ' +
    'meinen meinem meiner dein deine deinen deinem deiner ist war sind waren bin bist seid wird werden ward wurde hat ' +
    'haben hatte hatten habe hast welcher welche welches welchen welchem dieser diese dieses diesen diesem iener iene ' +
    'ienes was wer wo hie hier dort dar dahin daran darauf daraus darin darum davon dazu also aber doch ia ie man ' +
    'selbst sehr alle aller allen alles'
  )
    .split(/\s+/)
    .map(lexeme),
);

export function buildTokens(verses: readonly DiffInputVerse[]): DiffToken[] {
  const out: DiffToken[] = [];
  for (const v of verses) {
    let tokens;
    try {
      tokens = decodeTokens(v.tokensJson);
    } catch {
      continue;
    }
    for (const t of tokens) {
      const form = v.text.slice(t.start, t.end);
      const lx = lexeme(form);
      if (lx === '') continue;
      const src = v.aligns.filter(([ti]) => ti === t.index).map(([, w]) => w);
      for (const w of t.srcWordIds) if (!src.includes(w)) src.push(w);
      out.push({ id: `${v.key}:${t.index}`, form, lexeme: lx, src, content: !FUNCTION_WORDS.has(lx) });
    }
  }
  return out;
}

/** IDs of the differing tokens on both sides. */
export function diffTokens(a: readonly DiffToken[], b: readonly DiffToken[]): { a: Set<string>; b: Set<string> } {
  const pairedA = new Set<string>();
  const pairedB = new Set<string>();
  const tryPair = (x: DiffToken, sameSource: boolean) => {
    for (const y of b) {
      if (pairedB.has(y.id)) continue;
      if (sameSource && !x.src.some((s) => y.src.includes(s))) continue;
      if (sameLexeme(x.lexeme, y.lexeme)) {
        pairedA.add(x.id);
        pairedB.add(y.id);
        return;
      }
    }
  };
  for (const x of a) if (x.src.length > 0) tryPair(x, true);
  for (const x of a) if (!pairedA.has(x.id)) tryPair(x, false);
  return {
    a: new Set(a.filter((x) => x.content && !pairedA.has(x.id)).map((x) => x.id)),
    b: new Set(b.filter((y) => y.content && !pairedB.has(y.id)).map((y) => y.id)),
  };
}
