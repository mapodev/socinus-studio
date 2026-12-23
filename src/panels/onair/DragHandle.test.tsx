// @vitest-environment happy-dom
/**
 * The live drag handle (package S9): an HTML5 drag with the payload on macOS and Linux (a row
 * around it can tell it from its own), a pointer drag on Windows, and a click that queues the entries.
 */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DragEvent as ReactDragEvent } from 'react';
import type { LiveMessage } from '../../ipc/api';
import type { RunItem } from '../../live/scene/model';

const env = vi.hoisted(() => ({ platform: 'macos', sent: [] as { message: LiveMessage; open: boolean }[] }));

vi.mock('../../app/platform', async (original) => ({
  ...(await original<typeof import('../../app/platform')>()),
  get PLATFORM() {
    return env.platform;
  },
}));
vi.mock('../../ipc/api', async (original) => {
  const real = await original<typeof import('../../ipc/api')>();
  return {
    ...real,
    api: {
      ...real.api,
      getStrong: async (testament: 'OT' | 'NT', number: number) =>
        number === 26 ? { testament, number, lemma: 'ἀγάπη', translit: 'agapē', gloss: { text: 'love', lang: 'en' }, def: { text: 'Love, goodwill.', lang: 'en' } } : null,
    },
    liveBridgeApi: {
      ...real.liveBridgeApi,
      send: async (message: LiveMessage, open: boolean) => {
        env.sent.push({ message, open });
        return { seq: env.sent.length, windowOpen: true };
      },
    },
  };
});

const { LiveDragHandle } = await import('./DragHandle');
const { useUi } = await import('../../app/ui');
const { useSettings } = await import('../../app/store');
const { decodeLiveDrag, LIVE_DROP_EVENT, LIVE_ITEM_MIME } = await import('../../live/content/drag');
const { CompareOnAir } = await import('../compare/live');
const { WordStudyOnAir } = await import('../wordstudy/live');

const slide: RunItem = { id: 's1', kind: 'slide', deckId: 'deck-1', index: 1 };
const flush = () => act(async () => undefined);

beforeEach(() => {
  env.platform = 'macos';
  env.sent = [];
  useSettings.setState({ uiLang: 'en' });
  useUi.getState().showNotice(null);
});
afterEach(cleanup);

