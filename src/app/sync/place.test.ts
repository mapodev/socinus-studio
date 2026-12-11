// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const invoke = vi.fn(async (..._a: unknown[]) => undefined as unknown);
vi.mock('@tauri-apps/api/core', () => ({ invoke: (...a: unknown[]) => invoke(...a) }));
vi.mock('@tauri-apps/api/event', () => ({ listen: async () => () => undefined }));
Object.assign(window, { __TAURI_INTERNALS__: {} });

const { DWELL_MS, SETTLE_MS, dismissOffer, isDismissed, placeAnchor, startPlaceRecorder } = await import('./place');
const { useLinks, useSettings } = await import('../store');
const { useMenuContext } = await import('../menu/state');

const places = () => invoke.mock.calls.filter((c) => c[0] === 'sync_set_place').map((c) => (c[1] as { anchor: unknown }).anchor);

beforeEach(() => {
  vi.useFakeTimers();
  invoke.mockClear();
  localStorage.clear();
  useSettings.setState({ defaultVersion: 'LUT1912' });
  useMenuContext.setState({ activeKind: 'reader', readerVersion: 'LUT1912' });
  useLinks.getState().setPassage('A', { book: 43, chapter: 1 });
});
afterEach(() => vi.useRealTimers());

describe('reading place', () => {
  it('names the first verse of a passage, or verse 1 of a chapter', () => {
    expect(placeAnchor({ book: 43, chapter: 3, verse: 16, verseTo: 18 }, 'KJV')).toEqual({ type: 'bible', version: 'KJV', canonFrom: 43003016, canonTo: 43003016 });
    expect(placeAnchor({ book: 43, chapter: 3 }, 'LUT1912')).toEqual({ type: 'bible', version: 'LUT1912', canonFrom: 43003001, canonTo: 43003001 });
  });

  it('sends nothing for the passage restored at start, then each passage that stays', () => {
    const stop = startPlaceRecorder();
    useLinks.getState().setPassage('A', { book: 45, chapter: 8 }); // session restore
    vi.advanceTimersByTime(SETTLE_MS + DWELL_MS);
    expect(places()).toEqual([]);
    useLinks.getState().setPassage('A', { book: 43, chapter: 2 }); // leafing through
    vi.advanceTimersByTime(DWELL_MS / 2);
    useLinks.getState().setPassage('A', { book: 43, chapter: 3, verse: 16 });
    vi.advanceTimersByTime(DWELL_MS);
    expect(places()).toEqual([{ type: 'bible', version: 'LUT1912', canonFrom: 43003016, canonTo: 43003016 }]);
    // the same place again (a verse step back and forth) sends nothing new
    useLinks.getState().setPassage('A', { book: 43, chapter: 3, verse: 17 });
    useLinks.getState().setPassage('A', { book: 43, chapter: 3, verse: 16 });
    vi.advanceTimersByTime(DWELL_MS);
    expect(places().length).toBe(1);
    // the edition is that of the active reader; without one, none (not a guess)
    useMenuContext.setState({ readerVersion: 'KJV' });
    useLinks.getState().setPassage('A', { book: 19, chapter: 23 });
    vi.advanceTimersByTime(DWELL_MS);
    expect(places().at(-1)).toEqual({ type: 'bible', version: 'KJV', canonFrom: 19023001, canonTo: 19023001 });
    useMenuContext.setState({ activeKind: 'notes' });
    useLinks.getState().setPassage('A', { book: 19, chapter: 24 });
    vi.advanceTimersByTime(DWELL_MS);
    expect(places().at(-1)).toEqual({ type: 'bible', version: null, canonFrom: 19024001, canonTo: 19024001 });
    stop();
  });

  it('keeps a dismissal per offer: a newer place of the same device is offered again', () => {
    const o = { id: 'lastRead:bbbbbbbbbbbbbbbb', stamp: '1796774400200.0000.bbbbbbbbbbbbbbbb' };
    expect(isDismissed(o)).toBe(false);
    dismissOffer(o);
    expect(isDismissed(o)).toBe(true);
    expect(isDismissed({ ...o, stamp: '1796774400300.0000.bbbbbbbbbbbbbbbb' })).toBe(false);
  });
});
