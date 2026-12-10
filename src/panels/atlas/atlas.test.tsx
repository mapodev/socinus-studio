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
