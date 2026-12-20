import { beforeEach, describe, expect, it, vi } from 'vitest';
import { clearTranslations, translateChapter, type ParallelLoader } from './translate';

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
