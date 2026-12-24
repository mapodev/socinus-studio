// @vitest-environment happy-dom
/**
 * The video filters dock (package O): nothing without a selected layer, the gallery of an empty
 * list, add/toggle/reorder/remove, slider edits merging into one undo step, the key colour presets,
 * picking and importing a LUT, and the add menu.
 */
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LiveMediaImport, LiveMediaItem, LiveSettings } from '../../ipc/api';

const state = vi.hoisted(() => ({ items: [] as LiveMediaItem[], imported: [] as (string | null)[], importResult: null as LiveMediaImport | null }));

vi.mock('../../ipc/api', async (original) => ({
  ...(await original<typeof import('../../ipc/api')>()),
  liveApi: {
    mediaList: async () => ({ items: state.items, totalBytes: 0, maxBytes: 1, maxItems: 1 }),
    mediaImport: async (kind: string | null) => {
      state.imported.push(kind);
      const r = state.importResult!;
      state.items = [...r.added, ...state.items];
      return r;
    },
  },
}));

const { FiltersPanel } = await import('./FiltersPanel');
const { createLiveStore, LiveStoreContext } = await import('../store');
const { useSettings } = await import('../../app/store');
const { editedScene } = await import('../scene/edit');
const { filtersOf, MAX_VIDEO_FILTERS, newVideoFilter, addVideoFilter } = await import('../filters/model');
const { stepHistory } = await import('./CanvasEditor');

const settings: LiveSettings = { config: { destinations: [], video: '720p30' }, keys: [], presets: [], platform: { supported: true, reason: null, os: 'macos', version: '15.0' }, movedKeys: [] };
const lutItem = (id: string, name: string): LiveMediaItem => ({ id, kind: 'lut', format: 'cube', name, bytes: 100, width: null, height: null, durationMs: null, addedAt: 0, thumb: null });

function setup(select = true) {
  const store = createLiveStore(settings);
  const item = editedScene(store.getState().show).items[0]!;
  if (select) store.setState((s) => ({ editor: { ...s.editor, selected: item.id } }));
  render(
    <LiveStoreContext value={store}>
      <FiltersPanel />
    </LiveStoreContext>,
  );
  const source = () => store.getState().show.sources.find((s) => s.id === item.sourceId)!;
  return { store, source };
}

const click = async (el: HTMLElement) => act(async () => void fireEvent.click(el));

beforeEach(() => {
  useSettings.setState({ uiLang: 'en' });
  state.items = [];
  state.imported = [];
});
afterEach(cleanup);

