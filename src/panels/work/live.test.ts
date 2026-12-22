/** A work paragraph on air (package S6): the entry is a reference with two labels, never the text. */
import { describe, expect, it } from 'vitest';
import { cleanRunItem } from '../../live/scene/model';
import { quoteEntry } from './live';

describe('work quote entries', () => {
  it('holds the whole block by reference with author and work as labels', () => {
    const e = quoteEntry({ workId: 7, blockId: 12, title: 'De Jesu Christo servatore' }, [{ id: 7, title: 'De Jesu Christo servatore', author: 'Faustus Socinus' }]);
    expect(e).toMatchObject({ kind: 'quote', workId: 7, blockId: 12, start: null, end: null, author: 'Faustus Socinus', work: 'De Jesu Christo servatore' });
    expect(Object.keys(cleanRunItem(e)!).sort()).toEqual(['author', 'blockId', 'end', 'id', 'kind', 'start', 'work', 'workId']);
  });

  it('falls back to the menu title without the work list', () => {
    expect(quoteEntry({ workId: 9, blockId: 1, title: 'Catechesis' }, [])).toMatchObject({ author: '', work: 'Catechesis' });
  });
});
