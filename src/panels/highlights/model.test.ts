import { describe, expect, it } from 'vitest';
import { translate } from '../../app/i18n';
import type { MarkColor, MarkStyle } from '../../ipc/api';
import type { HighlightRow, WorkPlace } from '../../ipc/highlights';
import { refOf } from '../../app/userData';
import { anchorKey, bookLabel, clickSelect, colorName, groupRows, headCount, isProtectedAnchor, markdownList, markTitle, namesOf, nextItem, rowRef, scopeFilter, staleScope, underlineTitle } from './model';
import type { HighlightCounts } from '../../ipc/highlights';
import './texts';
import '../reader/markTexts';

const t = (key: string, vars?: Record<string, string | number>) => translate('de', key, vars);
let next = 1;

function bible(canon: number, color: MarkColor = 'yellow', style: MarkStyle = 'fill'): HighlightRow {
  return { id: next++, anchor: { type: 'bible', canonFrom: canon, canonTo: canon }, color, style, createdAt: 0, updatedAt: 0, place: null };
}

function work(slug: string, block: number, place: WorkPlace | null, color: MarkColor = 'blue'): HighlightRow {
  return { id: next++, anchor: { type: 'work', workSlug: slug, lang: 'de', blockId: block, charStart: 0, charEnd: 40 }, color, style: 'fill', createdAt: 0, updatedAt: 0, place };
}

const catechism: WorkPlace = { workId: 3, title: 'Rakauer Katechismus', author: 'Fausto Sozzini', sectionId: 9, sectionTitle: 'Von der Person Christi' };

describe('scope filters', () => {
  it('maps scopes to filters', () => {
    expect(scopeFilter('all')).toEqual({});
    expect(scopeFilter('bible')).toEqual({ kind: 'bible' });
    expect(scopeFilter('works')).toEqual({ kind: 'work' });
    expect(scopeFilter('nt').books).toEqual(Array.from({ length: 27 }, (_, i) => i + 40));
    expect(scopeFilter('ot').books).toContain(39);
    expect(scopeFilter('ot').books).not.toContain(40);
    expect(scopeFilter('book:45')).toEqual({ books: [45] });
    expect(scopeFilter('work:de:katechismus')).toEqual({ workSlug: 'katechismus', lang: 'de' });
  });
});

describe('grouping', () => {
  it('puts a heading before each book and work, with counts', () => {
    const rows = [bible(45_008_028), bible(45_008_029, 'blue'), bible(46_013_004), work('katechismus', 3, catechism), work('katechismus', 7, catechism), work('ethik', 1, null)];
    const list = groupRows(rows, 'de');
    const heads = list.filter((r) => r.kind === 'head');
    expect(heads.map((h) => [h.label, h.count])).toEqual([
      ['Römer', 2],
      ['1. Korinther', 1],
      ['Fausto Sozzini, Rakauer Katechismus', 2],
      ['ethik (de)', 1],
    ]);
    expect(list).toHaveLength(rows.length + 4);
    expect(list[0]?.kind).toBe('head');
  });

  it('is empty without rows', () => {
    expect(groupRows([], 'en')).toEqual([]);
  });
});

describe('colour names', () => {
  const names = namesOf([{ color: 'yellow', name: 'Verheißungen', updatedAt: 1 }]);
  it('shows the user name next to the colour', () => {
    expect(colorName(t, 'yellow', names)).toBe('Gelb – Verheißungen');
    expect(colorName(t, 'blue', names)).toBe('Blau');
    expect(markTitle(t, 'yellow', names)).toBe('Gelb markieren – Verheißungen');
    expect(markTitle(t, 'green', names)).toBe('Grün markieren');
    expect(underlineTitle(t, 'yellow', names)).toBe('Unterstreichen – Verheißungen');
    expect(underlineTitle(t, 'blue', names)).toBe('Unterstreichen');
  });
});

describe('Markdown export', () => {
  it('holds references and colour names, never passage text', () => {
    const names = namesOf([{ color: 'blue', name: 'Christus', updatedAt: 1 }]);
    const rows = [bible(43_003_016, 'blue'), bible(45_008_028, 'yellow', 'underline'), work('katechismus', 3, catechism)];
    const md = markdownList(rows, names, 'de', t);
    expect(md).toContain('# Markierungen');
    expect(md).toContain('## Johannes');
    expect(md).toContain('- Joh 3,16 — Blau – Christus');
    expect(md).toContain('- Röm 8,28 — Gelb (Unterstrichen)');
    expect(md).toContain('## Fausto Sozzini, Rakauer Katechismus');
    expect(md).toContain('- Von der Person Christi — Blau – Christus');
    // Rows carry no text at all, and the export adds none (e.g. John 3:16 would start with "Also hat Gott").
    expect(md).not.toMatch(/Gott|Welt|loved/);
    expect(md.split('\n').filter((l) => l.startsWith('- '))).toHaveLength(3);
  });
});

