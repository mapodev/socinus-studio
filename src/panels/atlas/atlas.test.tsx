// @vitest-environment happy-dom
/** The atlas clears an old error once data loads again, and every place is reachable by keyboard. */
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useLinks, useSettings } from '../../app/store';
import type { PanelProps } from '../registry';

const views = vi.hoisted(() => ({
  atlasMap: vi.fn(),
  placesAt: vi.fn(),
  atlasPlace: vi.fn(),
}));
vi.mock('../../ipc/openviews', async (orig) => ({ ...(await orig<typeof import('../../ipc/openviews')>()), openViewsApi: views }));

const { AtlasPanel } = await import('./AtlasPanel');

const map = {
  available: true,
  basemap: [],
  places: [{ id: 'bethlehem', name: 'Bethlehem', types: 'settlement', lon: 35.2, lat: 31.7, verses: 44 }],
  socinian: [{ id: 'rakow', name: 'Raków', nameHist: 'Racovia', lon: 21.0, lat: 50.7, note: 'Racovian Academy', source: 'Wilbur' }],
};

function props(params: Record<string, unknown>): PanelProps {
  return { params, api: { id: 'a', title: 'a', updateParameters: vi.fn() } } as unknown as PanelProps;
}

beforeEach(() => {
  (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {};
  useSettings.setState({ uiLang: 'en' });
  views.atlasMap.mockResolvedValue(map);
  views.atlasPlace.mockResolvedValue(null);
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('AtlasPanel', () => {
  it('clears the error of a failed load once the next load succeeds', async () => {
    views.placesAt.mockRejectedValueOnce(new Error('database busy')).mockResolvedValue([]);
    act(() => useLinks.getState().setPassage('A', { book: 40, chapter: 2, verse: 1 }));
    render(<AtlasPanel {...props({ group: 'A' })} />);
    await screen.findByText(/database busy/);
    act(() => useLinks.getState().setPassage('A', { book: 40, chapter: 2, verse: 5 }));
    await waitFor(() => expect(views.placesAt).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.queryByText(/database busy/)).toBeNull());
  });

  it('finds Socinian places in the search, so every map place is reachable by keyboard', async () => {
    views.placesAt.mockResolvedValue([]);
    const p = props({});
    render(<AtlasPanel {...p} />);
    await waitFor(() => expect(views.atlasMap).toHaveBeenCalled());
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'rakow' } });
    fireEvent.click(await screen.findByRole('button', { name: /Racovia/ }));
    expect(p.api.updateParameters).toHaveBeenLastCalledWith(expect.objectContaining({ socinian: 'rakow', place: null }));
  });

  // QA 0.4.0 B10: the markers of the passage and the Socinian places are focusable buttons on the map.
  it('lets the keyboard focus and choose markers on the map', async () => {
    views.placesAt.mockResolvedValue([{ id: 'bethlehem', name: 'Bethlehem', lon: 35.2, lat: 31.7, canonIds: [40002001] }]);
    act(() => useLinks.getState().setPassage('A', { book: 40, chapter: 2, verse: 1 }));
    const p = props({ group: 'A', socinianLayer: true });
    render(<AtlasPanel {...p} />);
    const marker = await screen.findByRole('button', { name: 'Bethlehem' });
    expect(marker.getAttribute('tabindex')).toBe('0');
    fireEvent.keyDown(marker, { key: 'Enter' });
    expect(p.api.updateParameters).toHaveBeenLastCalledWith(expect.objectContaining({ place: 'bethlehem', socinian: null }));
    const soc = screen.getByRole('button', { name: 'Raków' });
    expect(soc.getAttribute('tabindex')).toBe('0');
    fireEvent.keyDown(soc, { key: ' ' });
    expect(p.api.updateParameters).toHaveBeenLastCalledWith(expect.objectContaining({ socinian: 'rakow', place: null }));
  });
});

describe('AtlasPanel map interaction', () => {
  const viewBox = () => document.querySelector('.atlas-map svg')!.getAttribute('viewBox')!.split(' ').map(Number);
  const nextFrame = () => act(() => new Promise<void>((done) => requestAnimationFrame(() => done())));

  beforeEach(() => {
    views.placesAt.mockResolvedValue([]);
    const proto = Element.prototype as unknown as Record<string, unknown>;
    proto.setPointerCapture ??= () => undefined;
  });

  it('adds up wheel ticks that arrive within one frame and renders once per frame', async () => {
    render(<AtlasPanel {...props({})} />);
    await waitFor(() => expect(views.atlasMap).toHaveBeenCalled());
    await nextFrame();
    const [, , w0] = viewBox();
    const svg = document.querySelector('.atlas-map svg')!;
    fireEvent.wheel(svg, { deltaY: 100, clientX: 0, clientY: 0 });
    fireEvent.wheel(svg, { deltaY: 100, clientX: 0, clientY: 0 });
    expect(viewBox()[2]).toBe(w0); // not yet rendered: waits for the frame
    await nextFrame();
    expect(viewBox()[2]).toBeCloseTo(w0! * Math.exp(0.3), 6);
  });

  it('stops panning when the gesture is cancelled', async () => {
    render(<AtlasPanel {...props({})} />);
    await waitFor(() => expect(views.atlasMap).toHaveBeenCalled());
    await nextFrame();
    const svg = document.querySelector('.atlas-map svg')!;
    const before = viewBox();
    fireEvent.pointerDown(svg, { button: 0, clientX: 100, clientY: 100, pointerId: 1 });
    fireEvent.pointerCancel(svg, { pointerId: 1 });
    fireEvent.pointerMove(svg, { clientX: 300, clientY: 250, pointerId: 1 });
    await nextFrame();
    expect(viewBox()).toEqual(before);
    // A right-button press does not start a drag either.
    fireEvent.pointerDown(svg, { button: 2, clientX: 100, clientY: 100, pointerId: 2 });
    fireEvent.pointerMove(svg, { clientX: 300, clientY: 250, pointerId: 2 });
    await nextFrame();
    expect(viewBox()).toEqual(before);
    // The primary button still pans.
    fireEvent.pointerDown(svg, { button: 0, clientX: 100, clientY: 100, pointerId: 3 });
    fireEvent.pointerMove(svg, { clientX: 300, clientY: 250, pointerId: 3 });
    await nextFrame();
    expect(viewBox()).not.toEqual(before);
  });

  it('keeps the map of the language chosen last when answers arrive out of order', async () => {
    let answerDe: (m: typeof map) => void = () => undefined;
    views.atlasMap.mockImplementation((lang: string) =>
      lang === 'de' ? new Promise((done) => (answerDe = done)) : Promise.resolve({ ...map, places: [{ ...map.places[0]!, name: 'Bethlehem EN' }] }),
    );
    useSettings.setState({ uiLang: 'de' });
    render(<AtlasPanel {...props({})} />);
    act(() => useSettings.setState({ uiLang: 'en' }));
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'bethlehem' } });
    await screen.findByRole('button', { name: /Bethlehem EN/ });
    await act(async () => answerDe({ ...map, places: [{ ...map.places[0]!, name: 'Bethlehem DE' }] }));
    expect(screen.queryByRole('button', { name: /Bethlehem DE/ })).toBeNull();
    expect(screen.getByRole('button', { name: /Bethlehem EN/ })).toBeTruthy();
  });
});
