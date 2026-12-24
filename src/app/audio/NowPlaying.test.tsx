// @vitest-environment happy-dom
/**
 * "Now playing" in the top bar (plan 1.0.0 AB3): hidden without a loaded book; with one, the title,
 * the chapter and the time left, play/pause and the skips; its popover steps chapters, sets the
 * speed and the sleep timer, sets a bookmark, opens the book and stops. A failure that stopped the
 * player is said once.
 */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AudiobookPlayerState } from '../../ipc/api';

const player = vi.hoisted(() => ({
  play: vi.fn(),
  pause: vi.fn(),
  toggle: vi.fn(),
  seek: vi.fn(),
  skip: vi.fn(),
  chapter: vi.fn(),
  chapterStep: vi.fn(),
  rate: vi.fn(),
  sleep: vi.fn(),
  stop: vi.fn(),
  state: vi.fn(),
}));
const books = vi.hoisted(() => ({ list: vi.fn(), cover: vi.fn(), addBookmark: vi.fn() }));
vi.mock('../../ipc/api', async (orig) => {
  const real = await orig<typeof import('../../ipc/api')>();
  const off = () => Promise.resolve(() => undefined);
  return {
    ...real,
    inTauri: () => true,
    audiobookPlayerApi: player,
    audiobooksApi: { ...real.audiobooksApi, ...books },
    listenAudiobookState: off,
    listenAudiobookPosition: off,
    listenAudioOwner: off,
    listenUserDataChanged: off,
    // The Downloads watch's announcements (AB5): none here.
    listenHere: off,
    audiobookShopApi: { ...real.audiobookShopApi, takeFound: () => Promise.resolve([]) },
  };
});
const workspace = vi.hoisted(() => ({ openPanel: vi.fn() }));
vi.mock('../workspaceApi', async (orig) => ({ ...(await orig<typeof import('../workspaceApi')>()), openPanel: workspace.openPanel, getDockApi: () => null }));

const { NowPlaying } = await import('./NowPlaying');
const { applySnapshot, useAudio } = await import('./store');
const { useSettings } = await import('../store');
const { useUi } = await import('../ui');

function snap(over: Partial<AudiobookPlayerState> = {}): AudiobookPlayerState {
  return {
    id: 'b1',
    title: 'Racovian Catechism',
    author: 'Valentin Schmalz',
    status: 'paused',
    positionMs: 600_000,
    totalMs: 3_600_000,
    rate: 1,
    chapterIndex: 1,
    chapterTitle: 'Of the Holy Scripture',
    chapterStartMs: 600_000,
    chapterEndMs: 1_800_000,
    chapters: 3,
    sleep: { kind: 'off' },
    sleepRemainingMs: null,
    rewoundMs: null,
    error: null,
    ...over,
  } as AudiobookPlayerState;
}

beforeEach(() => {
  for (const f of [...Object.values(player), ...Object.values(books)]) f.mockReset();
  player.state.mockResolvedValue(snap({ id: null, status: 'idle' }));
  books.list.mockResolvedValue([]);
  useAudio.setState({ player: null, clock: null });
  useUi.setState({ notice: null } as never);
  useSettings.setState({ uiLang: 'en' });
  workspace.openPanel.mockReset();
});
afterEach(cleanup);

/** Renders the control with `s` loaded (the player answers its first state query with it too). */
async function show(s: AudiobookPlayerState) {
  player.state.mockResolvedValue(s);
  render(<NowPlaying />);
  await act(async () => undefined);
  act(() => applySnapshot(s));
}

