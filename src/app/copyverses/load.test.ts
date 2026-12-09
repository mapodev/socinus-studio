import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Anchor, VersionInfo } from '../../ipc/api';
import { kjvVerseCount } from '../../core/bibleref';
import { clearGrantedCache, copyableEditions, defaultEdition, LimitError, loadPassages, TooLongError, type LoadIo } from './load';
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
const RNT = ed('RNT1630', { protected: true, testaments: ['NT'] });

/** Fake IPC: free text in KJV numbering (plus `extra` ids); the guard grants the first 12 verses of a chapter. */
function io(extra: number[] = []): LoadIo & { calls: { passageText: string[][]; exportQuotes: Anchor[][] } } {
  const exists = (id: number) => extra.includes(id) || (id % 1000 >= 1 && id % 1000 <= (kjvVerseCount(Math.floor(id / 1e6), Math.floor(id / 1000) % 1000) ?? 0));
  const calls = { passageText: [] as string[][], exportQuotes: [] as Anchor[][] };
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
    exportQuotes: vi.fn(async (anchors: Anchor[]) => {
      calls.exportQuotes.push(anchors);
      return anchors.map((a, i) => ({ text: i < 12 ? `rnt ${a.type === 'bible' ? a.canonFrom % 1000 : 0} …` : null, citation: 'Rakower NT', protected: true, truncated: false }));
    }),
  };
}

const opts = (forCopy: boolean, headings = false) => ({ headings, forCopy, placeholder: '[RNT later]' });

beforeEach(() => clearGrantedCache());

describe('loadPassages', () => {
  it('loads free editions through passage_text, one call per chapter piece', async () => {
    const f = io();
    const r = await loadPassages(parsePassages('Joh 3,35-4,2', 'de').ranges, [LUT], opts(false), f);
    expect(f.calls.passageText).toEqual([['LUT1912'], ['LUT1912']]);
    expect(r.passages[0]!.editions[0]!.verses.map((v) => v.verse)).toEqual([35, 36, 1, 2]);
    expect(f.exportQuotes).not.toHaveBeenCalled();
    expect(r.truncated).toBe(false);
  });

  it('keeps verses an edition counts beyond the KJV numbering', async () => {
    // 3 John 1 has 14 verses in the KJV, 15 in Luther.
    const f = io([64001015]);
    const r = await loadPassages(parsePassages('3Joh 1,13-14', 'de').ranges, [LUT], opts(false), f);
    expect(r.passages[0]!.editions[0]!.verses.map((v) => v.verse)).toEqual([13, 14, 15]);
    const mid = await loadPassages(parsePassages('3Joh 1,12-13', 'de').ranges, [LUT], opts(false), f);
    expect(mid.passages[0]!.editions[0]!.verses.map((v) => v.verse)).toEqual([12, 13]);
  });

  it('attaches section headings when asked for', async () => {
    const f = io();
    const r = await loadPassages(parsePassages('Joh 3,16-17', 'de').ranges, [LUT], opts(false, true), f);
    expect(r.passages[0]!.editions[0]!.verses[0]!.heading).toBe('Gottes Liebe');
    expect(r.passages[0]!.editions[0]!.verses[1]!.heading).toBeNull();
  });

  it('never asks the guard for the preview of a protected edition', async () => {
    const f = io();
    const r = await loadPassages(parsePassages('Joh 1,1-20', 'de').ranges, [RNT], opts(false), f);
    expect(f.exportQuotes).not.toHaveBeenCalled();
    expect(f.passageText).not.toHaveBeenCalled();
    expect(r.pending).toBe(true);
    expect(r.passages[0]!.editions[0]!.placeholder).toBe('[RNT later]');
  });

  it('copies the Racovian NT only through user_export_quotes and reports the cut', async () => {
    const f = io();
    const ranges = parsePassages('Joh 1,1-20', 'de').ranges;
    const r = await loadPassages(ranges, [LUT, RNT], opts(true), f);
    // One guarded export with one anchor per verse; free text never asks for RNT.
    expect(f.calls.exportQuotes).toHaveLength(1);
    expect(f.calls.exportQuotes[0]).toHaveLength(20);
    expect(f.calls.exportQuotes[0]![0]).toEqual({ type: 'bible', version: 'RNT1630', canonFrom: 43001001, canonTo: 43001001 });
    expect(f.calls.passageText.flat()).not.toContain('RNT1630');
    const rnt = r.passages[0]!.editions[1]!;
    expect(rnt.verses).toHaveLength(12);
    expect(rnt.verses[0]!.text).toBe('rnt 1');
    expect(r.truncated).toBe(true);
    expect(r.pending).toBe(false);
    // The preview of the same passage now shows the granted text without a new guard call.
    const again = await loadPassages(ranges, [RNT], opts(false), f);
    expect(f.calls.exportQuotes).toHaveLength(1);
    expect(again.passages[0]!.editions[0]!.verses).toHaveLength(12);
  });

  it('tells verses missing from the Racovian NT apart from verses the guard withheld', async () => {
    const f = io();
    // The command names the bare edition code for a verse it cannot locate.
    f.exportQuotes = vi.fn(async (anchors: Anchor[]) =>
      anchors.map((_, i) => (i === 1 ? { text: null, citation: 'RNT1630', protected: true, truncated: false } : { text: `rnt ${i}`, citation: 'Rakower NT', protected: true, truncated: false })),
    );
    const r = await loadPassages(parsePassages('Joh 1,1-3', 'de').ranges, [RNT], opts(true), f);
    expect(r.truncated).toBe(false);
    expect(r.missing).toBe(true);
    expect(r.passages[0]!.editions[0]!.verses).toHaveLength(2);
  });

  it('does not spend the export budget when the free text alone is too long', async () => {
    const f = io();
    const go = loadPassages(parsePassages('Joh 1,1-20', 'de').ranges, [LUT, RNT], { ...opts(true), maxChars: 50 }, f);
    await expect(go).rejects.toBeInstanceOf(TooLongError);
    expect(f.exportQuotes).not.toHaveBeenCalled();
  });

  it('caps the verses asked from the guard per copy', async () => {
    const f = io();
    const r = await loadPassages(parsePassages('Joh 6', 'de').ranges, [RNT], opts(true), f);
    expect(f.calls.exportQuotes[0]).toHaveLength(50);
    expect(r.truncated).toBe(true);
  });

  it('refuses free copies over the limit before loading anything', async () => {
    const f = io();
    await expect(loadPassages(parsePassages('Gen 1-11', 'de').ranges, [LUT], opts(true), f)).rejects.toBeInstanceOf(LimitError);
    expect(f.passageText).not.toHaveBeenCalled();
  });

  it('passes guard errors on (export pause)', async () => {
    const f = io();
    f.exportQuotes = vi.fn(async () => {
      throw 'guard:exportPause:5';
    });
    await expect(loadPassages(parsePassages('Joh 1,1', 'de').ranges, [RNT], opts(true), f)).rejects.toBe('guard:exportPause:5');
  });
});

describe('copyableEditions', () => {
  it('offers free Bibles and the Racovian NT, not modules or the LXX files', () => {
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
