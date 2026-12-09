import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { COLOR_SCHEMES, palettes, type ThemeColors } from '../../../theme/colors';
import { contrast } from '../../../theme/contrast';
import { dictionaries, UI_LANGS } from '../../../app/i18n';
import { PRESET_IDS, PRESETS, SLOTS, presetOf } from './presets';
import './texts';

const css = readFileSync(join(__dirname, 'filters.css'), 'utf8');
const kebab = (s: string) => s.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`);

describe('slots', () => {
  it('cover the largest preset', () => {
    const most = Math.max(...PRESET_IDS.flatMap((p) => [PRESETS[p].categories.NT.length, PRESETS[p].categories.OT.length]));
    expect(SLOTS.length).toBeGreaterThanOrEqual(most);
  });

  it('are painted by filters.css with their colour and underline style', () => {
    SLOTS.forEach((s, i) => {
      const rule = new RegExp(`\\[data-vf="${i + 1}"\\] \\{([^}]*)\\}`).exec(css)?.[1] ?? '';
      expect(rule, `slot ${i + 1}`).toContain(`color: var(--c-${kebab(s.token)})`);
      expect(rule).toContain(`text-decoration-color: var(--c-${kebab(s.token)})`);
      expect(rule).toContain(`text-decoration-style: ${s.line}`);
      expect(rule.includes('text-decoration-thickness: 3px')).toBe(s.thick === true);
    });
  });

  it('differ in colour and line, so no two look alike without colour', () => {
    const looks = SLOTS.map((s) => `${s.line}${s.thick ? '-thick' : ''}`);
    expect(new Set(looks).size).toBe(SLOTS.length);
    expect(new Set(SLOTS.map((s) => s.token)).size).toBe(SLOTS.length);
  });

  // WCAG AA: coloured words are text (≥ 4.5:1) on the reading and panel grounds, the selected verse
  // (accentSurface) and the focused verse (highlight). On user marks and text-witness marks the word
  // keeps the reading colour (filters.css), only the line is coloured: a mark without text, ≥ 3:1.
  const grounds: (keyof ThemeColors)[] = ['background', 'sheet', 'surface', 'groupedBackground', 'accentSurface', 'highlight'];
  const marks: (keyof ThemeColors)[] = ['markYellow', 'markGreen', 'markTeal', 'markBlue', 'markViolet'];
  for (const scheme of COLOR_SCHEMES) {
    it(`reach AA in the ${scheme} palette`, () => {
      const p = palettes[scheme];
      for (const s of SLOTS) {
        for (const g of grounds) expect([s.token, g, contrast(p[s.token], p[g]) >= 4.5]).toEqual([s.token, g, true]);
        for (const m of marks) expect([s.token, m, contrast(p[s.token], p[m]) >= 3]).toEqual([s.token, m, true]);
      }
    });
  }

  it('give words on marks the reading colour, readable on every mark', () => {
    expect(css).toMatch(/\.rd-page \.rd-verse\.hl \[data-vf\] \{ color: inherit; \}/);
    expect(css).toMatch(/\.rd-page :is\(\.wit-tr, \.wit-na, \.wit-diff\)\[data-vf\] \{ color: var\(--c-text\); \}/);
    for (const scheme of COLOR_SCHEMES) {
      const p = palettes[scheme];
      for (const m of marks) expect([scheme, m, contrast(p.text, p[m]) >= 4.5]).toEqual([scheme, m, true]);
    }
  });

  it('keep Hebrew slot lines apart from the witness line at the mark edge', () => {
    const offset = Number(/\.rd-il-orig\.hebrew\[data-vf\][^{]*\{ text-underline-offset: ([\d.]+)em; \}/.exec(css)?.[1]);
    const pad = /\.wit-diff\)\[data-vf\]:is\(\.hebrew, :lang\(hbo\)\) \{ padding-bottom: calc\(max\(([\d.]+)em, 9px\) \+ (\d+)px\); \}/.exec(css);
    expect(offset).toBeGreaterThan(0);
    expect(pad).not.toBeNull();
    // Slot line: offset + at most 6px (double or wavy); witness line: 2px at the padded edge.
    expect(Number(pad![1])).toBeGreaterThanOrEqual(offset);
    expect(css).toContain('.ul [data-vf] { text-underline-offset: max(0.5em, 9px); }');
    expect(Number(pad![2])).toBeGreaterThanOrEqual(6 + 2);
    // Greek marks lift the slot line instead, Hebrew is excluded from that.
    expect(css).toContain(':is(.wit-tr, .wit-na, .wit-diff)[data-vf]:not(.hebrew, :lang(hbo)) { text-underline-offset: 0.1em; }');
  });

  it('keep the dotted witness line under a slot line', () => {
    expect(css).toMatch(/\.wit-diff\[data-vf\] \{ border-bottom: 2px dotted var\(--c-mark-line-violet\); \}/);
  });
});

describe('texts', () => {
  it('name every preset and category in DE, EN and PL', () => {
    const keys = ['vf.menu', 'vf.off', 'vf.onlyNt', 'vf.legend', 'vf.hint', 'undo.vfilter.set'];
    for (const p of PRESET_IDS) {
      keys.push(`vf.preset.${p}`);
      for (const c of [...PRESETS[p].categories.NT, ...PRESETS[p].categories.OT]) keys.push(`vf.cat.${c}`);
    }
    const dicts = dictionaries();
    for (const lang of UI_LANGS) for (const k of keys) expect([lang, k, typeof dicts[lang][k]]).toEqual([lang, k, 'string']);
  });

  it('keep the undo label key in the journal format', () => {
    expect('undo.vfilter.set').toMatch(/^[a-z0-9._-]+\.[a-z0-9._-]+$/);
  });
});

describe('presetOf', () => {
  it('accepts only known presets', () => {
    expect(presetOf('tense')).toBe('tense');
    expect(presetOf('bogus')).toBeNull();
    expect(presetOf(undefined)).toBeNull();
    expect(presetOf(3)).toBeNull();
  });
});
