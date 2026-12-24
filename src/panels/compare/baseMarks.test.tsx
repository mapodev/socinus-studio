// @vitest-environment happy-dom
/**
 * "Mark differences against …" in the compare panel (PLAN-1.0.0 §5.3 no. 1): a base edition marks
 * the same-language editions word by word, the other languages by lemma where both carry Strong
 * links, and says which editions it cannot mark; the word options change the marks.
 */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useLinks, useSettings } from '../../app/store';
import type { MappedVerse, VersionColumn } from '../../ipc/reader';
import type { PanelProps } from '../registry';
import { loadLinks } from './baseMarks';

const compare = vi.fn();
const parallel = vi.fn();
vi.mock('../../ipc/reader', async (orig) => ({
  ...(await orig<object>()),
  readerApi: { compare: (...a: unknown[]) => compare(...a), parallel: (...a: unknown[]) => parallel(...a) },
}));
vi.mock('../../ipc/api', async (orig) => {
  const real = await orig<{ api: object }>();
  return { ...real, inTauri: () => false, api: { ...real.api, listVersions: () => Promise.resolve([]) } };
});

const { ComparePanel } = await import('./ComparePanel');

const CANON = 43_001_001;

/** A verse with whitespace tokens; `strongs[i]` links token i (null: none). */
function verse(text: string, strongs: (number | null)[] = []): MappedVerse {
  const tokens: number[][] = [];
  let last = 0;
  for (const m of text.matchAll(/\S+/gu)) {
    tokens.push([m.index - last, m[0].length]);
    last = m.index + m[0].length;
  }
  return {
    book: 43,
    chapter: 1,
    verse: 1,
    canonIds: [CANON],
    text,
    tokensJson: JSON.stringify(tokens),
    aligns: [],
    strongs: strongs.flatMap((s, i) => (s == null ? [] : [[i, s, 0, 1000] as const])),
  };
}

const col = (version: string, lang: string, v: MappedVerse): VersionColumn => ({ version, title: version, lang, protected: false, verses: [v] });

const LUT = col('LUT1912', 'de', verse('Im Anfang war das Wort, und das Wort war bei Gott', [1722, 746, 2258, null, 3056, 2532, null, 3056, 2258, 4314, 2316]));
const ELB = col('ELB1905', 'de', verse('im Anfang war das Wort, und das Wort war mit Gott'));
const KJV = col('KJV', 'en', verse('In the beginning was the Word and the Word was with God', [1722, null, 746, 2258, null, 3056, 2532, null, 3056, 2258, 4314, 2316]));
const BSB = col('BSB', 'en', verse('In the beginning was the Word, and the Word was with God and the Word was God', [1722, null, 746, 2258, null, 3056, 2532, null, 3056, 2258, 4314, 2316, 2532, null, 3056, 2258, 2316]));
const PLBG = col('PLBG', 'pl', verse('Na początku było Słowo'));

/** The compare call returns the texts without Strong links (as the real one does). */
const plain = (c: VersionColumn): VersionColumn => ({ ...c, verses: c.verses.map((v) => ({ ...v, strongs: undefined })) });
const ALL = [LUT, ELB, KJV, BSB, PLBG];

function dockApi(params: Record<string, unknown>) {
  const api = {
    id: 'p1',
    isVisible: true,
    updateParameters: vi.fn((p: Record<string, unknown>) => rerender(p)),
    onDidVisibilityChange: () => ({ dispose: () => undefined }),
  };
  let view: ReturnType<typeof render> | null = null;
  const element = (p: Record<string, unknown>) => <ComparePanel {...({ params: p, api } as unknown as PanelProps)} />;
  const rerender = (p: Record<string, unknown>) => view?.rerender(element(p));
  view = render(element({ group: 'A', ...params }));
  return api;
}

const marksOf = (code: string) => {
  const row = screen.getByText(code, { selector: '.cmp-code' }).closest('.cmp-row')!;
  return [...row.querySelectorAll('mark')].map((m) => `${m.className.includes('cmp-by-lemma') ? '~' : ''}${m.textContent}`);
};
const countOf = (code: string) => screen.getByText(code, { selector: '.cmp-code' }).querySelector('.cmp-count')?.textContent;

const flush = () => act(async () => void (await new Promise((r) => setTimeout(r, 0))));

beforeEach(() => {
  useSettings.setState({ uiLang: 'en' });
  compare.mockReset().mockResolvedValue(ALL.map(plain));
  parallel.mockReset().mockImplementation(async (codes: string[]) => ALL.filter((c) => codes.includes(c.version)));
  act(() => useLinks.getState().setPassage('A', { book: 43, chapter: 1, verse: 1 }, { history: false }));
});
afterEach(cleanup);

