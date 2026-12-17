/** Smart lists (B5): search rules run page by page and are bounded; descriptions in DE/EN/PL. */
import { describe, expect, it, vi } from 'vitest';
import { SMART_MAX_ITEMS, type SmartRule } from '../../ipc/api';
import { translate } from '../../app/i18n';
import { describeRule, RuleError, runSearch, searchOfSaved, verseItems, type SearchIo } from './smart';
import './texts';

const page = (ids: number[], more: boolean) => Promise.resolve({ total: 0, byBook: [], hits: ids.map((canonId) => ({ canonId })), more, protected: false, ms: 0, matches: 0 }) as never;

function io(): SearchIo & { bible: ReturnType<typeof vi.fn>; grammar: ReturnType<typeof vi.fn>; strong: ReturnType<typeof vi.fn> } {
  return { bible: vi.fn(), strong: vi.fn(), grammar: vi.fn() } as never;
}

describe('verseItems', () => {
  it('dedups, sorts and cuts at the bound', () => {
    expect(verseItems([3_001_002, 1_001_001, 3_001_002], false)).toEqual({
      anchors: [
        { type: 'bible', version: null, canonFrom: 1_001_001, canonTo: 1_001_001 },
        { type: 'bible', version: null, canonFrom: 3_001_002, canonTo: 3_001_002 },
      ],
      truncated: false,
    });
    const many = Array.from({ length: SMART_MAX_ITEMS + 3 }, (_, i) => 1_001_001 + i);
    const r = verseItems(many, false);
    expect(r.anchors).toHaveLength(SMART_MAX_ITEMS);
    expect(r.truncated).toBe(true);
  });
});

describe('runSearch', () => {
  it('runs a Bible search page by page in the saved edition until the end', async () => {
    const x = io();
    x.bible.mockReturnValueOnce(page([43_003_016, 62_004_008], true)).mockReturnValueOnce(page([45_005_008], false));
    const r = await runSearch({ kind: 'bible', query: 'Liebe', filters: { version: 'LUT1912' } }, 'KJV', x);
    expect(r.anchors.map((a) => (a.type === 'bible' ? a.canonFrom : 0))).toEqual([43_003_016, 45_005_008, 62_004_008]);
    expect(x.bible).toHaveBeenCalledTimes(2);
    expect(x.bible.mock.calls[0]![0]).toBe('LUT1912');
    expect(x.bible.mock.calls[1]![3]).toBe(100);
  });

  it('stops at the bound and marks the result truncated', async () => {
    const x = io();
    let n = 0;
    x.bible.mockImplementation(() => page(Array.from({ length: 100 }, () => 1_001_001 + n++), true));
    const r = await runSearch({ kind: 'bible', query: 'und', filters: {} }, 'KJV', x);
    expect(r.anchors).toHaveLength(SMART_MAX_ITEMS);
    expect(r.truncated).toBe(true);
    expect(x.bible).toHaveBeenCalledTimes(SMART_MAX_ITEMS / 100);
  });

  it('runs Strong and grammar searches; an unusable query is an error', async () => {
    const x = io();
    x.strong.mockReturnValue(page([40_001_001], false));
    await runSearch({ kind: 'strong', query: 'G26', filters: {} }, 'KJV', x);
    expect(x.strong.mock.calls[0]!.slice(1, 3)).toEqual(['NT', 26]);
    x.grammar.mockReturnValue(page([43_001_001], false));
    const g = await runSearch({ kind: 'grammar', query: '', filters: { grammar: { testament: 'NT', slots: [{ strongs: [3056], morph: {} }], links: [] } } }, 'KJV', x);
    expect(g.anchors).toHaveLength(1);
    await expect(runSearch({ kind: 'grammar', query: '', filters: {} }, 'KJV', x)).rejects.toBeInstanceOf(RuleError);
    await expect(runSearch({ kind: 'bible', query: '   ', filters: {} }, 'KJV', x)).rejects.toBeInstanceOf(RuleError);
  });

  it('takes only saved searches whose hits are verses', () => {
    expect(searchOfSaved({ kind: 'works', query: 'x', filters: {} })).toBeNull();
    expect(searchOfSaved({ kind: 'grammar', query: 'x', filters: {} })).toEqual({ kind: 'grammar', query: 'x', filters: {} });
  });
});

describe('describeRule', () => {
  const rules: SmartRule[] = [
    { kind: 'highlight', colors: ['yellow', 'blue'] },
    { kind: 'tag', tag: 'Trost' },
    { kind: 'author', author: 'Faustus Socinus' },
    { kind: 'search', search: { kind: 'bible', query: 'Liebe', filters: {} } },
  ];
  it.each([
    ['de', ['Markiert: Gelb, Blau', 'Notizen mit Schlagwort „Trost“', 'Zitiert von Faustus Socinus', 'Bibelsuche „Liebe“']],
    ['en', ['Highlighted: Yellow, Blue', 'Notes tagged “Trost”', 'Cited by Faustus Socinus', 'Bible search “Liebe”']],
    ['pl', ['Zaznaczone: Żółty, Niebieski', 'Notatki z tagiem „Trost”', 'Cytowane przez: Faustus Socinus', 'Wyszukiwanie biblijne „Liebe”']],
  ] as const)('%s', (lang, expected) => {
    expect(rules.map((r) => describeRule(r, (k, v) => translate(lang, k, v)))).toEqual(expected);
  });
});
