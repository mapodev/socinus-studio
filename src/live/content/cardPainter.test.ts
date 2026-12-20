/**
 * Card sources on D's picture runner (package S3): `providePainter` makes the painter, which shows
 * the card on air in its slot and nothing otherwise, fading in and out like E's layers.
 */
import { describe, expect, it, vi } from 'vitest';
import type { LiveSettings } from '../../ipc/api';
import type { LiveEngine } from '../engine';
import { videoSettings } from '../encode';
import { defaultShow, type LiveShow, type RunItem } from '../scene/model';
import { slotLayout } from './slots';
import { createLiveStore } from '../store';
import { fakeLayerDeps } from '../sources/bibleFakes';
import { formatEnvs, startPictureSources } from '../sources/pictures';
import { deps } from '../sources/testFakes';
import { APPEAR_MS, CHANGE_MS, paintedFormats } from '../sources/verse';
import { contentStateOf } from './cards';
import { startContent } from './run';
import { withRunSheet } from '../sources/bible';
import { cardPainter } from './cardPainter';
import './cards/point';

// No document fonts in tests: the card fonts are ready at once.
vi.mock('../sources/verse', async (original) => ({
  ...(await original<typeof import('../sources/verse')>()),
  browserLayerDeps: () => ({ canvas: () => null, fontsReady: () => Promise.resolve() }),
}));

const settings: LiveSettings = {
  config: { destinations: [], video: '720p30' },
  keys: [],
  presets: [],
  platform: { supported: true, reason: null, os: 'macos', version: '15.0' },
  movedKeys: [],
};

/** `show` with a lower-third card source in its first scene, laid out in every format. */
function withPainted(show: LiveShow): LiveShow {
  const layouts = Object.fromEntries(show.formats.map((f) => [f.id, slotLayout('lowerThird', f)]));
  return {
    ...show,
    sources: [...show.sources, { id: 'card-lt', kind: 'card', name: '', placement: 'lowerThird', style: 'ink' }],
    scenes: show.scenes.map((s, i) => (i === 0 ? { ...s, items: [...s.items, { id: 'item-card', sourceId: 'card-lt', name: '', visible: true, locked: false, opacity: 1, layouts }] } : s)),
  };
}

const flush = async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve();
};

describe('card painter', () => {
  it('paints a card still waiting for the fonts when the runner updates it unchanged (a slot added by the take)', async () => {
    const store = createLiveStore(settings);
    const show = withPainted(defaultShow(videoSettings('720p30'), videoSettings('720p30', 'portrait')));
    store.setState({ show });
    const sent: boolean[] = [];
    const layer = fakeLayerDeps();
    let ready: () => void = () => undefined;
    const painter = cardPainter({ store, sink: (b) => void sent.push(!!b), deps: deps({ canvas: layer.deps.canvas as never }), onError: () => undefined }, () => new Promise<void>((r) => (ready = r)));
    const env = formatEnvs(show, new Map(), paintedFormats(show)).get('card-lt')!.get('landscape')!;
    const source = show.sources.find((s) => s.id === 'card-lt')!;
    painter.update(source, env);
    contentStateOf(store).setState({ card: { entryId: 'e1', kind: 'point', sourceId: 'card-lt', pages: [{ kicker: '1', main: 'Punkt', foot: '' }], page: 0 } });
    // The paint waits for the fonts; meanwhile the runner updates the painter with the same picture.
    await flush();
    painter.update(source, { ...env });
    ready();
    await flush();
    expect(sent).toEqual([true]);
    painter.dispose();
  });

  it('paints the card on air in its slot only, fading in, changing and out', async () => {
    const store = createLiveStore(settings);
    store.setState({ show: withPainted(defaultShow(videoSettings('720p30'), videoSettings('720p30', 'portrait'))) });
    const sent: { id: string; on: boolean; fade: number; w: number; h: number }[] = [];
    const engine = { closed: false, sourceBitmap: vi.fn((id: string, b: { width: number; height: number } | null, fade: number) => void sent.push({ id, on: !!b, fade, w: b?.width ?? 0, h: b?.height ?? 0 })) };
    store.setState({ engine: engine as unknown as LiveEngine });
    const layer = fakeLayerDeps();
    const runner = startPictureSources(store, () => undefined, deps({ canvas: layer.deps.canvas as never }));
    await flush();
    // Nothing on air: nothing painted.
    expect(sent).toEqual([]);
    const state = contentStateOf(store);
    state.setState({ card: { entryId: 'e1', kind: 'point', sourceId: 'card-lt', pages: [{ kicker: '1', main: 'Erster Punkt', foot: '' }], page: 0 } });
    await flush();
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ id: 'card-lt', on: true, fade: APPEAR_MS });
    // The 16:9 lower-third box at 720p.
    expect(sent[0]!.w).toBe(Math.round(1280 * (1 - 2 * 0.05 * (720 / 1280))));
    const painted = layer.bitmaps.at(-1)!.calls.filter((c) => c.op === 'fillText').map((c) => String(c.args[0]));
    expect(painted).toContain('Erster Punkt');
    state.setState({ card: { entryId: 'e2', kind: 'point', sourceId: 'card-lt', pages: [{ kicker: '2', main: 'Zweiter', foot: '' }], page: 0 } });
    await flush();
    expect(sent.at(-1)).toMatchObject({ on: true, fade: CHANGE_MS });
    // The same card again paints nothing.
    state.setState({ card: { ...state.getState().card! } });
    await flush();
    expect(sent).toHaveLength(2);
    state.setState({ card: null });
    await flush();
    expect(sent.at(-1)).toMatchObject({ id: 'card-lt', on: false, fade: APPEAR_MS });
    runner.dispose();
  });

  it('paints the take that adds the slot to the program scene (after a switch to a scene without it)', async () => {
    const store = createLiveStore(settings);
    const base = defaultShow(videoSettings('720p30'), videoSettings('720p30', 'portrait'));
    const entries: RunItem[] = [
      { id: 'p1', kind: 'point', number: '1', title: 'Erster', sub: '' },
      { id: 'p2', kind: 'point', number: '2', title: 'Zweiter', sub: '' },
    ];
    const empty = { ...base.scenes[0]!, id: 'scene-2', name: 'B', items: [] };
    store.setState({ show: withRunSheet({ ...base, scenes: [...base.scenes, empty] }, entries), showFile: { id: 'show-1', name: 'Show' } });
    const sent: { id: string; on: boolean }[] = [];
    const engine = { closed: false, sourceBitmap: vi.fn((id: string, b: unknown) => void sent.push({ id, on: !!b })) };
    store.setState({ engine: engine as unknown as LiveEngine });
    const layer = fakeLayerDeps();
    const runner = startPictureSources(store, () => undefined, deps({ canvas: layer.deps.canvas as never }));
    const content = startContent(store, { say: () => undefined, fail: () => undefined, t: (k) => k, uiLang: () => 'de' });
    await flush();
    expect(await content.take(entries[0]!)).toBe(true);
    await flush();
    expect(sent.filter((x) => x.on)).toHaveLength(1);
    store.setState((s) => ({ show: { ...s.show, programSceneId: 'scene-2' } }));
    await flush();
    expect(contentStateOf(store).getState().card).toBeNull();
    expect(await content.take(entries[1]!)).toBe(true);
    await flush();
    expect(sent.filter((x) => x.on)).toHaveLength(2);
    content.dispose();
    runner.dispose();
  });
});
