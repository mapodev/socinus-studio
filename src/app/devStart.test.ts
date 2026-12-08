import { describe, expect, it } from 'vitest';
import { parseDevStart } from './devStart';

describe('parseDevStart', () => {
  it('reads language, theme and word', () => {
    expect(parseDevStart('?lang=de&theme=dark&wordstudy=H430&dim=corpus&compare=G2962')).toEqual({
      lang: 'de',
      theme: 'dark',
      word: { testament: 'OT', strong: 430 },
      dim: 'corpus',
      compare: 'G2962',
    });
  });
  it('ignores unknown values', () => {
    expect(parseDevStart('?lang=fr&theme=pink&wordstudy=X1')).toEqual({ lang: null, theme: null, word: null, dim: null, compare: null });
  });
});
