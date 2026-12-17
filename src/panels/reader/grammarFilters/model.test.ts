import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { dictionaries, UI_LANGS } from '../../../app/i18n';
import {
  addFilter,
  canonChapters,
  filterLabel,
  filtersOf,
  GF_PRESET_IDS,
  GF_PRESETS,
  GF_SLOTS,
  gfValue,
  hitPosition,
  hitVerses,
  MAX_FILTERS,
  mergeHits,
  presetFilter,
  queryOf,
  removeFilter,
  slotsBySource,
  stepHit,
  testamentOfBook,
  toggleFilter,
  type GrammarFilter,
} from './model';
import './texts';

const css = readFileSync(join(__dirname, 'filters.css'), 'utf8');
const kebab = (s: string) => s.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`);

const own = (name: string, tense: string): Omit<GrammarFilter, 'id' | 'on'> => ({
  name,
  grammar: { testament: 'NT', slots: [{ strongs: [], morph: { tense: [tense] } }], links: [] },
  basis: 'all',
});

function listOf(...fs: Omit<GrammarFilter, 'id' | 'on'>[]): GrammarFilter[] {
  let list: GrammarFilter[] = [];
  for (const f of fs) {
    const r = addFilter(list, f);
    if (!r.list) throw new Error(r.error);
    list = r.list;
  }
  return list;
}

describe('filtersOf (panel parameter)', () => {
  it('keeps well-formed filters and drops broken ones', () => {
    const list = filtersOf([
      { id: 'a', preset: 'aoristParticiple', name: '', grammar: GF_PRESETS.aoristParticiple, basis: 'all', on: true },
      { id: 'b', name: 'x', grammar: { testament: 'XX', slots: [] }, basis: 'all', on: true },
      'nonsense',
      null,
      { id: 'c', preset: 'bogus', name: 'own', grammar: { testament: 'NT', slots: [{ strongs: [2316], morph: { case: ['dative'] } }], links: [] }, basis: 'tr', on: false },
    ]);
    expect(list.map((f) => f.id)).toEqual(['a', 'c']);
    expect(list[0]!.preset).toBe('aoristParticiple');
    expect(list[1]).toMatchObject({ name: 'own', basis: 'tr', on: false });
    expect('preset' in list[1]!).toBe(false);
    expect(filtersOf(undefined)).toEqual([]);
    expect(filtersOf({})).toEqual([]);
  });

  it('caps the list, drops duplicates and repairs ids', () => {
    const f = (id: unknown, tense: string) => ({ id, name: tense, grammar: own(tense, tense).grammar, basis: 'all', on: true });
    const list = filtersOf([f('x', 'aorist'), f('x', 'present'), f('<bad>', 'future'), f('y', 'aorist'), f('z', 'perfect'), f('w', 'imperfect')]);
    expect(list).toHaveLength(MAX_FILTERS);
    expect(new Set(list.map((g) => g.id)).size).toBe(MAX_FILTERS);
    expect(list.map((g) => g.name)).toEqual(['aorist', 'present', 'future', 'perfect']);
    // The OT has no text basis.
    const ot = filtersOf([{ id: 'o', name: 'o', grammar: GF_PRESETS.wayyiqtol, basis: 'na' }]);
    expect(ot[0]!.basis).toBe('all');
    expect(ot[0]!.on).toBe(true);
  });

  it('survives a JSON round trip (saved with the layout)', () => {
    const list = listOf(presetFilter('aoristParticiple'), own('[pres]', 'present'));
    expect(filtersOf(JSON.parse(JSON.stringify(list)))).toEqual(list);
  });
});

describe('add, toggle, remove', () => {
  it('adds up to four filters, each switched on, and refuses more', () => {
    const list = listOf(own('a', 'aorist'), own('b', 'present'), own('c', 'future'), own('d', 'perfect'));
    expect(list.every((f) => f.on)).toBe(true);
    expect(addFilter(list, own('e', 'imperfect'))).toEqual({ list: null, error: 'full' });
  });

  it('refuses a duplicate and an empty query', () => {
    const list = listOf(presetFilter('subjunctive'));
    expect(addFilter(list, presetFilter('subjunctive')).error).toBe('duplicate');
    expect(addFilter(list, { name: 'x', grammar: GF_PRESETS.subjunctive, basis: 'all' }).error).toBe('duplicate');
    expect(addFilter(list, { name: 'x', grammar: { testament: 'NT', slots: [{ strongs: [], morph: {} }], links: [] }, basis: 'all' }).error).toBe('empty');
  });

  it('toggles and removes by id; the others keep their place (and colour)', () => {
    const list = listOf(own('a', 'aorist'), own('b', 'present'), own('c', 'future'));
    const off = toggleFilter(list, list[1]!.id);
    expect(off.map((f) => f.on)).toEqual([true, false, true]);
    expect(toggleFilter(off, list[1]!.id)[1]!.on).toBe(true);
    expect(removeFilter(list, list[0]!.id).map((f) => f.name)).toEqual(['b', 'c']);
    // A new filter after a removal gets a fresh id.
    const again = addFilter(removeFilter(list, list[0]!.id), own('d', 'perfect')).list!;
    expect(new Set(again.map((f) => f.id)).size).toBe(3);
  });
});

describe('queries and labels', () => {
  it('sends the structured query without ranges', () => {
    const [f] = listOf(presetFilter('articleTheos'));
    expect(queryOf(f!)).toEqual({
      testament: 'NT',
      basis: 'all',
      slots: [
        { strongs: [], morph: { pos: ['article'] } },
        { strongs: [2316], morph: {} },
      ],
      links: [{ kind: 'followed', distance: 0, agree: true }],
      ranges: [],
    });
    const [o] = listOf(presetFilter('wayyiqtol'));
    expect(queryOf(o!)).toMatchObject({ testament: 'OT', basis: 'all', slots: [{ morph: { form: ['wayyiqtol'] } }] });
  });

  it('names presets in the interface language and own queries by their text', () => {
    const t = (k: string) => `<${k}>`;
    expect(filterLabel({ preset: 'yhwh', name: '' }, t)).toBe('<gf.preset.yhwh>');
    expect(filterLabel({ name: '[aor ptc]' }, t)).toBe('[aor ptc]');
  });

  it('knows the testament of a book', () => {
    expect([testamentOfBook(1), testamentOfBook(39), testamentOfBook(40), testamentOfBook(66), testamentOfBook(0), testamentOfBook(67)]).toEqual(['OT', 'OT', 'NT', 'NT', null, null]);
  });

  it('every preset is a valid query of its testament', () => {
    for (const p of GF_PRESET_IDS) {
      const r = addFilter([], presetFilter(p));
      expect(r.error, p).toBeNull();
      expect(queryOf(r.list![0]!)?.testament).toBe(GF_PRESETS[p].testament);
    }
  });
});

describe('chapters, hits and navigation', () => {
  it('asks for the canon chapters of the rows (at most three)', () => {
    expect(canonChapters([43003001, 43003002, 43003036], { book: 43, chapter: 3 })).toEqual([43003]);
    // Malachi 3 in a German edition holds the KJV's Malachi 4.
    expect(canonChapters([39003018, 39004001, 39004006], { book: 39, chapter: 3 })).toEqual([39003, 39004]);
    expect(canonChapters([], { book: 19, chapter: 119 })).toEqual([19119]);
    expect(canonChapters([1001001, 1002001, 1003001, 1004001], { book: 1, chapter: 1 })).toHaveLength(3);
  });

  const hits = (canonId: number, wordIds: number[], matches = wordIds.length) => ({ canonId, wordIds, matches });

  it('merges chapters and maps words to the slots of every filter', () => {
    const m = mergeHits([
      { book: 39, chapter: 3, matches: 2, verses: [hits(39003018, [1, 2])], truncated: false },
      { book: 39, chapter: 4, matches: 1, verses: [hits(39004001, [9])], truncated: true },
    ]);
    expect(m).toEqual({ matches: 3, verses: [hits(39003018, [1, 2]), hits(39004001, [9])], truncated: true });
    const by = slotsBySource([
      { slot: 3, verses: [hits(1, [5, 6])] },
      { slot: 1, verses: [hits(1, [6, 7])] },
    ]);
    expect(by.get(6)).toEqual([1, 3]);
    expect(gfValue(by, [5])).toBe('3');
    expect(gfValue(by, [6])).toBe('1 3');
    // A translation word aligned to two original words carries the slots of both.
    expect(gfValue(by, [5, 7])).toBe('1 3');
    expect(gfValue(by, [99])).toBeUndefined();
    expect(gfValue(by, [])).toBeUndefined();
  });

  it('steps through the hit verses and wraps around', () => {
    const v = hitVerses([{ verses: [hits(43001014, [1]), hits(43001003, [2])] }, { verses: [hits(43001003, [3]), hits(43001029, [4])] }]);
    expect(v).toEqual([43001003, 43001014, 43001029]);
    expect(stepHit(v, null, 1)).toBe(43001003);
    expect(stepHit(v, null, -1)).toBe(43001029);
    expect(stepHit(v, 43001003, 1)).toBe(43001014);
    expect(stepHit(v, 43001010, 1)).toBe(43001014);
    expect(stepHit(v, 43001029, 1)).toBe(43001003);
    expect(stepHit(v, 43001014, -1)).toBe(43001003);
    expect(stepHit(v, 43001003, -1)).toBe(43001029);
    expect(stepHit([], 43001003, 1)).toBeNull();
    expect(hitPosition(v, 43001014)).toBe(2);
    expect(hitPosition(v, 43001015)).toBeNull();
    expect(hitPosition(v, null)).toBeNull();
  });
});

describe('slots', () => {
  it('one per filter, each a distinct colour and line style', () => {
    expect(GF_SLOTS).toHaveLength(MAX_FILTERS);
    expect(new Set(GF_SLOTS.map((s) => s.token)).size).toBe(MAX_FILTERS);
    expect(new Set(GF_SLOTS.map((s) => s.line)).size).toBe(MAX_FILTERS);
  });

  it('are painted by filters.css with their colour token and line style', () => {
    GF_SLOTS.forEach((s, i) => {
      const rule = new RegExp(`\\[data-gf\\^="${i + 1}"\\] \\{([^}]*)\\}`).exec(css)?.[1] ?? '';
      expect(rule, `slot ${i + 1}`).toContain(`border-bottom: 3px ${s.line} var(--c-${kebab(s.token)})`);
      expect(rule).toContain(`color-mix(in srgb, var(--c-${kebab(s.token)}) 14%, transparent)`);
    });
  });

  it('use only palette colours', () => {
    for (const m of css.matchAll(/(?:#[0-9a-f]{3,8}\b|rgba?\()/gi)) throw new Error(`literal colour ${m[0]}`);
  });
});

describe('texts', () => {
  it('exist in DE, EN and PL for every key and preset', () => {
    const dicts = dictionaries();
    const keys = Object.keys(dicts.en).filter((k) => k.startsWith('gf.'));
    expect(keys.length).toBeGreaterThan(30);
    for (const p of GF_PRESET_IDS) expect(keys).toContain(`gf.preset.${p}`);
    for (const lang of UI_LANGS) for (const k of keys) expect([lang, k, typeof dicts[lang][k]]).toEqual([lang, k, 'string']);
    for (const lang of UI_LANGS) for (const k of ['grammar.err.badChapter', 'grammar.err.wrongTestament']) expect(typeof dicts[lang][k]).toBe('string');
  });
});
