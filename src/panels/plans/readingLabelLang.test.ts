import { describe, expect, it } from 'vitest';
import { readingLabel } from './plans';
import { refLabel } from '../work/refs';
import { formatReference } from '../../core/bibleref';

const JOHN_3_16 = 43_003_016;

describe('book abbreviations follow the UI language', () => {
  it('readingLabel uses the Polish forms for pl, German for de, English for en', () => {
    for (const lang of ['de', 'en', 'pl'] as const) {
      expect(readingLabel([JOHN_3_16, JOHN_3_16], lang)).toBe(formatReference(JOHN_3_16, JOHN_3_16, lang, 'short'));
    }
    expect(readingLabel([JOHN_3_16, JOHN_3_16], 'pl')).toBe('J 3,16');
  });
  it('refLabel uses the Polish forms for pl', () => {
    for (const lang of ['de', 'en', 'pl'] as const) {
      expect(refLabel(JOHN_3_16, JOHN_3_16, lang)).toBe(formatReference(JOHN_3_16, JOHN_3_16, lang, 'short'));
    }
  });
});
