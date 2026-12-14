// @vitest-environment happy-dom
/**
 * App audit (output): a stored quote that cannot be resolved (the guard refused or paused, the work
 * is gone) must not be asked for again and again. Before, every failed pass wrote a new deck object
 * into the store, which ran the effect again: an endless IPC loop while the panel was mounted.
 */
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const ipc = vi.hoisted(() => ({ slidesQuotes: vi.fn(), getChapter: vi.fn(), slidesSave: vi.fn() }));
vi.mock('../../ipc/api', async (orig) => {
  const real = await orig<typeof import('../../ipc/api')>();
  return { ...real, inTauri: () => true, api: { ...real.api, ...ipc } };
});

const { useResolvedTexts } = await import('./SlidesPanel');
const { useSlides } = await import('./store');
const { newDeck, quoteSlide } = await import('./deck');

const flush = () => act(async () => new Promise((r) => setTimeout(r, 0)));

beforeEach(() => {
  ipc.slidesSave.mockResolvedValue(undefined);
  ipc.getChapter.mockResolvedValue([]);
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('useResolvedTexts', () => {
  it('asks once for a quote that cannot be resolved, even while the deck keeps changing', async () => {
    ipc.slidesQuotes.mockResolvedValue([null]);
    const failing = quoteSlide({ workId: 7, blockId: 1, start: 0, end: 40 }, 'A', 'W', () => 'q1');
    useSlides.getState().setDeck(newDeck('T', [failing], 1, 'deck-a'));
    renderHook(() => useResolvedTexts());
    await flush();
    await flush();
    expect(ipc.slidesQuotes).toHaveBeenCalledTimes(1);
    // Edits elsewhere in the deck (a new deck object) do not ask again for the same slide.
    act(() => useSlides.getState().setTitle('Neu'));
    await flush();
    expect(ipc.slidesQuotes).toHaveBeenCalledTimes(1);
  });

  it('fills resolved quotes, leaves edits made meanwhile, and tries a reloaded deck again', async () => {
    ipc.slidesQuotes.mockResolvedValue([{ text: 'Gnade', workTitle: 'Werk', author: 'Crell', lang: 'de', truncated: false }]);
    const q = quoteSlide({ workId: 7, blockId: 2, start: 0, end: 5 }, '', '', () => 'q2');
    useSlides.getState().setDeck(newDeck('T', [q], 1, 'deck-b'));
    renderHook(() => useResolvedTexts());
    await flush();
    const slide = useSlides.getState().deck.slides[0];
    expect(slide?.kind === 'quote' && [slide.text, slide.author, slide.work]).toEqual(['Gnade', 'Crell', 'Werk']);
    expect(ipc.slidesQuotes).toHaveBeenCalledTimes(1);
    // The same deck opened again (new slide objects without text) is resolved again.
    act(() => useSlides.getState().setDeck(newDeck('T', [{ ...q }], 1, 'deck-b')));
    await flush();
    expect(ipc.slidesQuotes).toHaveBeenCalledTimes(2);
  });

  it('asks for all quotes of a deck in one call', async () => {
    ipc.slidesQuotes.mockImplementation(async (qs: { blockId: number }[]) =>
      qs.map((q) => (q.blockId === 2 ? null : { text: `T${q.blockId}`, workTitle: 'Werk', author: null, lang: 'de', truncated: false })),
    );
    const slides = [1, 2, 3].map((b) => quoteSlide({ workId: 7, blockId: b, start: 0, end: 5 }, 'A', 'W', () => `q${b}`));
    useSlides.getState().setDeck(newDeck('T', slides, 1, 'deck-c'));
    renderHook(() => useResolvedTexts());
    await flush();
    expect(ipc.slidesQuotes).toHaveBeenCalledTimes(1);
    expect(ipc.slidesQuotes.mock.calls[0]?.[0]).toHaveLength(3);
    const texts = useSlides.getState().deck.slides.map((s) => (s.kind === 'quote' ? s.text : null));
    expect(texts).toEqual(['T1', '', 'T3']);
  });
});
