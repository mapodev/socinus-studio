/**
 * WCAG 2.2 AA contrast of the `--c-*` palettes as Socinus Studio uses them (0.8): every text colour
 * on every ground it appears on ≥ 4.5:1, controls and focus rings without text ≥ 3:1, in every
 * palette of `COLOR_SCHEMES` (new schemes are covered automatically). Pairs with CSS opacity are checked with the blended colour the screen shows.
 * Decorative tokens (separator, marginRule, shadow) and disabled controls are exempt (WCAG 1.4.3).
 */
import { describe, expect, it } from 'vitest';
import { COLOR_SCHEMES, palettes, type ThemeColors } from './colors';
import { blend, contrast } from './contrast';

type Token = keyof ThemeColors;

const TEXT = 4.5;
const UI = 3;

const GROUNDS: Token[] = ['background', 'groupedBackground', 'surface', 'sheet'];
const TEXT_TOKENS: Token[] = ['text', 'textSecondary', 'accent', 'reference', 'noteMark', 'verseNumber', 'strong', 'strongMechanical', 'danger', 'success', 'redLetter', 'difference', 'sourceBracket'];
const MARKS: Token[] = ['markYellow', 'markGreen', 'markTeal', 'markBlue', 'markViolet'];
const MARK_LINES: Token[] = ['markLineYellow', 'markLineGreen', 'markLineTeal', 'markLineBlue', 'markLineViolet'];

interface Pair {
  name: string;
  fg: (c: ThemeColors) => string;
  bg: (c: ThemeColors) => string;
  min: number;
}

const tok = (t: Token) => (c: ThemeColors) => c[t];
const pairs: Pair[] = [];
const add = (fg: Token, bg: Token, min: number) => pairs.push({ name: `${fg} on ${bg}`, fg: tok(fg), bg: tok(bg), min });

// Text on the four grounds.
for (const fg of TEXT_TOKENS) for (const bg of GROUNDS) add(fg, bg, TEXT);
// Text on tinted surfaces where the app puts it.
for (const fg of ['accent', 'reference', 'text'] as Token[]) add(fg, 'accentSurface', TEXT); // buttons, sermon chips
add('onAccent', 'accent', TEXT);
add('onSelection', 'selection', TEXT);
for (const fg of ['text', 'onHighlight', 'reference', 'strong', 'redLetter'] as Token[]) add(fg, 'highlight', TEXT); // hits, tapped word
// Highlighted verses: reading text, and the verse number, which switches to `text` on a mark
// (marks.css) because `verseNumber` on the mark colours stays under 4.5:1.
for (const m of MARKS) add('text', m, TEXT);
// Controls and marks without text.
for (const bg of [...GROUNDS, 'accentSurface'] as Token[]) add('accent', bg, UI); // focus ring, switches
add('grabber', 'sheet', UI);
for (const l of MARK_LINES) for (const bg of ['background', 'sheet'] as Token[]) add(l, bg, UI); // underline marks

// Faded text in Studio CSS (opacity over its ground), see the selectors named.
const faded = (name: string, fg: Token, bg: Token, alpha: number, min: number) =>
  pairs.push({ name: `${name}: ${fg} ${alpha * 100} % on ${bg}`, fg: (c) => blend(c[fg], c[bg], alpha), bg: tok(bg), min });
// (.home-build, .map-place text and .rd-il-src.cand were faded too; since 0.8 they use plain
// `textSecondary`, covered above.)
faded('.fmt small', 'text', 'background', 0.75, TEXT);
faded('.fmt.on small', 'onSelection', 'selection', 0.75, TEXT);
faded('.sermon-chip-x', 'reference', 'accentSurface', 0.8, UI);
faded('.study-q-tools', 'textSecondary', 'background', 0.7, UI);
faded('.entry-actions', 'textSecondary', 'background', 0.7, UI);

describe('palette contrast (WCAG AA)', () => {
  it('checks a meaningful set of pairs', () => {
    expect(pairs.length).toBeGreaterThan(80);
  });

  for (const scheme of COLOR_SCHEMES) {
    it(`meets AA in ${scheme}`, () => {
      const c = palettes[scheme];
      const failing = pairs
        .map((p) => ({ p, ratio: contrast(p.fg(c), p.bg(c)) }))
        .filter(({ p, ratio }) => ratio < p.min)
        .map(({ p, ratio }) => `${p.name}: ${ratio.toFixed(2)} < ${p.min}`);
      expect(failing).toEqual([]);
    });
  }

  it('computes WCAG ratios correctly', () => {
    expect(contrast('#000000', '#FFFFFF')).toBeCloseTo(21, 5);
    expect(contrast('#FFFFFF', '#FFFFFF')).toBeCloseTo(1, 5);
    expect(contrast('#767676', '#FFFFFF')).toBeCloseTo(4.54, 2);
    expect(blend('#000000', '#FFFFFF', 0.5)).toBe('#808080');
  });
});
