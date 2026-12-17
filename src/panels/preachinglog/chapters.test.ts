import { describe, expect, it } from 'vitest';
import type { PreachingMark } from '../../ipc/api';
import { chapterLines, chapters, description, MIN_CHAPTER_S, passageLabel, timestamp } from './chapters';

const JOHN_3_16 = 43_003_016;
const ROM_8_28 = 45_008_028;

const verse = (offsetS: number, from: number, to = from): PreachingMark => ({ offsetS, range: [from, to], label: '' });
const slide = (offsetS: number, label: string): PreachingMark => ({ offsetS, range: null, label });

describe('timestamp', () => {
  it('is HH:MM:SS with leading zeros', () => {
    expect(timestamp(0)).toBe('00:00:00');
    expect(timestamp(9)).toBe('00:00:09');
    expect(timestamp(754)).toBe('00:12:34');
  });

  it('rolls over minutes and hours', () => {
    expect(timestamp(59)).toBe('00:00:59');
    expect(timestamp(60)).toBe('00:01:00');
    expect(timestamp(3599)).toBe('00:59:59');
    expect(timestamp(3600)).toBe('01:00:00');
    expect(timestamp(3661)).toBe('01:01:01');
    expect(timestamp(36_000)).toBe('10:00:00');
    expect(timestamp(100 * 3600)).toBe('100:00:00');
  });

  it('floors fractions and clamps negative values', () => {
    expect(timestamp(12.9)).toBe('00:00:12');
    expect(timestamp(-5)).toBe('00:00:00');
  });
});

describe('passageLabel', () => {
  it('formats full references in the UI language', () => {
    expect(passageLabel([JOHN_3_16, JOHN_3_16], 'de')).toBe('Johannes 3,16');
    expect(passageLabel([JOHN_3_16, JOHN_3_16], 'en')).toBe('John 3:16');
    expect(passageLabel([JOHN_3_16, JOHN_3_16], 'pl')).toBe('Ewangelia według św. Jana 3,16');
  });

  it('writes ranges with an en dash and whole chapters without verses', () => {
    expect(passageLabel([JOHN_3_16, JOHN_3_16 + 2], 'de')).toBe('Johannes 3,16–18');
    expect(passageLabel([JOHN_3_16, JOHN_3_16 + 2], 'en')).toBe('John 3:16–18');
    expect(passageLabel([45_008_000, 45_008_999], 'de')).toBe('Römer 8');
    expect(passageLabel([45_008_000, 45_008_999], 'en')).toBe('Romans 8');
  });

  it('is empty for an id outside the canon', () => {
    expect(passageLabel([99_001_001, 99_001_001], 'de')).toBe('');
  });
});

