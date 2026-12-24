// @vitest-environment happy-dom
/** QA 0.4.0 round 4 (deferred items): filter 0 is reported, the memory deck is asked for first. */
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useLinks, useSettings } from '../../app/store';
import { setDockApi } from '../../app/workspaceApi';
import type { PanelProps } from '../registry';

const h = vi.hoisted(() => ({ confirm: vi.fn(), add: vi.fn(), list: vi.fn() }));
vi.mock('../../app/confirm', () => ({ confirmStep: h.confirm }));
vi.mock('../../ipc/memory', () => ({ memoryApi: { add: h.add } }));
vi.mock('../../ipc/wordlist', () => ({ wordListApi: { list: h.list } }));
vi.mock('../../ipc/api', async (orig) => {
  const real = await orig<typeof import('../../ipc/api')>();
  return { ...real, inTauri: () => true, api: { ...real.api, listVersions: async () => [] } };
});

const { WordListPanel } = await import('./WordListPanel');
const props = (group: 'A' | 'C' | null = 'A') => ({ params: { group }, api: { id: 'w', title: 'w', updateParameters: vi.fn() } }) as unknown as PanelProps;
const entry = { testament: 'NT', strong: 3056, lemma: 'λόγος', translit: null, gloss: null, count: 3, total: 330, first: 43_001_001 };

beforeEach(() => {
  useSettings.setState({ uiLang: 'en' });
  h.list.mockResolvedValue({ entries: [entry], words: 3, lemmas: 1 });
  h.add.mockResolvedValue({});
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('WordListPanel', () => {
  it.each([
    ['C', 'C'],
    [null, 'A'],
  ] as const)('opens a word of a list in group %s in a word study of group %s', async (own, shown) => {
    const panel = { params: { group: 'B' } as Record<string, unknown>, api: { component: 'wordstudy', updateParameters: (p: Record<string, unknown>) => void (panel.params = p), setActive: () => {} } };
    setDockApi({ panels: [panel] } as never);
    render(<WordListPanel {...props(own)} />);
    fireEvent.click(await screen.findByText('λόγος'));
    setDockApi(null);
    expect(useLinks.getState().word[shown]).toEqual({ testament: 'NT', strong: 3056, canonId: 43_001_001 });
    expect(panel.params.group).toBe(shown);
  });

  it('says that a filter of 0 is not applied', async () => {
    render(<WordListPanel {...props()} />);
    await screen.findByText('λόγος');
    const min = screen.getByLabelText(/at least × here/) as HTMLInputElement;
    fireEvent.change(min, { target: { value: '0' } });
    expect(await screen.findByText(/whole number from 1/)).toBeTruthy();
    expect(min.getAttribute('aria-invalid')).toBe('true');
    fireEvent.change(min, { target: { value: '2' } });
    await waitFor(() => expect(screen.queryByText(/whole number from 1/)).toBeNull());
  });

  it('asks before it creates the memory deck and adds nothing on cancel', async () => {
    h.confirm.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    render(<WordListPanel {...props()} />);
    await screen.findByText('λόγος');
    fireEvent.click(screen.getByRole('button', { name: /Create memory deck/ }));
    await waitFor(() => expect(h.confirm).toHaveBeenCalledTimes(1));
    expect(String(h.confirm.mock.calls[0]![0])).toMatch(/Create the memory deck .*: 1\./);
    expect(h.add).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: /Create memory deck/ }));
    await waitFor(() => expect(h.add).toHaveBeenCalledTimes(1));
  });
});
