import { describe, expect, it } from 'vitest';
import { fuzzyScore, itemScore, rankItems, type Rankable } from './rank';
import { fold, parseIntent } from './intents';

describe('fuzzyScore', () => {
  it('orders exact > prefix > word start > substring > subsequence', () => {
    const exact = fuzzyScore('notes', 'Notes')!;
    const prefix = fuzzyScore('not', 'Notes')!;
    const wordStart = fuzzyScore('guide', 'Passage guide')!;
    const substring = fuzzyScore('uide', 'Passage guide')!;
    const subseq = fuzzyScore('pgu', 'Passage guide')!;
    expect(exact).toBeGreaterThan(prefix);
    expect(prefix).toBeGreaterThan(wordStart);
    expect(wordStart).toBeGreaterThan(substring);
    expect(substring).toBeGreaterThan(subseq);
  });

  it('ignores case and diacritics', () => {
    expect(fuzzyScore('prasentation', 'Neue Präsentation')).not.toBeNull();
    expect(fuzzyScore('LOSC', 'łośc')).not.toBeNull();
    expect(fold('Udostępnij  Łaska')).toBe('udostepnij laska');
  });

  it('matches all words in any order', () => {
    expect(fuzzyScore('deck new', 'New slide deck')).not.toBeNull();
    expect(fuzzyScore('deck new', 'New slide deck')!).toBeGreaterThan(fuzzyScore('nsd', 'New slide deck')!);
  });

  it('rejects scattered or missing letters', () => {
    expect(fuzzyScore('xyz', 'Notes')).toBeNull();
    expect(fuzzyScore('aei', 'Appearance: Light')).toBeNull();
  });

  it('uses keywords with a small penalty', () => {
    const item: Rankable = { id: 'x', label: 'Folien', keywords: 'slides presentation' };
    expect(itemScore('slides', item)).toBe(fuzzyScore('slides', 'slides presentation')! - 60);
    expect(itemScore('folien', item)).toBe(1000);
  });
});

describe('rankItems', () => {
  const items: Rankable[] = [
    { id: 'open-notes', label: 'Notes' },
    { id: 'action-new-note', label: 'New note', keywords: 'notiz' },
    { id: 'open-search', label: 'Search' },
    { id: 'open-slides', label: 'Slides' },
    { id: 'ref', label: 'John 3:16', fixedScore: 1900 },
  ];

  it('drops non-matching items and keeps fixed-score items on top', () => {
    const ids = rankItems(items, 'not').map((i) => i.id);
    expect(ids[0]).toBe('ref');
    expect(ids).toContain('open-notes');
    expect(ids).toContain('action-new-note');
    expect(ids).not.toContain('open-slides');
  });

  it('boosts recently used items', () => {
    const plain = rankItems(items.slice(0, 2), 'note').map((i) => i.id);
    const boosted = rankItems(items.slice(0, 2), 'note', ['action-new-note']).map((i) => i.id);
    expect(plain).toEqual(['open-notes', 'action-new-note']);
    expect(boosted).toEqual(['action-new-note', 'open-notes']);
  });

  it('puts recent items first when the box is empty, in recency order', () => {
    const ids = rankItems(items, '', ['open-slides', 'open-search']).map((i) => i.id);
    expect(ids.slice(0, 2)).toEqual(['open-slides', 'open-search']);
    expect(ids.slice(2)).toEqual(['open-notes', 'action-new-note', 'ref']);
  });

  it('respects the limit and drops duplicate ids', () => {
    expect(rankItems([...items, { id: 'open-notes', label: 'Notes' }], 'notes')).toHaveLength(2);
    expect(rankItems(items, '', [], 2)).toHaveLength(2);
  });
});

describe('parseIntent', () => {
  it('recognises prefixes in DE, EN and PL', () => {
    expect(parseIntent('search: grace')).toEqual({ kind: 'search', rest: 'grace' });
    expect(parseIntent('suche Gnade Gottes')).toEqual({ kind: 'search', rest: 'Gnade Gottes' });
    expect(parseIntent('szukaj: łaska')).toEqual({ kind: 'search', rest: 'łaska' });
    expect(parseIntent('new slide deck from Rom 8')).toEqual({ kind: 'deck', rest: 'Rom 8' });
    expect(parseIntent('Neue Präsentation aus Röm 8')).toEqual({ kind: 'deck', rest: 'Röm 8' });
    expect(parseIntent('folien Joh 1')).toEqual({ kind: 'deck', rest: 'Joh 1' });
    expect(parseIntent('share John 3:16')).toEqual({ kind: 'share', rest: 'John 3:16' });
    expect(parseIntent('udostępnij Jn 3,16')).toEqual({ kind: 'share', rest: 'Jn 3,16' });
    expect(parseIntent('Stellenführer Joh 3')).toEqual({ kind: 'guide', rest: 'Joh 3' });
    expect(parseIntent('notiz zu Röm 8,28')).toEqual({ kind: 'note', rest: 'Röm 8,28' });
    expect(parseIntent('study G26')).toEqual({ kind: 'study', rest: 'G26' });
    expect(parseIntent('report G26')).toEqual({ kind: 'report', rest: 'G26' });
    expect(parseIntent('word study report: H430')).toEqual({ kind: 'report', rest: 'H430' });
    expect(parseIntent('Wortstudienbericht G26')).toEqual({ kind: 'report', rest: 'G26' });
    expect(parseIntent('raport ze studium słowa G26')).toEqual({ kind: 'report', rest: 'G26' });
    expect(parseIntent('share')).toEqual({ kind: 'share', rest: '' });
  });

  it('leaves references and plain words alone', () => {
    expect(parseIntent('Joh 3,16')).toBeNull();
    expect(parseIntent('Sir 1')).toBeNull();
    expect(parseIntent('sharing')).toBeNull();
    expect(parseIntent('Notizen')).toBeNull();
    expect(parseIntent('Berichte')).toBeNull();
    expect(parseIntent('s: grace')).toEqual({ kind: 'search', rest: 'grace' });
  });
});