describe('chapters', () => {
  it('writes one line per chapter: "00:12:34 Johannes 3,16"', () => {
    const list = chapters([verse(0, ROM_8_28), verse(754, JOHN_3_16)], 'de', 'Beginn');
    expect(chapterLines(list)).toBe('00:00:00 Römer 8,28\n00:12:34 Johannes 3,16');
  });

  it('localizes the references (DE, EN, PL)', () => {
    const marks = [verse(0, ROM_8_28), verse(60, JOHN_3_16)];
    expect(chapterLines(chapters(marks, 'de', 'Beginn'))).toBe('00:00:00 Römer 8,28\n00:01:00 Johannes 3,16');
    expect(chapterLines(chapters(marks, 'en', 'Start'))).toBe('00:00:00 Romans 8:28\n00:01:00 John 3:16');
    expect(chapterLines(chapters(marks, 'pl', 'Początek'))).toBe('00:00:00 List do Rzymian 8,28\n00:01:00 Ewangelia według św. Jana 3,16');
  });

  it('starts at 00:00: an intro chapter before a later first mark', () => {
    const list = chapters([verse(120, JOHN_3_16), verse(300, ROM_8_28)], 'en', 'Start');
    expect(list).toEqual([
      { offsetS: 0, title: 'Start' },
      { offsetS: 120, title: 'John 3:16' },
      { offsetS: 300, title: 'Romans 8:28' },
    ]);
  });

  it('puts a mark of the first seconds at 00:00 instead of a too short intro', () => {
    const list = chapters([verse(4, JOHN_3_16), verse(60, ROM_8_28)], 'en', 'Start');
    expect(list).toEqual([
      { offsetS: 0, title: 'John 3:16' },
      { offsetS: 60, title: 'Romans 8:28' },
    ]);
  });

  it('drops consecutive repeats but keeps a passage that comes back later', () => {
    const list = chapters([verse(0, JOHN_3_16), verse(30, JOHN_3_16), verse(60, ROM_8_28), verse(90, ROM_8_28), verse(120, JOHN_3_16)], 'de', 'Beginn');
    expect(chapterLines(list)).toBe('00:00:00 Johannes 3,16\n00:01:00 Römer 8,28\n00:02:00 Johannes 3,16');
  });

  it('keeps every chapter at least 10 seconds long: a quick change replaces the chapter before', () => {
    const list = chapters([verse(0, JOHN_3_16), verse(60, ROM_8_28), verse(65, JOHN_3_16 + 1), verse(120, JOHN_3_16 + 2)], 'en', 'Start');
    expect(list).toEqual([
      { offsetS: 0, title: 'John 3:16' },
      { offsetS: 60, title: 'John 3:17' },
      { offsetS: 120, title: 'John 3:18' },
    ]);
    for (let i = 1; i < list.length; i++) expect(list[i]!.offsetS - list[i - 1]!.offsetS).toBeGreaterThanOrEqual(MIN_CHAPTER_S);
  });

  it('accepts a chapter exactly 10 seconds after the one before', () => {
    expect(chapters([verse(0, JOHN_3_16), verse(10, ROM_8_28)], 'en', 'Start')).toHaveLength(2);
    expect(chapters([verse(0, JOHN_3_16), verse(9, ROM_8_28)], 'en', 'Start')).toEqual([{ offsetS: 0, title: 'Romans 8:28' }]);
  });

  it('does not leave two equal chapters in a row after a replacement', () => {
    // Romans at 30 s is replaced by John at 35 s, which is the chapter before: one John chapter.
    const list = chapters([verse(0, JOHN_3_16), verse(30, ROM_8_28), verse(35, JOHN_3_16), verse(90, ROM_8_28)], 'en', 'Start');
    expect(list).toEqual([
      { offsetS: 0, title: 'John 3:16' },
      { offsetS: 90, title: 'Romans 8:28' },
    ]);
  });

  it('keeps the 10 second rule over many rapid changes', () => {
    const marks = Array.from({ length: 50 }, (_, i) => verse(i * 3, JOHN_3_16 + (i % 7)));
    const list = chapters(marks, 'de', 'Beginn');
    expect(list[0]!.offsetS).toBe(0);
    for (let i = 1; i < list.length; i++) {
      expect(list[i]!.offsetS - list[i - 1]!.offsetS).toBeGreaterThanOrEqual(MIN_CHAPTER_S);
      expect(list[i]!.title).not.toBe(list[i - 1]!.title);
    }
  });

  it('drops a last chapter shorter than 10 seconds before the end', () => {
    const marks = [verse(0, JOHN_3_16), verse(60, ROM_8_28), verse(115, JOHN_3_16 + 1)];
    expect(chapters(marks, 'en', 'Start', 120)).toHaveLength(2);
    expect(chapters(marks, 'en', 'Start', 125)).toHaveLength(3);
    expect(chapters(marks, 'en', 'Start')).toHaveLength(3);
  });

  it('sorts marks by time and uses slide titles as they are', () => {
    const list = chapters([slide(120, '  Die  Liebe Gottes '), verse(0, JOHN_3_16), slide(60, 'Socinus, De Jesu Christo servatore')], 'de', 'Beginn');
    expect(list.map((c) => c.title)).toEqual(['Johannes 3,16', 'Socinus, De Jesu Christo servatore', 'Die Liebe Gottes']);
  });

  it('cuts very long titles', () => {
    const [c] = chapters([slide(0, 'x'.repeat(300))], 'de', 'Beginn');
    expect(c!.title.length).toBe(100);
    expect(c!.title.endsWith('…')).toBe(true);
  });

  it('is empty without marks and skips marks without a title', () => {
    expect(chapters([], 'de', 'Beginn')).toEqual([]);
    expect(chapters([slide(0, '   ')], 'de', 'Beginn')).toEqual([]);
  });
});

describe('description', () => {
  const labels = { passages: 'Bibelstellen', chapters: 'Kapitel' };
  const heldAt = new Date(2026, 11, 16, 10, 0).getTime();

  it('has title, date and place, full references and the chapter lines', () => {
    const list = chapters([verse(0, JOHN_3_16), verse(60, ROM_8_28), verse(120, JOHN_3_16 + 1)], 'de', 'Beginn');
    const text = description({ title: 'Gottes Liebe', place: 'Raków', heldAt, passages: [[JOHN_3_16, JOHN_3_17()], [ROM_8_28, ROM_8_28]], chapters: list }, 'de', labels);
    expect(text).toBe(
      [
        'Gottes Liebe',
        'Mittwoch, 16. Dezember 2026 · Raków',
        '',
        'Bibelstellen:',
        '• Johannes 3,16–17',
        '• Römer 8,28',
        '',
        'Kapitel:',
        '00:00:00 Johannes 3,16',
        '00:01:00 Römer 8,28',
        '00:02:00 Johannes 3,17',
      ].join('\n'),
    );
  });

  it('leaves out the chapters when YouTube would ignore them (fewer than three)', () => {
    const list = chapters([verse(0, JOHN_3_16), verse(60, ROM_8_28)], 'en', 'Start');
    const text = description({ title: 'Stream', place: '', heldAt, passages: [[JOHN_3_16, JOHN_3_16]], chapters: list }, 'en', { passages: 'Bible passages', chapters: 'Chapters' });
    expect(text).toBe('Stream\nWednesday, 16 December 2026\n\nBible passages:\n• John 3:16');
  });

  it('carries references only, in the UI language (Polish)', () => {
    const text = description({ title: 'Kazanie', place: '', heldAt, passages: [[45_008_000, 45_008_999]], chapters: [] }, 'pl', { passages: 'Fragmenty Biblii', chapters: 'Rozdziały' });
    expect(text).toContain('• List do Rzymian 8');
    expect(text).not.toContain('Rozdziały');
  });
});

function JOHN_3_17(): number {
  return JOHN_3_16 + 1;
}
