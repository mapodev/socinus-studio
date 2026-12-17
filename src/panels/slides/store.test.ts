// @vitest-environment happy-dom
/** QA 0.4.0 round 4: a deck with unsaved changes is saved before another deck replaces it. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const save = vi.hoisted(() => vi.fn());
vi.mock('../../ipc/api', async (orig) => {
  const real = await orig<typeof import('../../ipc/api')>();
  return { ...real, inTauri: () => true, api: { ...real.api, slidesSave: save } };
});

const { saveDeck, useSlides, SLIDES_PERSIST_DELAY_MS } = await import('./store');
const { newDeck, quoteSlide } = await import('./deck');
const { useUi } = await import('../../app/ui');
const { useSettings } = await import('../../app/store');
const { saveForQuit } = await import('../../app/quitSave');

const slide = { kind: 'title', title: 'Röm 8', subtitle: '' } as never;

beforeEach(() => {
  save.mockResolvedValue(undefined);
  useSettings.setState({ uiLang: 'en' });
  useSlides.getState().setDeck(newDeck('', [], 1));
  save.mockClear();
});
afterEach(() => vi.clearAllMocks());

describe('slides store', () => {
  it('saves the unsaved deck before New replaces it, and says so', async () => {
    useSlides.getState().setSlides([slide]);
    const old = useSlides.getState().deck;
    useSlides.getState().setDeck(newDeck('', [], 2));
    expect(save).toHaveBeenCalledWith(old.id, expect.objectContaining({ title: 'New slide deck' }));
    await vi.waitFor(() => expect(useUi.getState().notice?.text).toMatch(/New slide deck/));
  });

  it('does not save a deck without changes or without slides', () => {
    useSlides.getState().setDeck(newDeck('Saved', [slide], 3));
    useSlides.getState().setDeck(newDeck('', [], 4));
    useSlides.getState().setTitle('Only a title');
    useSlides.getState().setDeck(newDeck('', [], 5));
    expect(save).not.toHaveBeenCalled();
  });

  it('keeps a deck within the 500 slides Rust saves and exports, and says why', () => {
    const many = (n: number, from = 0) => Array.from({ length: n }, (_, i) => ({ id: `s${from + i}`, kind: 'blank', notes: '' }) as never);
    useSlides.getState().setSlides(many(499));
    useUi.getState().showNotice(null);
    useSlides.getState().setSlides([...useSlides.getState().deck.slides, ...many(30, 499)]);
    expect(useSlides.getState().deck.slides).toHaveLength(500);
    expect(useUi.getState().notice).toMatchObject({ error: true, text: expect.stringMatching(/500/) });
    useSlides.getState().setDeck(newDeck('Big', many(700), 6));
    expect(useSlides.getState().deck.slides).toHaveLength(500);
  });

  it('saving keeps texts resolved and edits typed while the save ran', async () => {
    const q = quoteSlide({ workId: 7, blockId: 1, start: 0, end: 5 }, 'A', 'W', () => 'q1');
    useSlides.getState().setDeck(newDeck('', [q], 10), true);
    let finish = () => {};
    save.mockImplementation(() => new Promise<void>((r) => (finish = r)));
    const saving = saveDeck('Untitled');
    // A quote resolves during the save (no edit: `updatedAt` stays).
    const now = useSlides.getState().deck;
    useSlides.setState({ deck: { ...now, slides: [{ ...q, text: 'Gnade' }] } });
    finish();
    await saving;
    let s = useSlides.getState();
    expect(s.deck.slides[0]).toMatchObject({ text: 'Gnade' });
    expect(s.deck.title).toBe('Untitled');
    expect(s.dirty).toBe(false);
    // An edit typed during the save stays, and the deck stays unsaved.
    const saving2 = saveDeck('Untitled');
    await new Promise((r) => setTimeout(r, 2));
    useSlides.getState().setTitle('Typed meanwhile');
    finish();
    await saving2;
    s = useSlides.getState();
    expect(s.deck.title).toBe('Typed meanwhile');
    expect(s.dirty).toBe(true);
  });

  it('a save does not touch a deck opened while it ran', async () => {
    useSlides.getState().setDeck(newDeck('A', [slide], 11));
    let finish = () => {};
    save.mockImplementation(() => new Promise<void>((r) => (finish = r)));
    const saving = saveDeck('Untitled');
    useSlides.getState().setDeck(newDeck('B', [], 12));
    const other = useSlides.getState().deck;
    finish();
    await saving;
    expect(useSlides.getState().deck).toBe(other);
  });

  it('writes local storage once per quiet spell, only for persisted changes, and survives a full quota', () => {
    vi.useFakeTimers();
    try {
      vi.advanceTimersByTime(SLIDES_PERSIST_DELAY_MS);
      const spy = vi.spyOn(localStorage, 'setItem');
      useSlides.getState().setDeck(newDeck('Deck', Array.from({ length: 50 }, () => slide), 13));
      for (let i = 0; i < 40; i++) useSlides.getState().step(1);
      useSlides.getState().select(3);
      expect(spy).not.toHaveBeenCalled();
      vi.advanceTimersByTime(SLIDES_PERSIST_DELAY_MS);
      expect(spy).toHaveBeenCalledTimes(1);
      expect(JSON.parse(spy.mock.calls[0]?.[1] as string).state.deck.title).toBe('Deck');
      // Presenter keys alone change nothing that is persisted.
      for (let i = 0; i < 40; i++) useSlides.getState().step(-1);
      vi.advanceTimersByTime(SLIDES_PERSIST_DELAY_MS);
      expect(spy).toHaveBeenCalledTimes(1);
      // A full quota is reported, not thrown out of the store.
      spy.mockImplementation(() => {
        throw new DOMException('quota', 'QuotaExceededError');
      });
      useUi.getState().showNotice(null);
      expect(() => useSlides.getState().setTitle('Bigger')).not.toThrow();
      vi.advanceTimersByTime(SLIDES_PERSIST_DELAY_MS);
      expect(useUi.getState().notice).toMatchObject({ error: true });
      spy.mockRestore();
    } finally {
      vi.useRealTimers();
    }
  });

  it('writes a working-deck edit of the last 500 ms in the quit-save round', async () => {
    vi.useFakeTimers();
    try {
      vi.advanceTimersByTime(SLIDES_PERSIST_DELAY_MS);
      const spy = vi.spyOn(localStorage, 'setItem');
      useSlides.getState().setDeck(newDeck('Quit deck', [slide], 14));
      useSlides.getState().setTitle('Typed before quit');
      expect(spy).not.toHaveBeenCalled();
      await saveForQuit(async () => undefined);
      expect(spy).toHaveBeenCalledTimes(1);
      expect(JSON.parse(spy.mock.calls[0]?.[1] as string).state.deck.title).toBe('Typed before quit');
      spy.mockRestore();
    } finally {
      vi.useRealTimers();
    }
  });
});
