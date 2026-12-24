// @vitest-environment happy-dom
/**
 * Sources panel (package D): the "Add source" menu of the layer list and the properties of the
 * selected layer's source (text, colour, image, slideshow), with the painters on fakes.
 */
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LiveMediaImport, LiveMediaItem, LiveSettings } from '../../ipc/api';
import type { ColourSource, ImageSource, SlideshowSource, TextSource } from '../scene/model';

const state = vi.hoisted(() => ({
  items: [] as LiveMediaItem[],
  importResult: null as LiveMediaImport | null,
  steps: [] as [string, number][],
}));

vi.mock('../../ipc/api', async (original) => ({
  ...(await original<typeof import('../../ipc/api')>()),
  liveMediaUrl: (id: string, thumb = false) => `livemedia://localhost/${id}${thumb ? '.thumb' : ''}`,
  liveApi: {
    mediaList: async () => ({ items: state.items, totalBytes: 0, maxBytes: 1, maxItems: 1 }),
    mediaImport: async () => {
      const r = state.importResult!;
      state.items = [...r.added, ...state.items];
      return r;
    },
  },
}));

// The painters run on fakes (no OffscreenCanvas or decoder in happy-dom); slideshow steps are recorded.
vi.mock('../sources/pictures', async (original) => {
  const real = await original<typeof import('../sources/pictures')>();
  const fakes = await import('../sources/testFakes');
  return {
    ...real,
    startPictureSources: (...args: Parameters<typeof real.startPictureSources>) => {
      const c = fakes.fakeCanvases();
      const runner = real.startPictureSources(args[0], args[1], fakes.deps({ canvas: c.make as never, decode: fakes.fakeDecoder().decode }));
      return {
        ...runner,
        step: (id: string, delta: 1 | -1) => {
          state.steps.push([id, delta]);
          return runner.step(id, delta);
        },
      };
    },
  };
});

const { SourcesPanel } = await import('./SourcesPanel');
const { LayersPanel } = await import('./LayersPanel');
const { createLiveStore, LiveStoreContext } = await import('../store');
const { useSettings } = await import('../../app/store');
const { editedScene } = await import('../scene/edit');

const settings: LiveSettings = {
  config: { destinations: [], video: '720p30' },
  keys: [],
  presets: [],
  platform: { supported: true, reason: null, os: 'macos', version: '15.0' },
  movedKeys: [],
};

const pic = (id: string, name: string): LiveMediaItem => ({ id: id.repeat(64).slice(0, 64), kind: 'image', format: 'png', name, bytes: 1, width: 1920, height: 1080, durationMs: null, addedAt: 1, thumb: 'jpg' });

beforeEach(() => {
  useSettings.setState({ uiLang: 'en' });
  state.items = [pic('a', 'Cross.png'), pic('b', 'Church.png')];
  state.importResult = null;
  state.steps = [];
});
afterEach(() => cleanup());

async function settle() {
  for (let i = 0; i < 10; i++) await act(async () => undefined);
}

function mount() {
  const store = createLiveStore(settings);
  store.setState({ media: { items: state.items, totalBytes: 0, maxBytes: 1, maxItems: 1 } });
  render(
    <LiveStoreContext value={store}>
      <div className="live-dock">
        <LayersPanel />
        <SourcesPanel />
      </div>
    </LiveStoreContext>,
  );
  return store;
}

const layers = () => within(screen.getByRole('list', { name: 'Layers' }));

async function add(kind: string) {
  fireEvent.click(screen.getByRole('button', { name: 'Add source' }));
  const menu = screen.getByRole('menu', { name: 'Add source' });
  fireEvent.click(within(menu).getByRole('menuitem', { name: kind }));
  await settle();
}

const source = <S,>(store: ReturnType<typeof createLiveStore>, kind: string) => store.getState().show.sources.find((s) => s.kind === kind) as S;

