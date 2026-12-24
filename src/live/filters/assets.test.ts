/**
 * Files of the video filters in the window (package O): LUTs and mask pictures go to the engine once
 * per engine, again to a new engine, are taken back when no filter uses them, masks wait for the
 * media list, and a file that fails is reported once until the library changes.
 */
import { describe, expect, it, vi } from 'vitest';
import type { LiveMediaItem, LiveMediaLibrary, LiveSettings } from '../../ipc/api';
import { createLiveStore, type LiveStore } from '../store';
import { startFilterAssets, type FilterAssetDeps, type FilterAssetSink } from './assets';
import { addVideoFilter, newVideoFilter, patchVideoFilter, removeVideoFilter } from './model';

const settings = (): LiveSettings => ({ config: { destinations: [], video: '720p30' }, keys: [], presets: [], platform: { supported: true, reason: null, os: 'macos', version: '15.0' }, movedKeys: [] });

function sink() {
  const sent: string[] = [];
  const engine: FilterAssetSink = {
    filterLut: (id, size, data) => void sent.push(data ? `lut ${id} ${size} ${data.length}` : `lut ${id} gone`),
    filterImage: (id, bitmap) => void sent.push(bitmap ? `image ${id}` : `image ${id} gone`),
  };
  return { engine, sent };
}

const item = (id: string, kind: LiveMediaItem['kind']): LiveMediaItem => ({ id, kind, format: kind === 'lut' ? 'cube' : 'png', name: `${id}.file`, bytes: 10, width: 100, height: 50, durationMs: null, addedAt: 0, thumb: null });
const library = (...items: LiveMediaItem[]): LiveMediaLibrary => ({ items, totalBytes: 0, maxBytes: 1, maxItems: 10 });

function setup(deps: Partial<FilterAssetDeps> = {}) {
  const store: LiveStore = createLiveStore(settings());
  const errors: string[] = [];
  const lut = vi.fn(async (id: string) => {
    if (id === 'bad') throw new Error('LUT has no size');
    return { size: 2, data: new Uint8Array(32) };
  });
  const image = vi.fn(async (m: LiveMediaItem) => ({ width: m.width, height: m.height, close: vi.fn() }) as unknown as ImageBitmap);
  const assets = startFilterAssets(store, (e, id) => errors.push(`${id}: ${(e as Error).message}`), { lut, image, ...deps });
  const source = store.getState().show.sources[0]!.id;
  const edit = (fn: (s: ReturnType<typeof store.getState>['show']) => ReturnType<typeof store.getState>['show']) => store.setState({ show: fn(store.getState().show) });
  return { store, errors, lut, image, assets, source, edit };
}

const flush = () => new Promise((r) => setTimeout(r, 0));

describe('filter assets', () => {
  it('sends a LUT once per engine, to a new engine again, and takes it back when unused', async () => {
    const { store, lut, source, edit, assets } = setup();
    const first = sink();
    store.setState({ engine: first.engine as never, engineGen: 1 });
    edit((s) => addVideoFilter(s, source, { ...newVideoFilter('lut', 'l1'), mediaId: 'cube-a' } as never));
    await flush();
    expect(first.sent).toEqual(['lut cube-a 2 32']);
    // Other edits send nothing again.
    edit((s) => patchVideoFilter(s, source, 'l1', { amount: 0.5 }));
    await flush();
    expect(first.sent).toHaveLength(1);
    // A new engine gets it again, parsed once.
    const second = sink();
    store.setState({ engine: second.engine as never, engineGen: 2 });
    await flush();
    expect(second.sent).toEqual(['lut cube-a 2 32']);
    expect(lut).toHaveBeenCalledTimes(1);
    // Switched off: taken back from the worker.
    edit((s) => patchVideoFilter(s, source, 'l1', { on: false }));
    await flush();
    expect(second.sent.at(-1)).toBe('lut cube-a gone');
    assets.dispose();
  });

  it('sends mask pictures once the media list is there', async () => {
    const { store, image, source, edit, errors } = setup();
    const e = sink();
    store.setState({ engine: e.engine as never, engineGen: 1 });
    edit((s) => addVideoFilter(s, source, { ...newVideoFilter('mask', 'm1'), mediaId: 'pic-a' } as never));
    await flush();
    expect(e.sent).toEqual([]);
    store.setState({ media: library(item('pic-a', 'image')) });
    await flush();
    expect(e.sent).toEqual(['image pic-a']);
    expect(image).toHaveBeenCalledWith(expect.objectContaining({ id: 'pic-a' }), 4096);
    edit((s) => removeVideoFilter(s, source, 'm1'));
    await flush();
    expect(e.sent.at(-1)).toBe('image pic-a gone');
    expect(errors).toEqual([]);
  });

  it('reports a file that fails once, and tries again when the library changes', async () => {
    const { store, source, edit, errors, lut } = setup();
    const e = sink();
    store.setState({ engine: e.engine as never, engineGen: 1, media: library() });
    edit((s) => addVideoFilter(s, source, { ...newVideoFilter('lut', 'l1'), mediaId: 'bad' } as never));
    await flush();
    edit((s) => addVideoFilter(s, source, { ...newVideoFilter('mask', 'm1'), mediaId: 'gone' } as never));
    await flush();
    edit((s) => patchVideoFilter(s, source, 'l1', { amount: 0.3 }));
    await flush();
    expect(errors).toEqual(['bad: LUT has no size', 'gone: not in the media library']);
    expect(lut).toHaveBeenCalledTimes(1);
    expect(e.sent).toEqual([]);
    store.setState({ media: library(item('gone', 'image')) });
    await flush();
    expect(lut).toHaveBeenCalledTimes(2);
    expect(e.sent).toEqual(['image gone']);
  });

  it('drops a picture that arrives after the engine changed or the assets stopped', async () => {
    let resolve: (b: ImageBitmap) => void = () => undefined;
    const close = vi.fn();
    const { store, source, edit, assets } = setup({ image: () => new Promise((r) => (resolve = r)) });
    const e = sink();
    store.setState({ engine: e.engine as never, engineGen: 1, media: library(item('pic', 'image')) });
    edit((s) => addVideoFilter(s, source, { ...newVideoFilter('mask', 'm'), mediaId: 'pic' } as never));
    assets.dispose();
    resolve({ close } as unknown as ImageBitmap);
    await flush();
    expect(e.sent).toEqual([]);
    expect(close).toHaveBeenCalled();
  });
});