describe('mark differences against a base', () => {
  it('is off by default and keeps the panel as it was', async () => {
    dockApi({});
    await flush();
    expect(screen.getByRole('combobox', { name: /Mark differences against/ })).toHaveProperty('value', '');
    expect(document.querySelectorAll('mark')).toHaveLength(0);
    expect(parallel).not.toHaveBeenCalled();
  });

  it('marks words in the same language, original words in another, and names the editions it cannot mark', async () => {
    dockApi({ diffBase: 'LUT1912' });
    await flush();
    await flush();
    expect(countOf('LUT1912')).toBe('base');
    expect(marksOf('LUT1912')).toEqual([]);
    expect(marksOf('ELB1905')).toEqual(['mit']);
    expect(countOf('ELB1905')).toBe('1 marked');
    // KJV links the same original words: nothing to mark; BSB adds "and the Word was God".
    expect(marksOf('KJV')).toEqual([]);
    expect(marksOf('BSB')).toEqual(['~and', '~Word was God']);
    expect(countOf('BSB')).toBe('4 marked');
    expect(countOf('PLBG')).toBe('not marked');
    expect(screen.getByText(/Not marked: PLBG – another language than LUT1912/)).toBeTruthy();
    expect(screen.getByText('differing word')).toBeTruthy();
    expect(screen.getByText('different original word')).toBeTruthy();
    // Not the global `.lemma` class (the lexicon's 34 px headword).
    expect(document.querySelector('.compare .lemma')).toBeNull();
    // Lemma data only for the base and the other-language editions, in one call.
    expect(parallel.mock.calls).toEqual([[['LUT1912', 'KJV', 'BSB', 'PLBG'], 43, 1]]);
  });

  it('marks KJV against BSB word by word, and the options change the marks', async () => {
    const api = dockApi({ diffBase: 'KJV' });
    await flush();
    expect(marksOf('BSB')).toEqual(['and the Word was God']);
    expect(parallel.mock.calls.map((c) => c[0])).toEqual([['KJV', 'LUT1912', 'ELB1905', 'PLBG']]);
    // Punctuation counts once the option is off: "Word," differs from "Word".
    fireEvent.click(screen.getByRole('checkbox', { name: 'Ignore punctuation' }));
    expect(api.updateParameters).toHaveBeenLastCalledWith(expect.objectContaining({ diffOptions: expect.objectContaining({ ignorePunct: false }) }));
    await flush();
    // One more word is marked (the LCS may pair the remaining words either way).
    expect(countOf('BSB')).toBe('6 marked');
    expect(marksOf('BSB').join(' ')).toContain('Word,');
  });

  it('stores the base with the panel and turns the old marks off', async () => {
    const api = dockApi({});
    await flush();
    fireEvent.change(screen.getByRole('combobox', { name: /Mark differences against/ }), { target: { value: 'ELB1905' } });
    expect(api.updateParameters).toHaveBeenLastCalledWith(expect.objectContaining({ diffBase: 'ELB1905' }));
    await flush();
    expect(marksOf('LUT1912')).toEqual(['bei']);
    // Case counts once "ignore case" is off: "Im" against "im".
    fireEvent.click(screen.getByRole('checkbox', { name: 'Ignore case' }));
    await flush();
    expect(marksOf('LUT1912')).toEqual(['Im', 'bei']);
    fireEvent.change(screen.getByRole('combobox', { name: /Mark differences against/ }), { target: { value: '' } });
    await flush();
    expect(document.querySelectorAll('mark')).toHaveLength(0);
  });

  it('turns the Greek edition marks off while a base is set', async () => {
    const tr = col('TR1550', 'grc', verse('ἐν ἀρχῇ ἦν ὁ λόγος καὶ ὁ λόγος ἦν πρὸς τὸν θεόν'));
    const na = col('SBLGNT', 'grc', verse('ἐν ἀρχῇ ἦν ὁ λόγος καὶ ὁ λόγος ἦν πρὸς τὸν κύριον'));
    compare.mockResolvedValue([LUT, ELB, tr, na].map(plain));
    dockApi({});
    await flush();
    expect(document.querySelectorAll('.cmp-diff').length).toBeGreaterThan(0);
    expect(document.querySelector('.cmp-greek')).not.toBeNull();
    fireEvent.change(screen.getByRole('combobox', { name: /Mark differences against/ }), { target: { value: 'TR1550' } });
    await flush();
    expect(document.querySelectorAll('.cmp-diff')).toHaveLength(0);
    expect(document.querySelector('.cmp-greek')).toBeNull();
    expect(marksOf('SBLGNT')).toEqual(['κύριον']);
    // A Greek base ignores accents by default.
    expect(screen.getByRole('checkbox', { name: 'Ignore accents' })).toHaveProperty('checked', true);
  });

  it('loads the links for the base’s own chapter, which may differ from the canon’s', async () => {
    // Joel 3 of the canon is chapter 4 in the base's numbering.
    const own = (c: VersionColumn): VersionColumn => ({ ...c, verses: c.verses.map((v) => ({ ...v, book: 29, chapter: 4 })) });
    compare.mockResolvedValue([own(LUT), KJV].map(plain));
    dockApi({ diffBase: 'LUT1912' });
    await flush();
    expect(parallel.mock.calls).toEqual([[['LUT1912', 'KJV'], 29, 4]]);
  });

  it('tells a failed link load apart from missing links', async () => {
    parallel.mockRejectedValue(new Error('locked'));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    dockApi({ diffBase: 'LUT1912' });
    await flush();
    await flush();
    expect(screen.getByText('Original-word links for LUT1912, KJV, BSB, PLBG could not be loaded; not compared by lemma.')).toBeTruthy();
    expect(screen.queryByText(/^Not marked:/)).toBeNull();
    // The same-language edition is still marked word by word.
    expect(marksOf('ELB1905')).toEqual(['mit']);
    warn.mockRestore();
  });

  it('keeps a protected edition from being copied while it is marked', async () => {
    compare.mockResolvedValue([LUT, { ...ELB, protected: true }].map(plain));
    dockApi({ diffBase: 'LUT1912' });
    await flush();
    const mark = screen.getByText('mit', { selector: 'mark' });
    expect(mark.closest('.cmp-text')?.classList.contains('protected')).toBe(true);
    expect(fireEvent.copy(mark)).toBe(false);
  });

  it('applies the Hebrew display options to the marked pieces', async () => {
    useSettings.setState({ hebrewVowels: false, hebrewAccents: false });
    const wlc = col('WLC', 'hbo', verse('בְּרֵאשִׁית בָּרָא אֱלֹהִים'));
    const other = col('HEB2', 'hbo', verse('בְּרֵאשִׁית עָשָׂה אֱלֹהִים'));
    compare.mockResolvedValue([wlc, other].map(plain));
    dockApi({ diffBase: 'WLC' });
    await flush();
    expect(marksOf('HEB2')).toEqual(['עשה']);
    useSettings.setState({ hebrewVowels: true, hebrewAccents: true });
  });

  it('says so when the base edition lacks the passage', async () => {
    dockApi({ diffBase: 'WLC' });
    await flush();
    expect(screen.getByText('WLC does not contain this passage; nothing is marked.')).toBeTruthy();
    // The stored base stays visible in the picker.
    expect(screen.getByRole('combobox', { name: /Mark differences against/ })).toHaveProperty('value', 'WLC');
    expect(document.querySelectorAll('mark')).toHaveLength(0);
  });
});

