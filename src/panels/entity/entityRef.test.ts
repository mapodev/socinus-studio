import { describe, expect, it } from 'vitest';
import { parseEntity } from './entityRef';

describe('entity params', () => {
  it('parses words with testament', () => {
    expect(parseEntity('word', 'G3056')).toEqual({ kind: 'word', id: 'G3056', testament: 'NT', number: 3056 });
    expect(parseEntity('word', 'h430')).toEqual({ kind: 'word', id: 'H430', testament: 'OT', number: 430 });
    expect(parseEntity('word', 'X1')).toBeNull();
  });

  it('parses works, books and authors', () => {
    expect(parseEntity('work', '12')).toEqual({ kind: 'work', id: '12', number: 12 });
    expect(parseEntity('book', 43)).toEqual({ kind: 'book', id: '43', number: 43 });
    expect(parseEntity('book', '67')).toBeNull();
    expect(parseEntity('author', ' Fausto Sozzini ')).toEqual({ kind: 'author', id: 'Fausto Sozzini' });
  });

  it('rejects unknown kinds and empty ids', () => {
    expect(parseEntity('person', 'x')).toBeNull();
    expect(parseEntity('work', '')).toBeNull();
    expect(parseEntity(undefined, '1')).toBeNull();
  });
});