describe('filters dock', () => {
  it('asks for a layer when none is selected', () => {
    setup(false);
    expect(screen.getByText('Select a layer to edit the filters of its source.')).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Add filter' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('adds a filter from the gallery, opened, and undoes it', async () => {
    const { store, source } = setup();
    const gallery = screen.getAllByRole('button').filter((b) => b.classList.contains('live-filters-kind'));
    expect(gallery.map((b) => b.textContent)).toEqual(['Colour correction', 'Chroma key', 'Colour key', 'LUT (colour table)', 'Sharpen', 'Blur', 'Image mask / blend', 'Scroll']);
    await click(screen.getByRole('button', { name: 'Chroma key' }));
    expect(filtersOf(source())).toHaveLength(1);
    expect(filtersOf(source())[0]).toMatchObject({ kind: 'chromaKey', similarity: 400 });
    const row = screen.getByRole('button', { name: 'Properties of Chroma key' });
    expect(row.getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByLabelText('Similarity')).toBeTruthy();
    await act(async () => stepHistory(store, 'undo'));
    expect('filters' in source()).toBe(false);
  });

  it('edits numbers with sliders, a drag merging into one undo step, and resets them', async () => {
    const { store, source } = setup();
    await click(screen.getByRole('button', { name: 'Colour correction' }));
    const hue = screen.getByLabelText('Hue') as HTMLInputElement;
    for (const v of ['10', '20', '45']) await act(async () => void fireEvent.change(hue, { target: { value: v } }));
    expect(filtersOf(source())[0]).toMatchObject({ hue: 45 });
    expect(screen.getByText('45°')).toBeTruthy();
    // Add + one merged drag.
    expect(store.getState().editor.history.past).toHaveLength(2);
    await act(async () => void fireEvent.doubleClick(hue));
    expect(filtersOf(source())[0]).toMatchObject({ hue: 0 });
    await act(async () => void fireEvent.change(screen.getByLabelText('Brightness'), { target: { value: '0.3' } }));
    await click(screen.getByRole('button', { name: 'Reset' }));
    expect(filtersOf(source())[0]).toMatchObject({ brightness: 0, hue: 0 });
  });

  it('switches, reorders (buttons and Alt+arrows) and removes filters', async () => {
    const { source } = setup();
    await click(screen.getByRole('button', { name: 'Blur' }));
    await click(screen.getByRole('button', { name: 'Add filter' }));
    await click(within(screen.getByRole('menu')).getByText('Sharpen'));
    const kinds = () => filtersOf(source()).map((f) => f.kind);
    expect(kinds()).toEqual(['blur', 'sharpen']);
    await click(screen.getByRole('switch', { name: 'Apply Blur' }));
    expect(filtersOf(source())[0]!.on).toBe(false);
    await click(screen.getAllByRole('button', { name: 'Move down' })[0]!);
    expect(kinds()).toEqual(['sharpen', 'blur']);
    await act(async () => void fireEvent.keyDown(screen.getByRole('button', { name: 'Properties of Blur' }), { key: 'ArrowUp', altKey: true }));
    expect(kinds()).toEqual(['blur', 'sharpen']);
    await click(screen.getByRole('button', { name: 'Remove Blur' }));
    await click(screen.getByRole('button', { name: 'Remove Sharpen' }));
    expect('filters' in source()).toBe(false);
    expect(screen.getByText('No filters yet. They act on this source in every scene and in both formats.')).toBeTruthy();
  });

  it('chooses key colours from presets', async () => {
    const { source } = setup();
    await click(screen.getByRole('button', { name: 'Colour key' }));
    expect(screen.getByRole('button', { name: 'Green' }).getAttribute('aria-pressed')).toBe('true');
    await click(screen.getByRole('button', { name: 'Blue' }));
    expect(filtersOf(source())[0]).toMatchObject({ keyColour: '#0000ff' });
  });

  it('picks a LUT of the library and imports a new one', async () => {
    state.items = [lutItem('a'.repeat(64), 'Warm.cube')];
    const { source } = setup();
    await click(screen.getByRole('button', { name: 'LUT (colour table)' }));
    expect(screen.getByText('Choose a file')).toBeTruthy();
    await click(await screen.findByRole('button', { name: 'Choose Warm.cube' }));
    expect(filtersOf(source())[0]).toMatchObject({ mediaId: 'a'.repeat(64) });
    const fresh = lutItem('b'.repeat(64), 'Teal.cube');
    state.importResult = { added: [fresh], existing: [], failed: [{ name: 'broken.cube', reason: 'damaged', limit: null }] };
    await click(screen.getByRole('button', { name: 'Import .cube …' }));
    expect(state.imported).toEqual(['lut']);
    expect(filtersOf(source())[0]).toMatchObject({ mediaId: 'b'.repeat(64) });
    expect(screen.getByText('Not taken: broken.cube (format, size or a broken table).')).toBeTruthy();
  });

  it('shows the count and stops adding at the limit', async () => {
    const { store } = setup();
    const id = editedScene(store.getState().show).items[0]!.sourceId;
    await act(async () => {
      let show = store.getState().show;
      for (let i = 0; i < MAX_VIDEO_FILTERS; i++) show = addVideoFilter(show, id, newVideoFilter('sharpen', `s${i}`));
      store.setState({ show });
    });
    expect(screen.getByText(String(MAX_VIDEO_FILTERS))).toBeTruthy();
    expect(screen.getByText(`At most ${MAX_VIDEO_FILTERS} filters per source.`)).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Add filter' }) as HTMLButtonElement).disabled).toBe(true);
  });
});
