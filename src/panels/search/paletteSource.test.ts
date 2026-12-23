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
        lexicon: [{ testament: 'NT', number: 26, lemma: 'ἀγάπη', translit: 'agapē', gloss: { text: 'love', lang: 'en', fallback: false } }],
      }),
    },
  };
});

// only the search source itself (the saved-search source registers in its own module)
vi.mock('./saved/palette', () => ({}));

const { names } = await import('./paletteSource');
const { sources } = await import('../../app/palette/sources');
const { useLinks, useSettings } = await import('../../app/store');
const { setDockApi } = await import('../../app/workspaceApi');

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
    expect(y[0]!.label).toMatch(/^John 1:1 –/);
    expect(z).toEqual([]);
  });

  it('shows a lexicon hit also when the open lexicon follows another link group', async () => {
    const hits = await sources[sources.length - 1]!('love', new AbortController().signal);
    const panel = { params: { group: 'B' } as Record<string, unknown>, api: { component: 'lexicon', updateParameters: (p: Record<string, unknown>) => void (panel.params = p), setActive: () => {} } };
    setDockApi({ panels: [panel] } as never);
    hits.find((i) => i.label.includes('ἀγάπη'))!.run();
    setDockApi(null);
    expect(useLinks.getState().word.A).toEqual({ testament: 'NT', strong: 26 });
    expect(panel.params.group).toBe('A');
  });
});