describe('link loading', () => {
  it('asks for at most six editions per call, the base in each, per chapter of the base, and reports failed calls', async () => {
    const codes = ['B', 'a', 'b', 'c', 'd', 'e', 'f', 'g'];
    const load = vi.fn(async (vs: string[], _book: number, chapter: number) => {
      if (vs.includes('f') && chapter === 4) throw new Error('locked');
      return vs.map((v) => ({ ...col(v, 'x', { ...verse('w', [1]), canonIds: [CANON + chapter * 1000] }) }));
    });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const r = await loadLinks(codes, [[29, 3], [29, 4]], load);
    expect(load.mock.calls.map((c) => [c[0].join(''), c[2]])).toEqual([
      ['Babcde', 3],
      ['Bfg', 3],
      ['Babcde', 4],
      ['Bfg', 4],
    ]);
    // "f" and "g" loaded in chapter 3, so nothing is reported failed.
    expect(r.failed).toEqual([]);
    expect([...r.links.get('a')!.keys()]).toEqual([`${CANON + 3000}:0`, `${CANON + 4000}:0`]);
    expect([...r.links.get('f')!.keys()]).toEqual([`${CANON + 3000}:0`]);
    const all = await loadLinks(['B', 'x'], [[43, 1]], async () => Promise.reject(new Error('locked')));
    expect(all.failed).toEqual(['B', 'x']);
    warn.mockRestore();
  });
});
