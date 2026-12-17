// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { useLinks } from '../store';
import { installQaBridge } from './bridge';

describe('qa bridge', () => {
  it('reads and sets the word of a link group like a click on a word does', () => {
    const q = installQaBridge();
    q.setWord('B', { testament: 'NT', strong: 26 });
    expect(useLinks.getState().word.B).toEqual({ testament: 'NT', strong: 26 });
    expect(q.word('B')).toEqual({ testament: 'NT', strong: 26 });
    // A copy: changing it does not change the store.
    q.word('B')!.strong = 1;
    expect(useLinks.getState().word.B?.strong).toBe(26);
    q.setWord('B', null);
    expect(q.word('B')).toBeNull();
  });
});
