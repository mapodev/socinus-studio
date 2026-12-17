// @vitest-environment happy-dom
/** The search source of the palette: book names follow the UI language; each box cancels only its own queries. */
import { afterEach, describe, expect, it, vi } from 'vitest';

const calls = vi.hoisted(() => ({ listBooks: 0 }));

vi.mock('../../ipc/api', async (original) => {
  const real = await original<typeof import('../../ipc/api')>();
  return {
    ...real,
    inTauri: () => true,
    api: {
      ...real.api,
      listBooks: async () => {
        calls.listBooks++;
        return [{ book: 43, nameDe: 'Johannes', nameEn: 'John', nameLocal: null }];
      },
      searchAll: async () => ({
        bible: { hits: [{ canonId: 43001001, book: 43, chapter: 1, verse: 1, segs: [{ t: 'Im Anfang war das Wort' }] }] },
        works: { hits: [] },
        lexicon: [],
      }),
    },
  };
});

// only the search source itself (the saved-search source registers in its own module)
vi.mock('./saved/palette', () => ({}));

const { names } = await import('./paletteSource');
const { sources } = await import('../../app/palette/sources');
const { useSettings } = await import('../../app/store');

afterEach(() => vi.useRealTimers());

describe('palette search source', () => {
  it('keeps book names per UI language', async () => {
    expect((await names('BSB', 'de')).get(43)).toBe('Johannes');
    expect((await names('BSB', 'en')).get(43)).toBe('John');
    const before = calls.listBooks;
    await names('BSB', 'de');
    expect(calls.listBooks).toBe(before);
  });

  it('answers two boxes searching at once; only the aborted query comes back empty', async () => {
    useSettings.setState({ uiLang: 'en' });
    const source = sources[sources.length - 1]!;
    const a = new AbortController();
    const b = new AbortController();
    const c = new AbortController();
    const first = Promise.resolve(source('John 1', a.signal));
    const second = Promise.resolve(source('Word', b.signal));
    const third = Promise.resolve(source('Wor', c.signal));
    c.abort();
    const [x, y, z] = await Promise.all([first, second, third]);
    expect(x.length).toBeGreaterThan(0);
    expect(y.length).toBeGreaterThan(0);
    expect(y[0]!.label).toMatch(/^John 1,1/);
    expect(z).toEqual([]);
  });
});
