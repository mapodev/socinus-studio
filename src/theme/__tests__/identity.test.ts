/**
 * Guard against the Claude look (ported from the Socinus Bible, docs/DESIGN.md §9; ADR 0012, 0021).
 *
 * Every colour token of light, dark and black is checked:
 * 1. no tone in the cream/beige band: warm hue (HSL 30° to 60°), saturation above 8 %, lightness
 *    from 75 %;
 * 2. no tone in the terracotta/coral band: HSL 5° to 30°, saturation above 35 %;
 * 3. no neighbour of the excluded hex families: CIEDE2000 below 10 in the same colour direction
 *    (chroma C* ≥ 1.5 and hue within ± 45°; every light ground is close to the cream tones in
 *    lightness, the warm cast is what tells them apart).
 *
 * Exception (Marcin 2026-12-07): the evening palette `cream` is cream by request. Rules 1 and 3 for
 * the cream hex family do not apply to it; rule 2 and the terracotta family still do, so its
 * controls stay ultramarine and its apparatus carmine. The self-test at the end shows the rules fire.
 */
import { describe, expect, it } from 'vitest';
import { COLOR_SCHEMES, palettes, type ColorScheme, type ThemeColors } from '../colors';
import { chromaAndHue, deltaE2000, hsl, toLab } from './colorMath';

const CREAM_FAMILY: Record<string, string> = {
  '#F5F4ED': 'cream ground',
  '#FAF9F5': 'cream ground',
  '#F0EEE6': 'cream surface',
  '#FAF7F0': 'cream ground',
  '#F4F1EA': 'cream ground of generated surfaces',
};
const TERRACOTTA_FAMILY: Record<string, string> = {
  '#D97757': 'terracotta accent',
  '#C15F3C': 'terracotta accent',
  '#DA7756': 'terracotta accent',
  '#CC785C': 'terracotta accent',
};

/** Schemes allowed to use cream tones (see the header of `../colors.ts`). */
const CREAM_ALLOWED: ReadonlySet<ColorScheme> = new Set(['cream']);

const DELTA_E_LIMIT = 10;
const NEUTRAL_CHROMA = 1.5;
const SAME_DIRECTION_DEGREES = 45;

function hueDistance(first: number, second: number): number {
  const distance = Math.abs(first - second) % 360;
  return distance > 180 ? 360 - distance : distance;
}

function colorViolations(hex: string, creamAllowed = false): string[] {
  const violations: string[] = [];
  const { hue, saturation, lightness } = hsl(hex);
  if (!creamAllowed && hue >= 30 && hue <= 60 && saturation > 0.08 && lightness >= 0.75) {
    violations.push(`cream/beige band (HSL ${hue.toFixed(0)}°, ${(saturation * 100).toFixed(0)} %)`);
  }
  if (hue >= 5 && hue <= 30 && saturation > 0.35) {
    violations.push(`terracotta/coral band (HSL ${hue.toFixed(0)}°, ${(saturation * 100).toFixed(0)} %)`);
  }
  const lab = toLab(hex);
  const own = chromaAndHue(lab);
  const families = creamAllowed ? TERRACOTTA_FAMILY : { ...CREAM_FAMILY, ...TERRACOTTA_FAMILY };
  for (const [excluded, label] of Object.entries(families)) {
    const reference = toLab(excluded);
    const distance = deltaE2000(lab, reference);
    const sameDirection = own.chroma >= NEUTRAL_CHROMA && hueDistance(own.hue, chromaAndHue(reference).hue) <= SAME_DIRECTION_DEGREES;
    if (distance < DELTA_E_LIMIT && sameDirection) violations.push(`neighbour of ${excluded} (${label}), ΔE00 ${distance.toFixed(1)}`);
  }
  return violations;
}

function paletteViolations(colors: ThemeColors, creamAllowed = false): string[] {
  return Object.entries(colors).flatMap(([token, hex]) => colorViolations(hex, creamAllowed).map((v) => `${token} ${hex}: ${v}`));
}

describe.each(COLOR_SCHEMES as ColorScheme[])('colours %s', (scheme) => {
  it('stay outside the excluded colour families', () => {
    expect(paletteViolations(palettes[scheme], CREAM_ALLOWED.has(scheme))).toEqual([]);
  });
});

describe('guard self-test', () => {
  it('only the evening palette is exempt from the cream rule', () => {
    expect([...CREAM_ALLOWED]).toEqual(['cream']);
    expect(paletteViolations(palettes.cream).join('\n')).toContain('background #F4EAD7: cream/beige band');
  });

  it('detects a cream ground in light', () => {
    const violations = paletteViolations({ ...palettes.light, background: '#FAF7F0' });
    expect(violations).toEqual(
      expect.arrayContaining([
        expect.stringContaining('background #FAF7F0: cream/beige band'),
        expect.stringContaining('background #FAF7F0: neighbour of #FAF7F0 (cream ground), ΔE00 0.0'),
      ]),
    );
    expect(violations.every((v) => v.startsWith('background '))).toBe(true);
  });

  it('detects terracotta even in the cream palette', () => {
    expect(paletteViolations({ ...palettes.cream, accent: '#D97757' }, true).join()).toContain('accent #D97757: terracotta/coral band');
    expect(colorViolations('#C8603F', true).join()).toContain('neighbour of #C15F3C');
  });

  it('lets cool and neutral light grounds pass', () => {
    for (const neutral of ['#FFFFFF', '#F7F8F8', '#EEF1F2', '#F2F3F7', '#EFF1F5']) expect(colorViolations(neutral)).toEqual([]);
  });

  it('computes CIEDE2000 like the reference values of Sharma, Wu and Dalal', () => {
    expect(deltaE2000([50, 2.6772, -79.7751], [50, 0, -82.7485])).toBeCloseTo(2.0425, 4);
    expect(deltaE2000([50, 2.5, 0], [73, 25, -18])).toBeCloseTo(27.1492, 4);
    expect(deltaE2000([60.2574, -34.0099, 36.2677], [60.4626, -34.1751, 39.4387])).toBeCloseTo(1.2644, 4);
  });
});