describe('selection', () => {
  const ids = [10, 11, 12, 13, 14];
  it('toggles one row', () => {
    expect([...clickSelect(new Set(), ids, 12, null, false)]).toEqual([12]);
    expect([...clickSelect(new Set([12]), ids, 12, 12, false)]).toEqual([]);
  });
  it('selects a range with shift', () => {
    expect([...clickSelect(new Set([11]), ids, 14, 11, true)].sort()).toEqual([11, 12, 13, 14]);
    expect([...clickSelect(new Set(), ids, 10, 13, true)].sort()).toEqual([10, 11, 12, 13]);
  });
});

describe('deuterocanonical books (67–86)', () => {
  it('formats references without throwing', () => {
    expect(rowRef(bible(71_003_005), 'de')).toBe('Sir 3,5');
    expect(rowRef(bible(71_003_005), 'en')).toBe('Sir 3:5');
    expect(refOf(71_003_005, 71_003_009, 'de')).toBe('Sir 3,5-9');
    expect(refOf(71_003_000, 71_003_999, 'de')).toBe('Sir 3');
    expect(refOf(71_003_005, 71_004_002, 'en')).toBe('Sir 3:5-4:2');
    expect(refOf(45_008_028, 45_008_028, 'de')).toBe('Röm 8,28');
    expect(refOf(95_001_001, 95_001_001, 'de')).toBe('95001001');
  });
  it('groups and exports them', () => {
    const rows = [bible(39_001_001), bible(71_003_005, 'green')];
    const heads = groupRows(rows, 'de').filter((r) => r.kind === 'head');
    expect(heads.map((h) => h.label)).toEqual(['Maleachi', 'Jesus Sirach']);
    const md = markdownList(rows, {}, 'de', t);
    expect(md).toContain('## Jesus Sirach');
    expect(md).toContain('- Sir 3,5 — Grün');
  });
});

describe('Polish and deuterocanonical books', () => {
  it('uses Polish book names and references', () => {
    expect(bookLabel(45, 'pl')).not.toBe(bookLabel(45, 'de'));
    expect(rowRef(bible(45_008_028), 'pl')).not.toBe(rowRef(bible(45_008_028), 'de'));
    expect(bookLabel(71, 'de')).toBe('Jesus Sirach');
    expect(bookLabel(71, 'en')).toBe('Sirach');
  });
});

describe('previews', () => {
  it('splits free and protected anchors', () => {
    const lut = { type: 'bible' as const, canonFrom: 1, canonTo: 1 };
    expect(isProtectedAnchor(lut, 'LUT1912')).toBe(false);
    expect(isProtectedAnchor(lut, 'RNT1630')).toBe(true);
    expect(isProtectedAnchor({ ...lut, version: 'RNT1630' }, 'LUT1912')).toBe(true);
    expect(isProtectedAnchor({ type: 'work', workSlug: 'k', lang: 'de', blockId: 1, charStart: 0, charEnd: 5 }, 'LUT1912')).toBe(true);
  });
  it('keys previews by anchor', () => {
    expect(anchorKey(bible(1).anchor)).toBe(anchorKey(bible(1).anchor));
    expect(anchorKey(bible(1).anchor)).not.toBe(anchorKey(bible(2).anchor));
  });
});

describe('counts and keyboard', () => {
  const counts: HighlightCounts = {
    colors: [],
    bible: 3,
    work: 2,
    books: [{ book: 45, count: 3 }],
    works: [{ workSlug: 'katechismus', lang: 'de', count: 2, workId: 3, title: 'Rakauer Katechismus' }],
  };
  it('takes heading counts from the server counts', () => {
    expect(headCount('b45', counts)).toBe(3);
    expect(headCount('wde:katechismus', counts)).toBe(2);
    expect(headCount('b1', counts)).toBeUndefined();
    expect(headCount('b45', undefined)).toBeUndefined();
  });
  it('detects a book or work scope without highlights', () => {
    expect(staleScope('book:45', counts)).toBe(false);
    expect(staleScope('book:46', counts)).toBe(true);
    expect(staleScope('work:de:katechismus', counts)).toBe(false);
    expect(staleScope('work:de:ethik', counts)).toBe(true);
    expect(staleScope('nt', counts)).toBe(false);
  });
  it('moves between rows across headings', () => {
    const list = groupRows([bible(45_008_028), bible(46_013_004)], 'de');
    // head, item, head, item
    expect(nextItem(list, 1, 1)).toBe(3);
    expect(nextItem(list, 3, -1)).toBe(1);
    expect(nextItem(list, 3, 1)).toBeNull();
    expect(nextItem(list, 1, -1)).toBeNull();
  });
});
