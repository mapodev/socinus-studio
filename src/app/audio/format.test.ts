/** Times, durations, speeds and sizes of the audiobook UI (plan 1.0.0 AB3). */
import { describe, expect, it } from 'vitest';
import { formatBytes, formatClock, formatDuration, formatRate, fraction, languageName, remainingAt, whenPlayed } from './format';

describe('audiobook formats', () => {
  it('writes clock times with hours only when needed', () => {
    expect(formatClock(0)).toBe('0:00');
    expect(formatClock(65_400)).toBe('1:05');
    expect(formatClock(5_025_000)).toBe('1:23:45');
    expect(formatClock(-5)).toBe('0:00');
  });

  it('writes durations in the UI language, rounded to minutes from one minute on', () => {
    expect(formatDuration(40_000, 'de')).toBe('40 s');
    expect(formatDuration(12 * 60_000 + 20_000, 'en')).toBe('12 min');
    expect(formatDuration(2 * 3_600_000, 'de')).toBe('2 Std.');
    expect(formatDuration(5 * 3_600_000 + 45 * 60_000, 'en')).toBe('5 h 45 min');
    expect(formatDuration(9 * 3_600_000 + 24 * 60_000, 'pl')).toBe('9 godz. 24 min');
  });

  it('writes speeds with the decimals of the language', () => {
    expect(formatRate(1, 'en')).toBe('1×');
    expect(formatRate(1.25, 'en')).toBe('1.25×');
    expect(formatRate(1.25, 'de')).toBe('1,25×');
  });

  it('writes sizes in decimal units', () => {
    expect(formatBytes(512, 'en')).toBe('512 B');
    expect(formatBytes(830_000_000, 'en')).toBe('830 MB');
    expect(formatBytes(1_234_000_000, 'de')).toBe('1,2 GB');
  });

  it('counts the time left at the speed and the share heard', () => {
    expect(remainingAt(60_000, 20_000, 2)).toBe(20_000);
    expect(remainingAt(60_000, 90_000, 1)).toBe(0);
    expect(fraction(25, 100)).toBe(0.25);
    expect(fraction(5, 0)).toBe(0);
    expect(fraction(150, 100)).toBe(1);
  });

  it('says when a book was played last', () => {
    const now = new Date(2026, 11, 21, 9, 0).getTime();
    expect(whenPlayed(new Date(2026, 11, 21, 1, 0).getTime(), 'en', now)).toBe('Today');
    expect(whenPlayed(new Date(2026, 11, 20, 23, 0).getTime(), 'de', now)).toBe('Gestern');
    expect(whenPlayed(new Date(2026, 11, 17, 12, 0).getTime(), 'pl', now)).toBe('4 dni temu');
    expect(whenPlayed(new Date(2026, 10, 2, 12, 0).getTime(), 'en', now)).toMatch(/Nov/);
  });

  it('names a language in the UI language and keeps an unknown code', () => {
    expect(languageName('de', 'en')).toBe('German');
    expect(languageName('pl', 'de')).toBe('Polnisch');
    expect(languageName('en', 'pl')).toBe('Angielski');
    expect(languageName('not a code', 'en')).toBe('not a code');
  });
});
