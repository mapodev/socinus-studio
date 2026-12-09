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
      open: [],
    });
  });
  it('ignores unknown values', () => {
    expect(parseDevStart('?lang=fr&theme=pink&wordstudy=X1')).toEqual({ lang: null, theme: null, word: null, dim: null, compare: null, open: [] });
  });
  it('reads panels to open', () => {
    expect(parseDevStart('?open=mybooks&open=book:{"moduleId":1}&open=Bad&open=x:{oops}').open).toEqual([
      { kind: 'mybooks', params: {} },
      { kind: 'book', params: { moduleId: 1 } },
    ]);
  });
});
