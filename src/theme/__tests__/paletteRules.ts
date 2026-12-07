/**
 * The documented colour rules of the palettes (header of `../colors.ts`, ported from the Socinus
 * Bible theme tests): where each token appears and which contrast or colour distance it needs
 * there. `paletteViolations` lists every broken rule of one palette; the tests assert it is empty
 * for every scheme, so a new scheme is checked without new test code. Not a test file.
 */
import type { ThemeColors } from '../colors';
import { contrast, deltaE2000, hsl, toLab } from './colorMath';

export type Token = keyof ThemeColors;

interface ContrastRule {
  foreground: Token;
  backgrounds: Token[];
  minimum: number;
}

/**
 * Reading text, Strong numbers and note marks 7:1, UI text 4.5:1, marks without text 3:1. On
 * `highlight`, Strong numbers and note marks switch to `onHighlight`.
 */
export const CONTRAST_RULES: readonly ContrastRule[] = [
  { foreground: 'text', backgrounds: ['background', 'surface', 'sheet', 'groupedBackground', 'highlight', 'accentSurface'], minimum: 7 },
  { foreground: 'strong', backgrounds: ['background', 'surface', 'sheet', 'highlight', 'accentSurface'], minimum: 7 },
  // Numbers of the mechanical alignment (ADR 0022, P5c): like `strong` in the text and the panel.
  { foreground: 'strongMechanical', backgrounds: ['background', 'surface', 'sheet', 'accentSurface', 'highlight'], minimum: 7 },
  { foreground: 'noteMark', backgrounds: ['background', 'sheet'], minimum: 7 },
  { foreground: 'onHighlight', backgrounds: ['highlight'], minimum: 7 },
  { foreground: 'onSelection', backgrounds: ['selection'], minimum: 7 },
  { foreground: 'textSecondary', backgrounds: ['background', 'surface', 'sheet', 'groupedBackground', 'highlight', 'accentSurface', 'separator'], minimum: 4.5 },
  { foreground: 'verseNumber', backgrounds: ['background', 'sheet', 'accentSurface'], minimum: 4.5 },
  { foreground: 'accent', backgrounds: ['surface', 'sheet', 'groupedBackground', 'accentSurface'], minimum: 4.5 },
  // Strong capsule of the word card: the number in `accent` on the reading ground needs 7:1.
  { foreground: 'accent', backgrounds: ['background'], minimum: 7 },
  { foreground: 'reference', backgrounds: ['surface', 'accentSurface'], minimum: 4.5 },
  { foreground: 'reference', backgrounds: ['background', 'sheet'], minimum: 7 },
  { foreground: 'noteMark', backgrounds: ['accentSurface'], minimum: 4.5 },
  { foreground: 'onAccent', backgrounds: ['accent'], minimum: 4.5 },
  { foreground: 'danger', backgrounds: ['background', 'sheet', 'groupedBackground'], minimum: 4.5 },
  { foreground: 'success', backgrounds: ['background', 'sheet', 'groupedBackground'], minimum: 4.5 },
  { foreground: 'grabber', backgrounds: ['sheet'], minimum: 3 },
  // Words of Jesus (ADR 0017): reading text 7:1, on the jumped-to verse, read-aloud ground and fields 4.5:1.
  { foreground: 'redLetter', backgrounds: ['background', 'sheet'], minimum: 7 },
  { foreground: 'redLetter', backgrounds: ['surface', 'highlight', 'accentSurface'], minimum: 4.5 },
  // Differences RNT 1630 vs Luther 1912 (Plan §14.3 D3) and ELB 1905 source brackets (G10).
  { foreground: 'difference', backgrounds: ['background', 'sheet'], minimum: 7 },
  { foreground: 'difference', backgrounds: ['surface', 'highlight', 'accentSurface'], minimum: 4.5 },
  { foreground: 'sourceBracket', backgrounds: ['background', 'sheet'], minimum: 7 },
  { foreground: 'sourceBracket', backgrounds: ['surface', 'highlight', 'accentSurface'], minimum: 4.5 },
  // Hint capsule in the panel: label on `surface` (above), pressed on `separator`.
  { foreground: 'strongMechanical', backgrounds: ['separator'], minimum: 4.5 },
];