describe('LiveDragHandle', () => {
  it('starts an HTML5 drag with the payload and keeps it from the row around it', () => {
    // A row skips drags of the grip inside it (SlideList); the event itself goes on.
    const rowStart = vi.fn((e: ReactDragEvent) => !!(e.target as Element).closest('.live-drag-handle'));
    render(
      <div draggable onDragStart={rowStart}>
        <LiveDragHandle label="Slide 2" entries={() => [slide]} />
      </div>,
    );
    const handle = screen.getByRole('button', { name: /Slide 2$/ });
    expect(handle.getAttribute('draggable')).toBe('true');
    const data = new Map<string, string>();
    const dt = { setData: (k: string, v: string) => void data.set(k, v), getData: (k: string) => data.get(k) ?? '', effectAllowed: 'all', types: [] as string[], setDragImage: vi.fn() };
    fireEvent.dragStart(handle, { dataTransfer: dt });
    expect(decodeLiveDrag(data.get(LIVE_ITEM_MIME)!)?.entries).toEqual([slide]);
    expect(rowStart).toHaveReturnedWith(true);
  });

  it('queues its entries on a click, or says why it cannot', async () => {
    let dirty = false;
    render(<LiveDragHandle label="Slide 2" entries={() => [slide]} hint={() => (dirty ? 'saveDeck' : null)} />);
    const handle = screen.getByRole('button', { name: /Slide 2$/ });
    fireEvent.click(handle);
    await flush();
    expect(env.sent).toEqual([{ message: { type: 'items', verb: 'queue', entries: [slide] }, open: true }]);
    expect(useUi.getState().notice?.text).toBe('Added to the run sheet: Slide 2');
    dirty = true;
    fireEvent.click(handle);
    await flush();
    expect(env.sent).toHaveLength(1);
    expect(useUi.getState().notice).toEqual({ text: 'Save the deck first; the Live Studio reads saved slides.', error: true });
  });

  it('uses a pointer drag on Windows; the click that ends a drag adds nothing, Enter after it does', async () => {
    env.platform = 'windows';
    const target = document.createElement('div');
    target.dataset.liveDrop = 'dock';
    document.body.append(target);
    document.elementFromPoint = () => target;
    const drops: unknown[] = [];
    target.addEventListener(LIVE_DROP_EVENT, (e) => {
      const d = (e as CustomEvent<{ phase: string; drag?: unknown }>).detail;
      if (d.phase === 'drop') drops.push(d.drag);
    });
    render(<LiveDragHandle label="Slide 2" entries={() => [slide]} />);
    const handle = screen.getByRole('button', { name: /Slide 2$/ });
    expect(handle.getAttribute('draggable')).toBe('false');
    fireEvent.pointerDown(handle, { button: 0, pointerId: 1, clientX: 0, clientY: 0 });
    const move = new Event('pointermove');
    Object.assign(move, { pointerId: 1, clientX: 40, clientY: 40, preventDefault: () => undefined });
    for (const [k, v] of Object.entries({ pointerId: 1, clientX: 40, clientY: 40 })) Object.defineProperty(move, k, { value: v });
    act(() => void window.dispatchEvent(move));
    const up = new Event('pointerup');
    for (const [k, v] of Object.entries({ pointerId: 1, clientX: 40, clientY: 40 })) Object.defineProperty(up, k, { value: v });
    act(() => void window.dispatchEvent(up));
    expect(drops).toEqual([{ entries: [slide], hint: null }]);
    fireEvent.click(handle, { detail: 1 });
    await flush();
    expect(env.sent).toEqual([]);
    // A drag that ended elsewhere (on the dock) brings no click to the grip: Enter afterwards still adds.
    fireEvent.pointerDown(handle, { button: 0, pointerId: 1, clientX: 0, clientY: 0 });
    act(() => void window.dispatchEvent(move));
    act(() => void window.dispatchEvent(up));
    expect(drops).toHaveLength(2);
    fireEvent.click(handle, { detail: 0 });
    await flush();
    expect(env.sent).toEqual([{ message: { type: 'items', verb: 'queue', entries: [slide] }, open: true }]);
    target.remove();
  });
});

describe('grips on the S6 cards', () => {
  const dragOf = (handle: HTMLElement) => {
    const data = new Map<string, string>();
    const dataTransfer = { setData: (k: string, v: string) => void data.set(k, v), getData: (k: string) => data.get(k) ?? '', setDragImage: () => undefined, types: [] as string[], effectAllowed: 'none' };
    fireEvent.dragStart(handle, { dataTransfer });
    return decodeLiveDrag(data.get(LIVE_ITEM_MIME) ?? '');
  };

  it('the comparison carries its compare entry, and offers no grip with fewer than two free editions', () => {
    const columns = [
      { version: 'KJV', title: 'King James', protected: false },
      { version: 'LUT1912', title: 'Luther 1912', protected: false },
      { version: 'XPROT', title: 'Protected', protected: true },
    ] as unknown as Parameters<typeof CompareOnAir>[0]['columns'];
    const { unmount } = render(<CompareOnAir from={43003016} to={43003016} columns={columns} base={null} chosen={undefined} onChoose={() => undefined} />);
    const handle = document.querySelector<HTMLElement>('.live-drag-handle');
    expect(handle).not.toBeNull();
    expect(dragOf(handle!)?.entries).toEqual([expect.objectContaining({ kind: 'compare', ranges: [[43003016, 43003016]], editions: ['KJV', 'LUT1912'] })]);
    unmount();
    render(<CompareOnAir from={43003016} to={43003016} columns={columns?.slice(0, 1) ?? null} base={null} chosen={undefined} onChoose={() => undefined} />);
    expect(document.querySelector('.live-drag-handle')).toBeNull();
  });

  it('the word study carries the studied word once the lexicon answered, and none for an unknown number', async () => {
    const { unmount } = render(<WordStudyOnAir testament="NT" strong={26} />);
    await flush();
    const handle = screen.getByRole('button', { name: /ἀγάπη$/ });
    expect(dragOf(handle)?.entries).toEqual([expect.objectContaining({ kind: 'word', lemma: 'ἀγάπη', strong: 'G26' })]);
    unmount();
    render(<WordStudyOnAir testament="NT" strong={27} />);
    await flush();
    expect(document.querySelector('.live-drag-handle')).toBeNull();
  });
});
