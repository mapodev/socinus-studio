// @vitest-environment happy-dom
/**
 * Wiki links in the note editor: following a title link twice in a row creates one note, a choice
 * of the `[[` autocomplete replaces the query as it is when the choice completes, and screen
 * readers hear the suggestions (combobox pattern on the editor).
 */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { Editor } from '@tiptap/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useSettings } from '../../app/store';
import type { WikiQueryState } from './wikiLink';

const created: string[] = [];
const opened: number[] = [];
let uidResolve: (uid: string) => void = () => undefined;

vi.mock('../../ipc/api', async (orig) => ({
  ...(await orig<typeof import('../../ipc/api')>()),
  userApi: {
    createDocument: async (title: string) => {
      created.push(title);
      return { id: 40 + created.length, kind: 'note', title };
    },
  },
  linksApi: { documentUid: () => new Promise<string>((r) => (uidResolve = r)), documentByUid: async () => null },
}));
vi.mock('../../ipc/notelinks', async (orig) => ({
  ...(await orig<typeof import('../../ipc/notelinks')>()),
  linkIndexApi: {
    // the index answers a little later (IPC)
    resolveTitle: () => new Promise((r) => setTimeout(() => r(null), 20)),
    targets: async () => [
      { id: 7, kind: 'note', title: 'Trinity' },
      { id: 8, kind: 'sermon', title: 'Trinity Sunday' },
    ],
    backlinks: async () => ({ docs: [], complete: true }),
  },
}));
vi.mock('../../ipc/books', () => ({ booksApi: { list: async () => [] } }));
vi.mock('../../app/workspaceApi', () => ({ openDocument: (id: number) => opened.push(id), openPanel: () => undefined }));

const { openWikiLink } = await import('./wikiOpen');
const { WikiSuggestPopup } = await import('./WikiParts');

beforeEach(() => {
  useSettings.setState({ uiLang: 'en' });
  created.length = 0;
  opened.length = 0;
});
afterEach(cleanup);

describe('following a title link', () => {
  it('creates the missing note once on a double click', async () => {
    const link = { target: 'title' as const, key: 'New idea', from: 0, to: 0, label: 'New idea' };
    await Promise.all([openWikiLink(link, 'A'), openWikiLink(link, 'A')]);
    expect(created).toEqual(['New idea']);
    expect(new Set(opened)).toEqual(new Set([41]));
  });
});

function fakeEditor() {
  const dom = document.createElement('div');
  document.body.appendChild(dom);
  const inserts: unknown[] = [];
  const chain = { focus: () => chain, insertContentAt: (range: unknown) => (inserts.push(range), chain), run: () => true };
  return { editor: { view: { dom }, chain: () => chain } as unknown as Editor, dom, inserts };
}

const state = (query: string, to: number): WikiQueryState => ({ query, from: 1, to, rect: { left: 0, right: 0, top: 0, bottom: 0 } });

describe('the [[ autocomplete', () => {
  it('replaces the query as typed by the time the choice completes', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { editor, inserts } = fakeEditor();
    const keys = { current: (_e: KeyboardEvent) => false };
    const view = render(<WikiSuggestPopup editor={editor} state={state('Tri', 6)} documentId={1} keys={keys} onClose={() => undefined} />);
    await act(async () => void vi.advanceTimersByTime(150));
    vi.useRealTimers();
    await act(async () => void fireEvent.click(await screen.findByText('Trinity')));
    // the user typed on while the document's uid was fetched
    view.rerender(<WikiSuggestPopup editor={editor} state={state('Trin', 7)} documentId={1} keys={keys} onClose={() => undefined} />);
    await act(async () => uidResolve('0123456789abcdef'));
    expect(inserts).toEqual([{ from: 1, to: 7 }]);
  });

  it('announces the suggestions and the active one to screen readers', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { editor, dom } = fakeEditor();
    const keys = { current: (_e: KeyboardEvent) => false };
    const view = render(<WikiSuggestPopup editor={editor} state={state('Tri', 6)} documentId={1} keys={keys} onClose={() => undefined} />);
    await act(async () => void vi.advanceTimersByTime(150));
    vi.useRealTimers();
    await screen.findByText('Trinity');
    const list = screen.getByRole('listbox');
    expect(dom.getAttribute('aria-expanded')).toBe('true');
    expect(dom.getAttribute('aria-controls')).toBe(list.id);
    expect(dom.getAttribute('aria-activedescendant')).toBe(screen.getAllByRole('option')[0]!.id);
    expect(screen.getByRole('status').textContent).toMatch(/Trinity/);
    act(() => void keys.current(new KeyboardEvent('keydown', { key: 'ArrowDown' })));
    expect(dom.getAttribute('aria-activedescendant')).toBe(screen.getAllByRole('option')[1]!.id);
    expect(screen.getByRole('status').textContent).toMatch(/Trinity Sunday/);
    view.unmount();
    expect(dom.hasAttribute('aria-activedescendant')).toBe(false);
    expect(dom.getAttribute('aria-expanded')).toBe('false');
  });
});