export const MARK_TOKENS = ['markYellow', 'markGreen', 'markTeal', 'markBlue', 'markViolet'] as const satisfies readonly Token[];
export const MARK_LINE_TOKENS = ['markLineYellow', 'markLineGreen', 'markLineTeal', 'markLineBlue', 'markLineViolet'] as const satisfies readonly Token[];

/** Minimum CIEDE2000 distances: [token, others, minimum]. */
const DISTANCE_RULES: readonly [Token, readonly Token[], number][] = [
  ['strongMechanical', ['strong', 'text', 'accent', 'reference'], 15],
  ['difference', ['text', 'accent', 'reference', 'redLetter', 'strong', 'strongMechanical'], 15],
  ['sourceBracket', ['text', 'accent', 'reference', 'redLetter', 'difference', 'strong', 'strongMechanical'], 15],
  ['redLetter', ['reference', 'noteMark'], 10],
  ['redLetter', ['text'], 25],
  ['highlight', ['background', 'surface'], 10],
  ['accentSurface', ['background'], 5],
  ['accentSurface', ['highlight'], 10],
  ...MARK_TOKENS.map((m): [Token, readonly Token[], number] => [m, ['highlight', 'background'], 15]),
];

function pairs<T>(list: readonly T[]): [T, T][] {
  return list.flatMap((first, i) => list.slice(i + 1).map((second): [T, T] => [first, second]));
}

/** Every broken rule of a palette, one line each; empty when the palette is sound. */
export function paletteViolations(c: ThemeColors): string[] {
  const out: string[] = [];
  const minContrast = (fg: Token, bg: Token, minimum: number) => {
    const value = contrast(c[fg], c[bg]);
    if (value < minimum) out.push(`${fg} on ${bg}: ${value.toFixed(2)}:1 < ${minimum}:1`);
  };
  const minDistance = (a: Token, b: Token, minimum: number) => {
    const value = deltaE2000(toLab(c[a]), toLab(c[b]));
    if (value < minimum) out.push(`${a} / ${b}: ΔE00 ${value.toFixed(1)} < ${minimum}`);
  };

  for (const { foreground, backgrounds, minimum } of CONTRAST_RULES) {
    for (const background of backgrounds) minContrast(foreground, background, minimum);
  }
  // Highlight colours: text 7:1 on each, pairwise and to the search hit ΔE00 15.
  for (const mark of MARK_TOKENS) minContrast('text', mark, 7);
  for (const [a, b] of pairs(MARK_TOKENS)) minDistance(a, b, 15);
  // Underline colours (W20, ADR 0077): 3:1 on the grounds and on every highlight, pairwise ΔE00 15.
  for (const line of MARK_LINE_TOKENS) {
    for (const ground of ['background', 'sheet', ...MARK_TOKENS] as const) minContrast(line, ground, 3);
  }
  for (const [a, b] of pairs(MARK_LINE_TOKENS)) minDistance(a, b, 15);
  for (const [token, others, minimum] of DISTANCE_RULES) {
    for (const other of others) minDistance(token, other, minimum);
  }

  // Hue classes: Strong numbers in cool slate ink, references in carmine, words of Jesus pure red.
  const strong = hsl(c.strong);
  if (strong.hue < 200 || strong.hue > 240) out.push(`strong ${c.strong}: hue ${strong.hue.toFixed(0)}° outside 200°–240°`);
  const reference = hsl(c.reference);
  if (!((reference.hue <= 20 || reference.hue >= 340) && reference.saturation > 0.4)) {
    out.push(`reference ${c.reference}: not carmine (hue ${reference.hue.toFixed(0)}°, saturation ${reference.saturation.toFixed(2)})`);
  }
  const red = hsl(c.redLetter);
  if (!((red.hue < 5 || red.hue > 355) && red.saturation > 0.6)) {
    out.push(`redLetter ${c.redLetter}: not a pure red (hue ${red.hue.toFixed(0)}°, saturation ${red.saturation.toFixed(2)})`);
  }
  // Carmine belongs to the apparatus: controls are never carmine.
  if (c.accent === c.reference || c.accent === c.noteMark) out.push('accent equals carmine');
  return out;
}
