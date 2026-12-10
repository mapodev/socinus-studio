// @vitest-environment happy-dom
/** QA 0.4.0 round 4: a deck with unsaved changes is saved before another deck replaces it. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const save = vi.hoisted(() => vi.fn());
vi.mock('../../ipc/api', async (orig) => {
  const real = await orig<typeof import('../../ipc/api')>();
  return { ...real, inTauri: () => true, api: { ...real.api, slidesSave: save } };
});

const { useSlides } = await import('./store');
const { newDeck } = await import('./deck');
const { useUi } = await import('../../app/ui');
const { useSettings } = await import('../../app/store');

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
});
