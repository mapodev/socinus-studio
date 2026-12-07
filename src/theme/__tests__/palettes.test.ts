/**
 * Every palette keeps the documented contrast classes and colour distances (header of
 * `../colors.ts`, rules in `paletteRules.ts`), and the cream evening palette keeps its character.
 */
import { describe, expect, it } from 'vitest';
import { COLOR_SCHEMES, isDarkScheme, palettes, type ColorScheme } from '../colors';
import { chromaAndHue, contrast, deltaE2000, hexToRgb, hsl, toLab } from './colorMath';
import { CONTRAST_RULES, paletteViolations } from './paletteRules';

describe('palettes', () => {
  it('cover every scheme with the same tokens', () => {
    expect(Object.keys(palettes).sort()).toEqual([...COLOR_SCHEMES].sort());
    for (const scheme of COLOR_SCHEMES) expect(Object.keys(palettes[scheme]).sort()).toEqual(Object.keys(palettes.light).sort());
  });

  it('order light to dark; only dark and black are dark schemes', () => {
    expect(COLOR_SCHEMES).toEqual(['light', 'cream', 'dark', 'black']);
    expect(COLOR_SCHEMES.filter(isDarkScheme)).toEqual(['dark', 'black']);
  });

  it.each(COLOR_SCHEMES as ColorScheme[])('%s keeps every contrast and distance rule', (scheme) => {
    expect(paletteViolations(palettes[scheme])).toEqual([]);
  });

  it('check a real number of pairs', () => {
    expect(CONTRAST_RULES.reduce((n, r) => n + r.backgrounds.length, 0)).toBeGreaterThan(60);
  });
});

describe('the rules fire', () => {
  it('on weak reading text, close highlight colours and a non-red word of Jesus', () => {
    const violations = paletteViolations({ ...palettes.cream, text: '#8A7F6E', markGreen: palettes.cream.markTeal, redLetter: '#9C4A0D' });
    expect(violations).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/^text on background: .* < 7:1$/),
        expect.stringMatching(/^markGreen \/ markTeal: ΔE00 0\.0 < 15$/),
        expect.stringMatching(/^redLetter #9C4A0D: not a pure red/),
      ]),
    );
  });
});

/** "A slightly darker white", warm and calm, for reading late (Marcin 2026-12-07). */
describe('cream (evening)', () => {
  const { cream, light } = palettes;
  const lab = (hex: string) => toLab(hex);

  it('is a light ground, a little darker than white, warm but neither yellow nor muddy', () => {
    const [l] = lab(cream.background);
    const { chroma, hue } = chromaAndHue(lab(cream.background));
    expect(l).toBeGreaterThanOrEqual(90);
    expect(l).toBeLessThanOrEqual(95);
    expect(chroma).toBeGreaterThanOrEqual(6);
    expect(chroma).toBeLessThanOrEqual(14);
    expect(hue).toBeGreaterThanOrEqual(70);
    expect(hue).toBeLessThanOrEqual(95);
  });

  it('emits less blue light and less glare than light', () => {
    const [r, , b] = hexToRgb(cream.background);
    expect(r - b).toBeGreaterThanOrEqual(24);
    expect(contrast(cream.background, '#FFFFFF')).toBeGreaterThan(1.1);
    expect(contrast(cream.text, cream.background)).toBeLessThan(contrast(light.text, light.background));
  });

  it('staggers the grounds: sheet lighter, fields and grouped ground darker than the page', () => {
    const lightness = (hex: string) => hsl(hex).lightness;
    expect(lightness(cream.sheet)).toBeGreaterThan(lightness(cream.background));
    expect(lightness(cream.groupedBackground)).toBeLessThan(lightness(cream.background));
    expect(lightness(cream.surface)).toBeLessThan(lightness(cream.background));
    expect(deltaE2000(lab(cream.sheet), lab(cream.groupedBackground))).toBeGreaterThanOrEqual(4);
  });

  it('sets the text in a warm brown-black, not pure black, at least 7:1 on every ground', () => {
    expect(cream.text).not.toBe('#000000');
    const [, a, b] = lab(cream.text);
    expect(b).toBeGreaterThan(0);
    expect(a).toBeGreaterThanOrEqual(0);
    for (const ground of ['background', 'sheet', 'surface', 'groupedBackground', 'highlight', 'accentSurface'] as const) {
      expect(contrast(cream.text, cream[ground])).toBeGreaterThanOrEqual(7);
    }
  });
});