describe('now playing', () => {
  it('stays out of the top bar while nothing is loaded', async () => {
    const { container } = render(<NowPlaying />);
    await act(async () => undefined);
    expect(container.innerHTML).toBe('');
  });

  it('shows the book, its chapter and the time left, and plays and skips', async () => {
    await show(snap());
    expect(screen.getByRole('group', { name: 'Audiobook playback' })).toBeTruthy();
    expect(screen.getByText('Racovian Catechism')).toBeTruthy();
    expect(screen.getByText('Of the Holy Scripture · 20:00 left')).toBeTruthy();
    player.toggle.mockResolvedValue(snap({ status: 'playing' }));
    fireEvent.click(screen.getByRole('button', { name: 'Play' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Pause' })).toBeTruthy());
    player.skip.mockResolvedValue(snap({ status: 'playing' }));
    fireEvent.click(screen.getByRole('button', { name: 'Back 15 seconds' }));
    await waitFor(() => expect(player.skip).toHaveBeenCalledWith(-15_000));
    fireEvent.click(screen.getByRole('button', { name: 'Forward 30 seconds' }));
    await waitFor(() => expect(player.skip).toHaveBeenCalledWith(30_000));
  });

  it('sets speed, sleep timer and chapter in the popover, opens the book and stops', async () => {
    await show(snap());
    fireEvent.click(screen.getByRole('button', { name: 'Playback controls' }));
    // Floating boxes stay invisible until placed, which needs a layout (none in happy-dom); hidden
    // elements have no accessible name, so the popover's controls are found by label or text.
    const pop = screen.getByRole('dialog', { hidden: true });
    expect(pop.getAttribute('aria-label')).toBe('Playback controls');
    const inPop = (name: string) => within(pop).queryByLabelText(name) ?? within(pop).getByText(name, { selector: 'button' });
    expect(pop.textContent).toContain('Chapter 2 of 3');

    player.rate.mockResolvedValue(snap({ rate: 1.5 }));
    fireEvent.click(inPop('1.5×'));
    await waitFor(() => expect(player.rate).toHaveBeenCalledWith(1.5));
    expect(inPop('1.5×').getAttribute('aria-pressed')).toBe('true');
    player.rate.mockResolvedValue(snap({ rate: 1.55 }));
    fireEvent.click(inPop('A little faster'));
    await waitFor(() => expect(player.rate).toHaveBeenLastCalledWith(1.55));

    player.sleep.mockResolvedValue(snap({ sleep: { kind: 'chapter-end' } }));
    fireEvent.click(inPop('End of chapter'));
    await waitFor(() => expect(player.sleep).toHaveBeenCalledWith({ kind: 'chapter-end' }));
    expect(screen.getByText('Stops at the end of the chapter')).toBeTruthy();

    player.chapterStep.mockResolvedValue(snap());
    fireEvent.click(inPop('Next chapter'));
    await waitFor(() => expect(player.chapterStep).toHaveBeenCalledWith(true));

    fireEvent.click(inPop('Open audiobook'));
    expect(workspace.openPanel).toHaveBeenCalledWith('audiobooks', expect.objectContaining({ bookId: 'b1' }), { reuse: true });
  });

  it('stops the player from the popover', async () => {
    await show(snap());
    fireEvent.click(screen.getByRole('button', { name: 'Playback controls' }));
    player.stop.mockResolvedValue(snap({ id: null, status: 'idle' }));
    fireEvent.click(screen.getByLabelText('Stop playback'));
    await waitFor(() => expect(player.stop).toHaveBeenCalled());
    await waitFor(() => expect(screen.queryByRole('group', { name: 'Audiobook playback' })).toBeNull());
  });

  it('says once that a file went missing, when it happens', async () => {
    await show(snap());
    expect(useUi.getState().notice).toBeNull();
    act(() => applySnapshot(snap({ error: 'missing' })));
    expect(useUi.getState().notice?.text).toMatch(/A file of this audiobook is missing/);
    useUi.setState({ notice: null } as never);
    act(() => applySnapshot(snap({ error: 'missing', positionMs: 1 })));
    expect(useUi.getState().notice).toBeNull();
  });

  it('does not say an old failure again in a new window or after a reload', async () => {
    await show(snap({ error: 'missing' }));
    expect(useUi.getState().notice).toBeNull();
    // The button's description holds what it shows (the label alone would hide it from screen readers).
    const more = screen.getByRole('button', { name: 'Playback controls' });
    expect(document.getElementById(more.getAttribute('aria-describedby')!)?.textContent).toContain('Racovian Catechism');
  });

  it('seeks to a key step even when the popover closes within the delay', async () => {
    await show(snap());
    player.seek.mockResolvedValue(snap({ positionMs: 620_000 }));
    fireEvent.click(screen.getByRole('button', { name: 'Playback controls' }));
    const slider = within(screen.getByRole('dialog', { hidden: true })).getByLabelText('Position in the chapter');
    fireEvent.change(slider, { target: { value: '620000' } });
    fireEvent.click(screen.getByRole('button', { name: 'Playback controls' }));
    expect(screen.queryByRole('dialog', { hidden: true })).toBeNull();
    expect(player.seek).toHaveBeenCalledWith(620_000);
  });
});
