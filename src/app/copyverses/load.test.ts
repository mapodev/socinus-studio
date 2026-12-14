import { describe, expect, it, vi } from 'vitest';
import type { VersionInfo } from '../../ipc/api';
import { kjvVerseCount } from '../../core/bibleref';
import { copyableEditions, defaultEdition, LimitError, loadPassages, TooLongError, type LoadIo } from './load';
import { parsePassages } from './passages';

const ed = (code: string, extra: Partial<VersionInfo> = {}): VersionInfo => ({
  code,
  lang: 'de',
  title: code,
  license: '',
  attribution: '',
  protected: false,
  testaments: ['OT', 'NT'],
  module: false,
  short: code,
  ...extra,
});
const LUT = ed('LUT1912');
// RNT 1630 is a free edition (ADR 0010): the backend reports `protected: false`.
const RNT = ed('RNT1630', { lang: 'la', testaments: ['NT'] });

/** Fake IPC: free text in KJV numbering (plus `extra` ids). */
function io(extra: number[] = []): LoadIo & { calls: { passageText: string[][] } } {
  const exists = (id: number) => extra.includes(id) || (id % 1000 >= 1 && id % 1000 <= (kjvVerseCount(Math.floor(id / 1e6), Math.floor(id / 1000) % 1000) ?? 0));
  const calls = { passageText: [] as string[][] };
  return {
    calls,
    passageText: vi.fn(async (versions: string[], from: number, to: number) => {
      calls.passageText.push(versions);
      return versions.map((version) => ({
        version,
        verses: Array.from({ length: to - from + 1 }, (_, i) => from + i)
          .filter(exists)
          .map((id) => ({ canonId: id, book: Math.floor(id / 1e6), chapter: Math.floor(id / 1000) % 1000, verse: id % 1000, text: `${version} ${id % 1000}` })),
      }));
    }),
    headings: vi.fn(async () => [{ chapter: 3, verse: 16, level: 1, text: 'Gottes Liebe' }]),
  };
}

const opts = (headings = false) => ({ headings });

describe('loadPassages', () => {
  it('loads editions through passage_text, one call per chapter piece', async () => {
    const f = io();
    const r = await loadPassages(parsePassages('Joh 3,35-4,2', 'de').ranges, [LUT], opts(), f);
    expect(f.calls.passageText).toEqual([['LUT1912'], ['LUT1912']]);
    expect(r.passages[0]!.editions[0]!.verses.map((v) => v.verse)).toEqual([35, 36, 1, 2]);
  });

  it('keeps verses an edition counts beyond the KJV numbering', async () => {
    // 3 John 1 has 14 verses in the KJV, 15 in Luther.
    const f = io([64001015]);
    const r = await loadPassages(parsePassages('3Joh 1,13-14', 'de').ranges, [LUT], opts(), f);
    expect(r.passages[0]!.editions[0]!.verses.map((v) => v.verse)).toEqual([13, 14, 15]);
    const mid = await loadPassages(parsePassages('3Joh 1,12-13', 'de').ranges, [LUT], opts(), f);
    expect(mid.passages[0]!.editions[0]!.verses.map((v) => v.verse)).toEqual([12, 13]);
  });

  it('attaches section headings when asked for', async () => {
    const f = io();
    const r = await loadPassages(parsePassages('Joh 3,16-17', 'de').ranges, [LUT], opts(true), f);
    expect(r.passages[0]!.editions[0]!.verses[0]!.heading).toBe('Gottes Liebe');
    expect(r.passages[0]!.editions[0]!.verses[1]!.heading).toBeNull();
  });

  it('loads the Racovian NT in full like any free edition', async () => {
    const f = io();
    const r = await loadPassages(parsePassages('Joh 6', 'de').ranges, [LUT, RNT], opts(), f);
    expect(f.calls.passageText[0]).toEqual(['LUT1912', 'RNT1630']);
    const [lut, rnt] = r.passages[0]!.editions;
    expect(rnt!.verses).toHaveLength(lut!.verses.length);
    expect(rnt!.verses.length).toBeGreaterThan(50);
    expect(rnt!.placeholder).toBeUndefined();
  });

  it('refuses a copy whose text is too long for the clipboard', async () => {
    const f = io();
    const go = loadPassages(parsePassages('Joh 1,1-20', 'de').ranges, [LUT, RNT], { headings: false, maxChars: 50 }, f);
    await expect(go).rejects.toBeInstanceOf(TooLongError);
  });

  it('refuses copies over the limit before loading anything', async () => {
    const f = io();
    await expect(loadPassages(parsePassages('Gen 1-11', 'de').ranges, [LUT], opts(), f)).rejects.toBeInstanceOf(LimitError);
    expect(f.passageText).not.toHaveBeenCalled();
  });
});

describe('copyableEditions', () => {
  it('offers free Bibles including the Racovian NT, not modules, protected ones or the LXX files', () => {
    const list = [LUT, RNT, ed('M_LXXG'), ed('MOD_X', { module: true }), ed('OTHER', { protected: true })];
    expect(copyableEditions(list).map((v) => v.code)).toEqual(['LUT1912', 'RNT1630']);
  });
});

describe('defaultEdition', () => {
  it('starts with a free edition in the interface language', () => {
    const list = [ed('KJV', { lang: 'en' }), RNT, LUT, ed('PLBG', { lang: 'pl' })];
    expect(defaultEdition(list, 'de')?.code).toBe('LUT1912');
    expect(defaultEdition(list, 'pl')?.code).toBe('PLBG');
    expect(defaultEdition(list, 'fr')?.code).toBe('KJV');
    expect(defaultEdition([RNT], 'de')?.code).toBe('RNT1630');
  });
});
