import { beforeEach, describe, expect, it, vi } from 'vitest';
import { chapterOfKey, clearTranslations, translateChapter, type ParallelLoader } from './translate';

beforeEach(clearTranslations);

describe('translateChapter', () => {
  it('names the chapter of the target edition holding the start of the chapter, cached', async () => {
    const load = vi.fn<ParallelLoader>(() => Promise.resolve([{ verses: [{ book: 19, chapter: 10 }] }, { verses: [{ book: 19, chapter: 9 }, { book: 19, chapter: 9 }] }]));
    expect(await translateChapter('KJV', { book: 19, chapter: 10 }, 'VULG', load)).toEqual({ book: 19, chapter: 9 });
    expect(await translateChapter('KJV', { book: 19, chapter: 10 }, 'VULG', load)).toEqual({ book: 19, chapter: 9 });
    expect(load).toHaveBeenCalledTimes(1);
    expect(load).toHaveBeenCalledWith(['KJV', 'VULG'], 19, 10);
  });

  it('keeps the chapter within one edition without asking', async () => {
    const load = vi.fn<ParallelLoader>();
    expect(await translateChapter('KJV', { book: 1, chapter: 3 }, 'KJV', load)).toEqual({ book: 1, chapter: 3 });
    expect(load).not.toHaveBeenCalled();
  });

  it('is null when the edition lacks the passage, and fails (uncached) when the read fails', async () => {
    const empty = vi.fn<ParallelLoader>(() => Promise.resolve([{ verses: [{ book: 39, chapter: 1 }] }, { verses: [] }]));
    expect(await translateChapter('KJV', { book: 39, chapter: 1 }, 'NES1904', empty)).toBeNull();
    const failing = vi.fn<ParallelLoader>(() => Promise.reject(new Error('busy')));
    await expect(translateChapter('KJV', { book: 43, chapter: 3 }, 'LUT1912', failing)).rejects.toThrow('busy');
    const ok = vi.fn<ParallelLoader>(() => Promise.resolve([{ verses: [] }, { verses: [{ book: 43, chapter: 3 }] }]));
    expect(await translateChapter('KJV', { book: 43, chapter: 3 }, 'LUT1912', ok)).toEqual({ book: 43, chapter: 3 });
  });
});

describe('chapterOfKey', () => {
  it('names the chapter of the edition that holds a KJV verse, read from its KJV chapter, cached', async () => {
    // KJV Joel 2:28–32 = Hebrew Joel 3:1–5.
    const wlc = [...Array.from({ length: 27 }, (_, i) => ({ book: 29, chapter: 2, canonIds: [29_002_001 + i] })), ...Array.from({ length: 5 }, (_, i) => ({ book: 29, chapter: 3, canonIds: [29_002_028 + i] }))];
    const load = vi.fn<ParallelLoader>(() => Promise.resolve([{ verses: [] }, { verses: wlc }]));
    expect(await chapterOfKey('WLC', 29_002_030, load)).toEqual({ book: 29, chapter: 3 });
    expect(await chapterOfKey('WLC', 29_002_030, load)).toEqual({ book: 29, chapter: 3 });
    expect(await chapterOfKey('WLC', 29_002_010, load)).toEqual({ book: 29, chapter: 2 });
    expect(load).toHaveBeenCalledTimes(2);
    expect(load).toHaveBeenCalledWith(['KJV', 'WLC'], 29, 2);
  });

  it('answers the KJV itself without asking; null for a verse the edition lacks', async () => {
    const none = vi.fn<ParallelLoader>();
    expect(await chapterOfKey('KJV', 44_008_037, none)).toEqual({ book: 44, chapter: 8 });
    expect(none).not.toHaveBeenCalled();
    const nes = vi.fn<ParallelLoader>(() => Promise.resolve([{ verses: [] }, { verses: [{ book: 44, chapter: 8, canonIds: [44_008_036] }, { book: 44, chapter: 8, canonIds: [44_008_038] }] }]));
    expect(await chapterOfKey('NES1904', 44_008_037, nes)).toBeNull();
  });
});
