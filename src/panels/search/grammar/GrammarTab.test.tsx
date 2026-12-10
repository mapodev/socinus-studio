// @vitest-environment happy-dom
/** Grammar tab layout (0.4.0 polish): the builder folds to one line once a finished search is handed over. */
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useSettings } from '../../../app/store';
import type { PanelProps } from '../../registry';

const h = vi.hoisted(() => ({
  calls: [] as { cmd: string; args: unknown }[],
  saved: [] as unknown[],
  fail: null as string | null,
}));
const FACETS = {
  words: 10,
  byPos: {
    '*': { pos: [['article', 5], ['noun', 5], ['verb', 3]], case: [['dative', 2], ['nominative', 3]] },
    article: { case: [['dative', 2]] },
    noun: { case: [['dative', 2]] },
  },
};
const PAGE = { total: 2, matches: 3, byBook: [{ book: 43, count: 2 }], hits: [{ canonId: 43001001, book: 43, chapter: 1, verse: 1, segs: [{ t: 'θεὸς', h: true }] }], more: false, ms: 3 };
vi.mock('@tauri-apps/api/core', () => ({
  invoke: async (cmd: string, args: unknown) => {
    h.calls.push({ cmd, args });
    if (cmd === 'grammar_facets') return FACETS;
    if (cmd === 'grammar_search') {
      if (h.fail) throw h.fail;
      return PAGE;
    }
    if (cmd === 'saved_searches') return h.saved;
    if (cmd === 'saved_search_create') return { search: { id: 1, ...(args as { input: object }).input, createdAt: 1, updatedAt: 1 }, existed: false };
    if (cmd === 'list_versions' || cmd === 'list_books' || cmd === 'search_ranges' || cmd === 'collections') return [];
    return null;
  },
}));
vi.mock('@tauri-apps/api/event', () => ({ listen: async () => () => undefined }));
Object.assign(window, { __TAURI_INTERNALS__: {} });

const { GrammarTab } = await import('./GrammarTab');

const props = (params: Record<string, unknown> = {}) => ({ params, api: { id: 'g', title: 'g', updateParameters: vi.fn() } }) as unknown as PanelProps;

beforeEach(() => {
  useSettings.setState({ uiLang: 'en' });
  h.calls = [];
  h.saved = [];
  h.fail = null;
});
afterEach(() => cleanup());

describe('GrammarTab layout', () => {
  it('shows the builder while the query is empty and folds it after an example', async () => {
    render(<GrammarTab props={props()} />);
    const example = await screen.findByText('article + θεός (agreeing)');
    expect(screen.getByRole('group', { name: 'Word 1' })).toBeTruthy();
    fireEvent.click(example);
    // Folded: one summary line with the text form, no word editors, a toggle to open it again.
    const summary = await screen.findByTitle('Edit the query');
    expect(summary.textContent).toContain('G2316');
    expect(screen.queryByRole('group', { name: 'Word 1' })).toBeNull();
    await waitFor(() => expect(screen.getByText(/2 verses/)).toBeTruthy());
    fireEvent.click(summary);
    expect(screen.getByRole('group', { name: 'Word 2' })).toBeTruthy();
    // Editing keeps it open; the toggle folds it by hand.
    const toggle = screen.getByRole('button', { name: /Fold the query/ });
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    fireEvent.click(toggle);
    expect(screen.queryByRole('group', { name: 'Word 2' })).toBeNull();
  });

  it('starts folded when opened with a query ("Find this lemma")', async () => {
    render(<GrammarTab props={props({ grammar: { testament: 'NT', slots: [{ strongs: [2316], morph: {} }], links: [] }, grammarAt: 1 })} />);
    expect(await screen.findByTitle('Edit the query')).toBeTruthy();
    expect(screen.queryByRole('group', { name: 'Word 1' })).toBeNull();
  });

  it('saves the builder state as a grammar search and runs a saved one', async () => {
    render(<GrammarTab props={props()} />);
    fireEvent.click(await screen.findByText('ἐγώ εἰμι'));
    fireEvent.click(await screen.findByText('Save search'));
    await waitFor(() => expect(document.querySelector('form.saved-name-pop')).toBeTruthy());
    fireEvent.submit(document.querySelector('form.saved-name-pop')!);
    await waitFor(() => expect(h.calls.some((c) => c.cmd === 'saved_search_create')).toBe(true));
    const input = (h.calls.find((c) => c.cmd === 'saved_search_create')!.args as { input: { kind: string; query: string; filters: { grammar: { slots: { strongs: number[] }[] }; basis: string } } }).input;
    expect(input.kind).toBe('grammar');
    expect(input.query).toContain('G1473');
    expect(input.filters.grammar.slots.map((x) => x.strongs)).toEqual([[1473], [1510]]);
    expect(input.filters.basis).toBe('na');
    cleanup();

    h.calls = [];
    const run = { kind: 'grammar', query: '[G26]', filters: { grammar: { testament: 'NT', slots: [{ strongs: [26], morph: {} }], links: [] }, basis: 'tr' }, nonce: 4711 };
    render(<GrammarTab props={props({ savedRun: run })} />);
    const summary = await screen.findByTitle('Edit the query');
    await waitFor(() => expect(summary.textContent).toContain('G26'));
    await waitFor(() => {
      const q = h.calls.filter((c) => c.cmd === 'grammar_search').map((c) => (c.args as { query: { basis: string; slots: { strongs: number[] }[] } }).query);
      expect(q.some((x) => x.basis === 'tr' && x.slots[0]!.strongs[0] === 26)).toBe(true);
    });
  });

  it('takes a named range typed at the end of the text form', async () => {
    render(<GrammarTab props={props()} />);
    fireEvent.click(await screen.findByText('Text form'));
    const field = screen.getByRole('textbox', { name: 'Text form' });
    fireEvent.change(field, { target: { value: '[G2316] in:Paul' } });
    fireEvent.submit(field.closest('form')!);
    await waitFor(() => {
      const q = h.calls.filter((c) => c.cmd === 'grammar_search').map((c) => (c.args as { query: { ranges: number[][] } }).query);
      expect(q.some((x) => JSON.stringify(x.ranges) === JSON.stringify([[45_000_000, 57_999_999]]))).toBe(true);
    });
    // Free range texts are not kept by the grammar tab: a clear message instead.
    fireEvent.click(screen.getByTitle('Edit the query'));
    fireEvent.click(screen.getByText('Text form'));
    const again = screen.getByRole('textbox', { name: 'Text form' }) as HTMLInputElement;
    expect(again.value).toBe('[G2316] in:"Pauline letters"');
    fireEvent.change(again, { target: { value: '[G2316] in:John' } });
    fireEvent.submit(again.closest('form')!);
    expect(await screen.findByText(/Only one named range here/)).toBeTruthy();
  });

  it('explains a Strong number that does not occur instead of showing 0 hits', async () => {
    h.fail = '[grammar:unknownStrong]';
    render(<GrammarTab props={props({ grammar: { testament: 'NT', slots: [{ strongs: [99999], morph: {} }], links: [] }, grammarAt: 2 })} />);
    expect(await screen.findByText(/This Strong number does not occur/)).toBeTruthy();
  });
});
