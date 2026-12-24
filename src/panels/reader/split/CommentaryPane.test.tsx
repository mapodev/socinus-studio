// @vitest-environment happy-dom
/**
 * Commentary pane (plan 1.0.0 §3.4 item 12), fixture-driven: the test data ships no commentary module,
 * so a synthetic one stands in (the release flow `split-view.mjs` imports a synthetic MyBible
 * commentary into the real app as well). Coupled, the pane follows the leader's verse and marks its
 * comment or says there is none; decoupled, it keeps its own chapter.
 */
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useSettings } from '../../../app/store';
import type { CommentaryGroup } from '../../../ipc/modules';

const body = (text: string) => JSON.stringify([{ k: 'p', s: [{ t: text }] }]);
const chapters: Record<string, CommentaryGroup> = {
  '43:3': {
    module: { id: 7, code: 'SYNCMT', title: 'Synthetic commentary', short: 'SYN', lang: 'en' },
    items: [
      { id: 1, canonFrom: 43_003_000, canonTo: 43_003_000, marker: null, body: body('Introduction to John 3.') },
      { id: 2, canonFrom: 43_003_001, canonTo: 43_003_008, marker: null, body: body('Nicodemus comes by night.') },
      { id: 3, canonFrom: 43_003_016, canonTo: 43_003_016, marker: null, body: body('God so loved the world.') },
    ],
  },
  '43:4': { module: { id: 7, code: 'SYNCMT', title: 'Synthetic commentary', short: 'SYN', lang: 'en' }, items: [] },
};
const commentaryChapter = vi.fn((_id: number, book: number, chapter: number) => Promise.resolve(chapters[`${book}:${chapter}`]!));
vi.mock('../../../ipc/modules', async (orig) => ({
  ...(await orig<object>()),
  modulesApi: { commentaryChapter: (id: number, b: number, c: number) => commentaryChapter(id, b, c) },
}));
vi.mock('../../../ipc/api', async (orig) => ({ ...(await orig<object>()), api: { listBooks: () => Promise.resolve([]) } }));

const { CommentaryPane } = await import('./CommentaryPane');

const flush = () => act(async () => new Promise((r) => setTimeout(r, 10)));
function pane(follow: number | null, coupled = true, center: { book: number; chapter: number } | null = null) {
  return (
    <CommentaryPane id="p3" panelId="r1" moduleId={7} coupled={coupled} follow={follow} center={center} group={null} onBooks={vi.fn()} register={vi.fn()} findTick={0} ariaLabel="Pane 3 of 3, SYN, coupled" />
  );
}

beforeEach(() => {
  useSettings.getState().setUiLang('en');
  commentaryChapter.mockClear();
  Element.prototype.scrollTo = vi.fn();
});
afterEach(cleanup);

describe('CommentaryPane', () => {
  it('follows the leader’s verse: loads its chapter and marks the comment on it', async () => {
    const view = render(pane(43_003_016));
    await flush();
    expect(commentaryChapter).toHaveBeenCalledWith(7, 43, 3);
    expect(document.querySelectorAll('[data-entry]')).toHaveLength(3);
    expect(document.querySelector('.sv-cmt-item.focus')?.getAttribute('data-entry')).toBe('3');
    expect(document.querySelector('[role="status"]')).toBeNull();
    // A verse inside a passage comment: that comment.
    view.rerender(pane(43_003_005));
    await flush();
    expect(document.querySelector('.sv-cmt-item.focus')?.getAttribute('data-entry')).toBe('2');
    // Same chapter: no second load.
    expect(commentaryChapter).toHaveBeenCalledTimes(1);
  });

  it('says so when no comment covers the verse, and when the chapter has none', async () => {
    const view = render(pane(43_003_020));
    await flush();
    expect(document.querySelector('[role="status"]')?.textContent).toBe('No comment on this verse');
    expect(document.querySelector('.sv-cmt-item.focus')).toBeNull();
    view.rerender(pane(43_004_001));
    await flush();
    expect(document.querySelector('.rd-message')?.textContent).toBe('No comment on this chapter');
  });

  it('decoupled: keeps its own chapter whatever the leader does', async () => {
    const view = render(pane(43_004_001, false, { book: 43, chapter: 3 }));
    await flush();
    expect(commentaryChapter).toHaveBeenLastCalledWith(7, 43, 3);
    view.rerender(pane(43_004_010, false, { book: 43, chapter: 3 }));
    await flush();
    expect(commentaryChapter).toHaveBeenCalledTimes(1);
    expect(document.querySelector('.sv-cmt-item.focus')).toBeNull();
  });

  it('an error of one chapter is not shown for the next chapter while it loads', async () => {
    let fail = true;
    let release: (g: CommentaryGroup) => void = () => undefined;
    commentaryChapter.mockImplementation((_id, book, chapter) =>
      fail ? Promise.reject(new Error('broken chapter')) : new Promise<CommentaryGroup>((r) => (release = () => r(chapters[`${book}:${chapter}`]!))),
    );
    const view = render(pane(null, false, { book: 43, chapter: 3 }));
    await flush();
    expect(view.container.querySelector('.error')?.textContent).toContain('broken chapter');
    fail = false;
    view.rerender(pane(null, false, { book: 43, chapter: 4 }));
    await flush();
    expect(view.container.querySelector('.error')).toBeNull();
    act(() => release(chapters['43:4']!));
    await flush();
    expect(view.container.querySelector('.error')).toBeNull();
    commentaryChapter.mockImplementation((_id: number, book: number, chapter: number) => Promise.resolve(chapters[`${book}:${chapter}`]!));
  });
});
