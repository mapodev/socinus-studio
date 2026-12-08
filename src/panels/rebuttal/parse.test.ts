import { describe, expect, it } from 'vitest';
import { MAX_PASSAGES, parseVerseList } from './parse';

const ids = (text: string, lang: 'de' | 'en' | 'pl') => parseVerseList(text, lang).passages.map((p) => [p.canonFrom, p.canonTo, p.numbering]);

describe('parseVerseList', () => {
  it('reads an English proof-text list with continuations', () => {
    const text = 'Jesus is God: John 1:1; 10:30; 20:28, Col 2:9 and Titus 2:13. Also 1 John 5:7 and Isaiah 9:6!';
    expect(ids(text, 'en')).toEqual([
      [43001001, 43001001, 'KJV'],
      [43010030, 43010030, 'KJV'],
      [43020028, 43020028, 'KJV'],
      [51002009, 51002009, 'KJV'],
      [56002013, 56002013, 'KJV'],
      [62005007, 62005007, 'KJV'],
      [23009006, 23009006, 'KJV'],
    ]);
  });

  it('reads German notation with Luther numbering', () => {
    expect(ids('Joh 1,1; 10,30; Kol 2,9 und Jes 9,5', 'de')).toEqual([
      [43001001, 43001001, 'LUT1912'],
      [43010030, 43010030, 'LUT1912'],
      [51002009, 51002009, 'LUT1912'],
      [23009005, 23009005, 'LUT1912'],
    ]);
  });

  it('reads English references in a German interface and the reverse', () => {
    expect(ids('Jn 1:1, Jn 8:58, Heb 1:8', 'de').map((x) => x[0])).toEqual([43001001, 43008058, 58001008]);
    expect(ids('Röm 9,5 und Phil 2,6-11', 'en').map((x) => x.slice(0, 2))).toEqual([
      [45009005, 45009005],
      [50002006, 50002011],
    ]);
  });

  it('reads Polish abbreviations', () => {
    const got = ids('Dowody: J 1,1; Rz 9,5; Flp 2,6-11 oraz 1 Tm 3,16', 'pl');
    expect(got).toEqual([
      [43001001, 43001001, 'PLBG'],
      [45009005, 45009005, 'PLBG'],
      [50002006, 50002011, 'PLBG'],
      [54003016, 54003016, 'PLBG'],
    ]);
  });

  it('lists a passage once and keeps the position of each find', () => {
    const r = parseVerseList('John 1:1 … and again John 1:1', 'en');
    expect(r.passages).toHaveLength(1);
    expect(r.passages[0]).toMatchObject({ raw: 'John 1:1', start: 0, end: 8 });
  });

  it('ignores text without references', () => {
    expect(ids('I have 3 points and 2 questions for you.', 'en')).toEqual([]);
    expect(ids('Kein Bibelvers hier.', 'de')).toEqual([]);
  });

  it('caps the list', () => {
    const text = Array.from({ length: 50 }, (_, i) => `Ps ${i + 1}:1`).join('; ');
    const r = parseVerseList(text, 'en');
    expect(r.passages).toHaveLength(MAX_PASSAGES);
    expect(r.truncated).toBe(true);
  });
});
