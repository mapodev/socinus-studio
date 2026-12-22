// @vitest-environment happy-dom
/**
 * Audiobooks in the one box (plan 1.0.0 §4.3 acceptance 2, AB3): a book by title or author, a
 * chapter by its title (plays from there and shows it), nothing for short queries.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const books = vi.hoisted(() => ({ list: vi.fn(), get: vi.fn() }));
const player = vi.hoisted(() => ({ play: vi.fn() }));
vi.mock('../../ipc/api', async (orig) => {
  const real = await orig<typeof import('../../ipc/api')>();
  return {
    ...real,
    inTauri: () => true,
    audiobooksApi: { ...real.audiobooksApi, ...books },
    audiobookPlayerApi: { ...real.audiobookPlayerApi, ...player },
    listenUserDataChanged: () => Promise.resolve(() => undefined),
  };
});
const workspace = vi.hoisted(() => ({ openPanel: vi.fn() }));
vi.mock('../../app/workspaceApi', async (orig) => ({ ...(await orig<typeof import('../../app/workspaceApi')>()), openPanel: workspace.openPanel }));

const { default: audiobookItems, matchChapters } = await import('./palette');
const { invalidateLibrary } = await import('../../app/audio/library');
const { useSettings } = await import('../../app/store');

const book = (id: string, title: string, author: string, chapters: number, missing = false) => ({ id, title, author, chapters, missing, updatedAt: 1 });

beforeEach(() => {
  books.list.mockReset().mockResolvedValue([book('b1', 'Racovian Catechism', 'Valentin Schmalz', 3), book('b2', 'O Kościele', 'Faust Socyn', 1)]);
  books.get.mockReset().mockResolvedValue({
    chapters: [
      { title: 'Preface', globalStartMs: 0 },
      { title: 'Of the Holy Scripture', globalStartMs: 600_000 },
      { title: 'Of the Way of Salvation', globalStartMs: 1_800_000 },
    ],
  });
  player.play.mockReset().mockResolvedValue({ id: 'b1', status: 'playing' });
  workspace.openPanel.mockReset();
  useSettings.setState({ uiLang: 'en' });
  invalidateLibrary();
});

describe('audiobooks in the one box', () => {
  it('finds a book by title or author, accents ignored, and opens its page', async () => {
    const items = await audiobookItems('koscie');
    expect(items.map((i) => i.label)).toEqual(['O Kościele – Faust Socyn']);
    expect(items[0]!.hint).toBe('Audiobook');
    items[0]!.run();
    expect(workspace.openPanel).toHaveBeenCalledWith('audiobooks', expect.objectContaining({ bookId: 'b2' }), { reuse: true });
  });

  it('finds a chapter by its title, plays from there and shows it', async () => {
    const items = await audiobookItems('holy scripture');
    const chapter = items.find((i) => i.hint === 'Audiobook chapter')!;
    expect(chapter.label).toBe('Of the Holy Scripture · Racovian Catechism');
    chapter.run();
    expect(player.play).toHaveBeenCalledWith('b1', 600_000);
    expect(workspace.openPanel).toHaveBeenCalledWith('audiobooks', expect.objectContaining({ bookId: 'b1', chapter: 1 }), { reuse: true });
    // Books with one chapter are not read; the details are read once per book version.
    expect(books.get).not.toHaveBeenCalledWith('b2');
    const reads = books.get.mock.calls.length;
    await audiobookItems('salvation');
    expect(books.get.mock.calls.length).toBe(reads);
  });

  it('does not start a book whose files are missing, and ignores short queries', async () => {
    books.list.mockResolvedValue([book('b1', 'Racovian Catechism', 'Valentin Schmalz', 3, true)]);
    const items = await audiobookItems('preface');
    items.find((i) => i.hint === 'Audiobook chapter')!.run();
    expect(player.play).not.toHaveBeenCalled();
    expect(workspace.openPanel).toHaveBeenCalled();
    expect(await audiobookItems('r')).toEqual([]);
  });

  it('matches chapters by every word', () => {
    expect(matchChapters([{ title: 'Von der Heiligen Schrift' }, { title: 'Vom Heil' }], 'heil schrift')).toEqual([0]);
    expect(matchChapters([{ title: 'x' }], ' ')).toEqual([]);
  });
});

describe('chapter titles of a large library', () => {
  it('are read once per book, not again on each key once the library holds more than 64 books', async () => {
    const many = Array.from({ length: 80 }, (_, i) => book(`m${i}`, `Book ${i}`, 'Someone', 3));
    books.list.mockReset().mockResolvedValue(many);
    invalidateLibrary();
    await audiobookItems('zzzq');
    expect(books.get).toHaveBeenCalledTimes(80);
    books.get.mockClear();
    await audiobookItems('zzzqx');
    expect(books.get).not.toHaveBeenCalled();
  });
});