describe('add source menu', () => {
  it('offers the picture kinds and existing sources, and adds a selected layer', async () => {
    const store = mount();
    await settle();
    expect(screen.getByText('Select a layer to set up its source.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Add source' }));
    const menu = screen.getByRole('menu', { name: 'Add source' });
    expect(within(menu).getAllByRole('menuitem').map((b) => b.textContent)).toEqual(['Image', 'Slideshow', 'Colour', 'Text', 'Existing source']);
    // Camera and verse are in the only scene already.
    expect((within(menu).getByRole('menuitem', { name: 'Existing source' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(within(menu).getByRole('menuitem', { name: 'Text' }));
    await settle();
    const scene = editedScene(store.getState().show);
    const top = scene.items.at(-1)!;
    expect(store.getState().editor.selected).toBe(top.id);
    expect(source<TextSource>(store, 'text').text).toBe('Title');
    expect(layers().getAllByRole('listitem')[0]!.textContent).toContain('Text');
    expect(screen.getByRole('heading', { name: /Properties · Text: Title/ })).toBeTruthy();
  });

  it('puts a colour at the bottom and numbers a second source of a kind', async () => {
    const store = mount();
    await add('Colour');
    await add('Colour');
    const scene = editedScene(store.getState().show);
    const colours = store.getState().show.sources.filter((s) => s.kind === 'colour');
    expect(colours.map((c) => c.name)).toEqual(['', 'Colour 2']);
    expect(scene.items[0]!.sourceId).toBe(colours[1]!.id);
    expect(scene.items[1]!.sourceId).toBe(colours[0]!.id);
  });

  it('adds an existing source of another scene', async () => {
    const store = mount();
    await add('Text');
    const textId = source<TextSource>(store, 'text').id;
    act(() => store.setState((s) => ({ show: { ...s.show, scenes: [...s.show.scenes, { id: 'scene-2', name: '', items: [] }], programSceneId: 'scene-2' } })));
    fireEvent.click(screen.getByRole('button', { name: 'Add source' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Existing source' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Text: Title' }));
    await settle();
    expect(editedScene(store.getState().show).items.map((i) => i.sourceId)).toEqual([textId]);
    expect(store.getState().show.sources.filter((s) => s.kind === 'text')).toHaveLength(1);
  });
});

describe('properties', () => {
  it('edits a text: content, font, size, alignment, options and ticker', async () => {
    const store = mount();
    await add('Text');
    fireEvent.change(screen.getByRole('textbox', { name: 'Text' }), { target: { value: 'Welcome\nto the service' } });
    fireEvent.change(screen.getByRole('combobox', { name: 'Font' }), { target: { value: 'hebrew' } });
    const size = screen.getByRole('spinbutton', { name: 'Size (px)' });
    fireEvent.change(size, { target: { value: '1' } });
    expect(source<TextSource>(store, 'text').size).toBe(64);
    fireEvent.change(size, { target: { value: '120' } });
    fireEvent.blur(size);
    fireEvent.click(screen.getByRole('button', { name: 'Right' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Outline' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Ticker' }));
    const speed = screen.getByRole('spinbutton', { name: 'Speed (px/s)' });
    fireEvent.change(speed, { target: { value: '5000' } });
    fireEvent.blur(speed);
    expect(source<TextSource>(store, 'text')).toMatchObject({ text: 'Welcome\nto the service', font: 'hebrew', size: 120, align: 'end', outline: '#000000', ticker: true, tickerSpeed: 2000 });
    // Source edits are not editor undo steps (only the added layer is).
    expect(store.getState().editor.history.past).toHaveLength(1);
  });

  it('gives a text a countdown (package N): {time} added, minutes or a time of day, and off again', async () => {
    const store = mount();
    await add('Text');
    fireEvent.change(screen.getByRole('textbox', { name: 'Text' }), { target: { value: 'Starting in' } });
    fireEvent.click(screen.getByRole('checkbox', { name: 'Countdown' }));
    expect(source<TextSource>(store, 'text')).toMatchObject({ text: 'Starting in {time}', countdown: { mode: 'duration', seconds: 300 } });
    const minutes = screen.getByRole('spinbutton', { name: 'Minutes' });
    fireEvent.change(minutes, { target: { value: '10' } });
    fireEvent.blur(minutes);
    expect(source<TextSource>(store, 'text').countdown?.seconds).toBe(600);
    fireEvent.change(screen.getByRole('combobox', { name: 'Counts' }), { target: { value: 'until' } });
    fireEvent.change(screen.getByLabelText('Time'), { target: { value: '09:30' } });
    expect(source<TextSource>(store, 'text').countdown).toEqual({ mode: 'until', seconds: 600, at: '09:30' });
    fireEvent.click(screen.getByRole('checkbox', { name: 'Countdown' }));
    expect(source<TextSource>(store, 'text').countdown).toBeUndefined();
    expect(source<TextSource>(store, 'text').text).toBe('Starting in {time}');
  });

  it('switches a colour to a radial gradient with a stop, and back to solid', async () => {
    const store = mount();
    await add('Colour');
    const fill = screen.getByRole('combobox', { name: 'Fill' });
    fireEvent.change(fill, { target: { value: 'radial' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add a colour in between' }));
    fireEvent.change(screen.getByRole('slider', { name: 'Position of colour 1 (%)' }), { target: { value: '25' } });
    fireEvent.change(screen.getByRole('spinbutton', { name: 'Opacity of End (%)' }), { target: { value: '50' } });
    const c = source<ColourSource>(store, 'colour');
    expect(c.shape).toBe('radial');
    expect(c.colour2).toMatch(/^#[0-9a-f]{6}80$/);
    expect(c.stops).toEqual([{ colour: '#ffffff', at: 0.25 }]);
    fireEvent.change(fill, { target: { value: 'solid' } });
    expect(source<ColourSource>(store, 'colour').colour2).toBeNull();
    expect(screen.queryByRole('button', { name: 'Add a colour in between' })).toBeNull();
  });

  it('picks a picture for an image, imports one, and sets the fit of the layer', async () => {
    const store = mount();
    await add('Image');
    expect(screen.getByText('No picture chosen.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Choose Church.png' }));
    expect(source<ImageSource>(store, 'image').mediaId).toBe(pic('b', '').id);
    expect(screen.getByRole('button', { name: 'Choose Church.png' }).getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(screen.getByRole('button', { name: 'Fill' }));
    const item = editedScene(store.getState().show).items.at(-1)!;
    expect(item.layouts.landscape!.fit).toBe('fill');
    state.importResult = { added: [pic('c', 'Altar.png')], existing: [], failed: [{ name: 'logo.svg', reason: 'unsupported', limit: null }] };
    fireEvent.click(screen.getByRole('button', { name: 'Import pictures …' }));
    await settle();
    expect(source<ImageSource>(store, 'image').mediaId).toBe(pic('c', '').id);
    expect(screen.getByText(/Not added: logo\.svg/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Choose Altar.png' })).toBeTruthy();
  });

  it('builds a slideshow: add, reorder, remove, timing, transition and manual steps', async () => {
    const store = mount();
    await add('Slideshow');
    const a = pic('a', '').id;
    const b = pic('b', '').id;
    fireEvent.click(screen.getByRole('button', { name: 'Cross.png in the slideshow' }));
    fireEvent.click(screen.getByRole('button', { name: 'Church.png in the slideshow' }));
    expect(screen.getByRole('button', { name: 'Cross.png in the slideshow' }).getAttribute('aria-pressed')).toBe('true');
    expect(source<SlideshowSource>(store, 'slideshow').mediaIds).toEqual([a, b]);
    fireEvent.click(screen.getByRole('button', { name: 'Move Church.png earlier' }));
    expect(source<SlideshowSource>(store, 'slideshow').mediaIds).toEqual([b, a]);
    fireEvent.change(screen.getByRole('spinbutton', { name: 'Seconds per picture' }), { target: { value: '3' } });
    fireEvent.change(screen.getByRole('combobox', { name: 'Order' }), { target: { value: 'shuffle' } });
    fireEvent.change(screen.getByRole('combobox', { name: 'Transition' }), { target: { value: 'cut' } });
    expect(screen.queryByRole('spinbutton', { name: 'Length (ms)' })).toBeNull();
    fireEvent.click(screen.getByRole('checkbox', { name: 'Loop' }));
    fireEvent.click(screen.getByRole('button', { name: 'Next picture' }));
    expect(state.steps).toEqual([[source<SlideshowSource>(store, 'slideshow').id, 1]]);
    // Clicking a chosen picture in the library takes it out again.
    fireEvent.click(screen.getByRole('button', { name: 'Cross.png in the slideshow' }));
    expect(source<SlideshowSource>(store, 'slideshow')).toMatchObject({ mediaIds: [b], intervalS: 3, order: 'shuffle', transition: 'cut', loop: false });
  });

  it('says so for a source without settings here', async () => {
    const store = mount();
    act(() => store.setState((s) => ({ editor: { ...s.editor, selected: 'item-camera' } })));
    expect(screen.getByText('This source has no settings here.')).toBeTruthy();
  });
});
