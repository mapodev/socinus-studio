// @vitest-environment happy-dom
/** Instant Details: follows the hovered word, pins it, shows lexicon/morphology and the LXX verse. */
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useSettings } from '../../app/store';
import type { PanelProps } from '../registry';
import type { InstantWord } from '../../ipc/instant';
import { clickWord, resetWordHover, useWordHover, type HoverWord } from '../reader/hover';

const word = vi.fn();
const openPanel = vi.fn();
vi.mock('../../app/workspaceApi', () => ({ openPanel: (...a: unknown[]) => openPanel(...a) }));
vi.mock('../../ipc/api', async (orig) => ({ ...(await orig<object>()), inTauri: () => true }));
vi.mock('../../ipc/instant', async (orig) => ({ ...(await orig<object>()), instantApi: { word: (...a: unknown[]) => word(...a) } }));

const { InstantPanel } = await import('./InstantPanel');

const props = () => ({ params: {}, api: { updateParameters: vi.fn() } }) as unknown as PanelProps;

const LOGOS: InstantWord = {
  testament: 'NT',
  number: 3056,
  lemma: 'λόγος',
  translit: 'logos',
  pronunciation: null,
  gloss: { text: 'word', lang: 'en', fallback: false },
  def: null,
  surface: 'λόγος',
  morph: 'N-NSM',
  morphLabel: { text: 'noun · nominative · singular · masculine', lang: 'en', fallback: false },
  wordGloss: null,
  occurrences: 330,
  lexicon: { dataset: 'abbott-smith', title: 'Abbott-Smith', license: 'Public domain', headword: 'λόγος', text: 'a word, speech', more: true },
  lxx: null,
};
const ELOHIM: InstantWord = {
  ...LOGOS,
  testament: 'OT',
  number: 430,
  lemma: 'אֱלֹהִים',
  translit: 'elohim',
  surface: null,
  morph: null,
  morphLabel: null,
  occurrences: 2600,
  lexicon: null,
  lxx: { chapter: 1, verse: 1, text: 'Ἐν ἀρχῇ ἐποίησεν ὁ θεὸς' },
};

const hover = (testament: 'NT' | 'OT', strong: number, canon: number): HoverWord => ({
  source: 'r1',
  version: 'KJV',
  canonIds: [canon],
  words: [{ testament, strong, srcWordId: testament === 'NT' ? 11 : null }],
});

beforeEach(() => {
  resetWordHover();
  useSettings.getState().setUiLang('en');
  word.mockImplementation((t: string) => Promise.resolve(t === 'NT' ? LOGOS : ELOHIM));
});
afterEach(cleanup);

describe('Instant Details panel', () => {
  it('shows a hint, then the hovered word with parsing, lexicon excerpt and count', async () => {
    render(<InstantPanel {...props()} />);
    expect(screen.getByText(/Hover over a word/)).toBeTruthy();
    act(() => useWordHover.setState({ current: null, last: hover('NT', 3056, 43_001_001) }));
    await waitFor(() => expect(screen.getByText('noun · nominative · singular · masculine')).toBeTruthy());
    expect(word).toHaveBeenCalledWith('NT', 3056, 11, null, 'en');
    expect(screen.getByText('G3056')).toBeTruthy();
    expect(screen.getByText(/a word, speech/)).toBeTruthy();
    expect(screen.getByText('330× in the NT')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Whole article/ }));
    expect(openPanel).toHaveBeenCalledWith('wordstudy', expect.objectContaining({ testament: 'NT', strong: 3056 }), { reuse: true });
  });

  it('asks with the verse for Old Testament words and shows the Septuagint', async () => {
    render(<InstantPanel {...props()} />);
    act(() => clickWord(hover('OT', 430, 1_001_001)));
    await waitFor(() => expect(screen.getByText('Ἐν ἀρχῇ ἐποίησεν ὁ θεὸς')).toBeTruthy());
    expect(word).toHaveBeenLastCalledWith('OT', 430, null, 1_001_001, 'en');
    expect(screen.getByText(/Septuagint, same verse \(1:1\)/)).toBeTruthy();
    expect(screen.getByText('clicked')).toBeTruthy();
  });

  it('keeps the pinned word while the mouse moves on, and asks once per word (cache)', async () => {
    render(<InstantPanel {...props()} />);
    act(() => useWordHover.setState({ last: hover('NT', 3056, 43_001_001) }));
    await waitFor(() => expect(screen.getByText('G3056')).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: /Pin/ }));
    act(() => useWordHover.setState({ last: hover('OT', 430, 1_001_001) }));
    await new Promise((r) => setTimeout(r, 10));
    expect(screen.queryByText('H430')).toBeNull();
    expect(screen.getByText('G3056')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Unpin/ }));
    await waitFor(() => expect(screen.getByText('H430')).toBeTruthy());
    const calls = word.mock.calls.length;
    act(() => useWordHover.setState({ last: hover('NT', 3056, 43_001_002) }));
    await waitFor(() => expect(screen.getByText('G3056')).toBeTruthy());
    // Same NT word in another verse: served from the cache.
    expect(word.mock.calls.length).toBe(calls);
  });
});
