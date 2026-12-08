import { describe, expect, it } from 'vitest';
import type { ConstructionHit, ConstructionResult, WitnessVerseSummary } from '../../ipc/textcrit';
import { UI_LANGS } from '../../app/i18n';
import {
  STEPBIBLE_ATTRIBUTION,
  exportBlocks,
  exportMarkdown,
  filterVerses,
  groupText,
  hitGreek,
  hitKey,
  labelText,
  markedClasses,
  witnessClassName,
  type ExportInput,
} from './model';
import { PRESETS, presetInfo } from './presets';
import { CURATED_VARIANTS, variantFor, variantsInChapter } from './variants';

const t = (key: string, vars?: Record<string, string | number>) => (vars ? `${key}${JSON.stringify(vars)}` : key);

const v = (canonId: number, tr: number, na: number, diff: number, major = true): WitnessVerseSummary => ({ canonId, tr, na, diff, other: 0, major });
const LIST = [v(62005007, 16, 0, 0), v(62005008, 8, 0, 0), v(43001018, 0, 0, 1), v(40001010, 0, 0, 2, false), v(40006013, 0, 1, 0)];

describe('witness list', () => {
  it('filters by kind, significance and curated places', () => {
    expect(filterVerses(LIST, { kind: 'all', majorOnly: false, curatedOnly: false })).toHaveLength(5);
    expect(filterVerses(LIST, { kind: 'tr', majorOnly: false, curatedOnly: false }).map((x) => x.canonId)).toEqual([62005007, 62005008]);
    expect(filterVerses(LIST, { kind: 'na', majorOnly: false, curatedOnly: false }).map((x) => x.canonId)).toEqual([40006013]);
    expect(filterVerses(LIST, { kind: 'diff', majorOnly: true, curatedOnly: false }).map((x) => x.canonId)).toEqual([43001018]);
    expect(filterVerses(LIST, { kind: 'all', majorOnly: false, curatedOnly: true }).map((x) => x.canonId)).toEqual([62005007, 62005008, 43001018]);
  });

  it('maps classes to marks', () => {
    expect(witnessClassName('both', true)).toBe('');
    expect(witnessClassName('tr', true)).toBe('wit-tr');
    expect(witnessClassName('na', false)).toBe('wit-na wit-minor');
    expect(witnessClassName('other', true)).toBe('wit-diff');
    expect([...markedClasses('diff')].sort()).toEqual(['diff', 'other']);
    expect(markedClasses('all').has('both')).toBe(false);
  });
});

describe('curated variants', () => {
  it('covers the required places with notes in every language', () => {
    const ids = CURATED_VARIANTS.map((x) => x.id);
    expect(ids).toEqual(expect.arrayContaining(['1tim3-16', 'acts20-28', '1john5-7', 'john1-18', 'rom9-5', 'jude5']));
    for (const c of CURATED_VARIANTS) {
      for (const lang of UI_LANGS) expect(c.note[lang].length, `${c.id} ${lang}`).toBeGreaterThan(80);
      expect(c.from).toBeLessThanOrEqual(c.to);
    }
    expect(variantFor(62005008)?.id).toBe('1john5-7');
    expect(variantFor(62005009)).toBeUndefined();
    expect(variantsInChapter(54, 3).map((x) => x.id)).toEqual(['1tim3-16']);
  });
});

describe('presets', () => {
  it('match the Rust presets and are explained in every language', () => {
    expect(PRESETS.map((p) => p.id)).toEqual(['sharp', 'colwell', 'theos', 'ho-on', 'ego-eimi', 'proskyneo']);
    for (const p of PRESETS) {
      for (const lang of UI_LANGS) {
        expect(p.title[lang], p.id).toBeTruthy();
        expect(p.rule[lang].length, `${p.id} rule ${lang}`).toBeGreaterThan(100);
        expect(p.caveats[lang].length, `${p.id} caveats ${lang}`).toBeGreaterThan(100);
      }
      expect(p.examples.length).toBeGreaterThan(0);
    }
    expect(presetInfo('colwell').examples[0]![0]).toBe(43001001);
  });
});

const hit = (canonId: number, group: string, label: string | null): ConstructionHit => ({
  canonId,
  group,
  label,
  approx: false,
  witness: [],
  words: [
    { id: canonId * 10, surface: 'τοῦ', strong: 3588, morph: 'T-GSM', role: 'article', witness: 'both' },
    { id: canonId * 10 + 1, surface: 'θεοῦ', strong: 2316, morph: 'N-GSM-T', role: 'noun1', witness: 'both' },
    { id: canonId * 10 + 2, surface: 'καὶ', strong: 2532, morph: 'CONJ', role: 'kai', witness: 'both' },
    { id: canonId * 10 + 3, surface: 'σωτῆρος', strong: 4990, morph: 'N-GSM', role: 'noun2', witness: 'both' },
    { id: canonId * 10 + 4, surface: 'ἡμῶν¶', strong: 3165, morph: 'P-1GP', role: null, witness: 'both' },
  ],
});

const RESULT: ConstructionResult = {
  total: 2,
  truncated: false,
  hits: [hit(56002013, 'personal', 'G2316+G4990'), hit(61001001, 'personal', 'G2316+G4990')],
  groups: { personal: 2 },
  labels: { 'G2316+G4990': 2 },
  lemmas: { G2316: { lemma: 'θεός', gloss: 'God' }, G4990: { lemma: 'σωτήρ', gloss: 'saviour' } },
};

describe('construction labels and export', () => {
  it('labels groups, referents and lemma pairs', () => {
    expect(groupText('articular-G', t)).toBe('tc.group.articular · tc.case.G');
    expect(groupText('absolute', t)).toBe('tc.group.absolute');
    expect(labelText('christ-disputed', {}, t)).toBe('tc.ref.christ-disputed');
    expect(labelText('G2316+G4990', RESULT.lemmas, t)).toBe('θεός + σωτήρ');
    expect(labelText('G9999', RESULT.lemmas, t)).toBe('G9999');
    expect(labelText(null, {}, t)).toBe('');
  });

  it('renders the Greek of a hit without paragraph marks', () => {
    expect(hitGreek(RESULT.hits[0]!)).toBe('τοῦ θεοῦ καὶ σωτῆρος ἡμῶν');
    expect(hitGreek(RESULT.hits[0]!, true)).toBe('[τοῦ] [θεοῦ] [καὶ] [σωτῆρος] ἡμῶν');
  });

  it('exports rule, caveats, kept hits and the attribution', () => {
    const input: ExportInput = {
      preset: presetInfo('sharp'),
      basis: 'na',
      scope: 'NT',
      result: RESULT,
      excluded: new Set([hitKey(RESULT.hits[1]!)]),
      lang: 'en',
      t,
    };
    const blocks = exportBlocks(input);
    expect(blocks[1]!.text).toBe(presetInfo('sharp').rule.en);
    const bullets = blocks.filter((b) => b.kind === 'bullet');
    expect(bullets).toHaveLength(1);
    expect(bullets[0]!.text).toContain('[θεοῦ]');
    expect(bullets[0]!.text).toContain('θεός + σωτήρ');
    expect(blocks.at(-1)!.text).toBe(STEPBIBLE_ATTRIBUTION.en);
    const md = exportMarkdown(input);
    expect(md).toContain('CC BY 4.0');
    expect(md.match(/^- /gm)).toHaveLength(1);
  });
});
