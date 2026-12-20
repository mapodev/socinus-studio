// @vitest-environment happy-dom
/**
 * Context rail: loads the verse the selection stops at (not every verse a held arrow key passes,
 * each of which cost five calls and a read charge), and "more" pages continue only the list they
 * were asked for.
 */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useSettings } from '../../app/store';
import type { ContextHit, ContextPassages, VerseContext } from '../../ipc/context';

const forVerse = vi.fn();
const passages = vi.fn();
vi.mock('../../ipc/context', async (orig) => ({
  ...(await orig<object>()),
  contextApi: { forVerse: (...a: unknown[]) => forVerse(...a), passages: (...a: unknown[]) => passages(...a) },
}));
// The rail's own sections load per verse as well; their contents are not under test here.
vi.mock('../modules/RailCommentaries', async (orig) => ({ ...(await orig<object>()), RailCommentaries: () => null }));
vi.mock('../modules/CitedIn', async (orig) => ({ ...(await orig<object>()), CitedInBooks: () => null }));
vi.mock('../notes/VerseNotes', async (orig) => ({ ...(await orig<object>()), VerseNotes: () => null }));
vi.mock('../openviews/StudyLinksRail', async (orig) => ({ ...(await orig<object>()), StudyLinksRail: () => null }));

const { ContextRail, RAIL_SETTLE_MS } = await import('./ContextRail');

const hit = (refId: number): ContextHit => ({
  refId,
  workId: refId,
  workTitle: `Work ${refId}`,
  workAuthor: null,
  workLang: 'en',
  sectionId: 1,
  sectionTitle: '',
  blockId: refId,
  inFootnote: false,
  exact: true,
  editorial: false,
  raw: '',
  excerpt: { text: `excerpt ${refId}`, highlightStart: 0, highlightEnd: 0, cutStart: false, cutEnd: false },
});
const context = (canonId: number, hits: number[], total = 10): VerseContext => ({
  canonId,
  lang: 'en',
  langFallback: false,
  passages: { total, works: total, hits: hits.map(hit) },
  rntNotes: [],
  catechism: { total: 0, questions: [] },
  dossiers: [],
  xrefCount: 0,
});

/** A promise the test resolves by hand. */
function deferred<T>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
}

const flush = () => act(async () => undefined);
const rail = (canonId: number) => <ContextRail canonId={canonId} group={null} version="KJV" onPassage={() => undefined} />;

beforeEach(() => {
  vi.useFakeTimers();
  useSettings.getState().setUiLang('en');
  forVerse.mockReset().mockImplementation((canon: number) => Promise.resolve(context(canon, [canon * 10 + 1, canon * 10 + 2, canon * 10 + 3])));
  passages.mockReset();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('ContextRail', () => {
  it('loads a clicked verse at once and of a held arrow key only the verse it stops at', async () => {
    const { rerender } = render(rail(1));
    await flush();
    rerender(rail(2));
    for (const v of [3, 4, 5, 6]) {
      act(() => vi.advanceTimersByTime(30));
      rerender(rail(v));
    }
    expect(forVerse.mock.calls.map((c) => c[0])).toEqual([1, 2]);
    act(() => vi.advanceTimersByTime(RAIL_SETTLE_MS + 10));
    await flush();
    expect(forVerse.mock.calls.map((c) => c[0])).toEqual([1, 2, 6]);
    expect(screen.getByText('excerpt 61')).toBeTruthy();
  });

  it('does not append a page asked for one verse to the next verse', async () => {
    const { rerender } = render(rail(1));
    await flush();
    const page = deferred<ContextPassages>();
    passages.mockReturnValue(page.promise);
    fireEvent.click(screen.getByRole('button', { name: 'More passages' }));
    act(() => vi.advanceTimersByTime(RAIL_SETTLE_MS + 10));
    rerender(rail(2));
    await flush();
    expect(screen.getByText('excerpt 21')).toBeTruthy();
    await act(async () => page.resolve({ total: 10, works: 10, hits: [hit(14), hit(15)] }));
    expect(screen.queryByText('excerpt 14')).toBeNull();
    expect(document.querySelectorAll('.cx-hit')).toHaveLength(3);
  });

  it('asks for one page at a time (a double click does not load and charge it twice)', async () => {
    render(rail(1));
    await flush();
    const page = deferred<ContextPassages>();
    passages.mockReturnValue(page.promise);
    const button = screen.getByRole('button', { name: 'More passages' });
    fireEvent.click(button);
    fireEvent.click(button);
    expect(passages).toHaveBeenCalledTimes(1);
    expect(passages).toHaveBeenCalledWith(1, 'en', 3, 5);
    await act(async () => page.resolve({ total: 10, works: 10, hits: [hit(14), hit(15)] }));
    expect(document.querySelectorAll('.cx-hit')).toHaveLength(5);
    passages.mockResolvedValue({ total: 10, works: 10, hits: [hit(16)] });
    fireEvent.click(screen.getByRole('button', { name: 'More passages' }));
    await flush();
    expect(passages).toHaveBeenLastCalledWith(1, 'en', 5, 5);
    expect(document.querySelectorAll('.cx-hit')).toHaveLength(6);
  });

  it('names the language of an excerpt from another language in the UI language', async () => {
    useSettings.getState().setUiLang('pl');
    render(rail(1));
    await flush();
    const tags = [...document.querySelectorAll('.cx-hit .cx-tags span')];
    expect(tags).toHaveLength(3);
    expect(tags[0]?.textContent).toBe('angielski');
    expect(tags[0]?.getAttribute('title')).toBe('Język wydania: angielski');
  });

  it('shows no language tag when the excerpt is in the UI language', async () => {
    render(rail(1));
    await flush();
    expect(document.querySelectorAll('.cx-hit .cx-tags')).toHaveLength(0);
  });
});
