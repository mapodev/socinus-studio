/** Bible layers (package E): what each layer shows, sizes, layouts, the painter's fades and the runner. */
import { describe, expect, it } from 'vitest';
import { createStore } from 'zustand/vanilla';
import type { LiveSettings } from '../../ipc/api';
import { lowerThirdBox } from '../overlay';
import { defaultShow, type LiveShow, type QuizSource, type VerseSource } from '../scene/model';
import { videoSettings } from '../encode';
import { createLiveStore } from '../store';
import type { BibleState } from './bible';
import { fakeLayerDeps } from './bibleFakes';
import { APPEAR_MS, bibleLayerPainter, bibleLayout, CHANGE_MS, layerEnvs, paintFormat, pictureOf, programHasQuiz, startBibleLayers, switchVerseLayout, type BiblePicture } from './verse';
import { addSourceItem } from './add';
import { flush } from './testFakes';
import type { LivePage } from '../verses';

const labels = { answer: 'Antwort', quiz: 'Bibelquiz' };
const page = (verse: number, part: LivePage['part'] = null): LivePage => ({
  reference: `Joh 3,${verse}`,
  text: `Text ${verse}`,
  edition: 'Lutherbibel 1912',
  canonIds: [43_003_000 + verse],
  at: { book: 43, chapter: 3, verse },
  part,
});

function bibleState(patch: Partial<BibleState> = {}): BibleState {
  return { editions: [], notFree: [], edition: 'LUT1912', verse: null, shown: false, auto: false, quiz: null, external: null, runItem: null, recent: [], loading: false, ...patch };
}

const withVerse = (patch: Partial<BibleState> = {}) =>
  bibleState({ verse: { edition: { code: 'LUT1912' } as never, ranges: [], pages: [page(16), page(17, { index: 1, count: 2 })], page: 1 }, shown: true, ...patch });

const lt: VerseSource = { id: 'v', kind: 'verse', name: '', layout: 'lowerThird', style: 'ink' };
const full: VerseSource = { ...lt, id: 'f', layout: 'fullScreen' };
const quiz: QuizSource = { id: 'q', kind: 'quiz', name: '', style: 'paper' };

describe('what a layer shows', () => {
  it('verse layers show the current page when shown, as lower third or card', () => {
    expect(pictureOf(lt, bibleState(), false, labels)).toBeNull();
    expect(pictureOf(lt, withVerse({ shown: false }), false, labels)).toBeNull();
    expect(pictureOf(lt, withVerse(), false, labels)).toEqual({ kind: 'lowerThird', lt: { reference: 'Joh 3,17 (1/2)', text: 'Text 17', edition: 'Lutherbibel 1912' } });
    expect(pictureOf(full, withVerse(), false, labels)).toEqual({ kind: 'verseCard', card: { reference: 'Joh 3,17 (1/2)', text: 'Text 17', edition: 'Lutherbibel 1912' } });
    expect(pictureOf(quiz, withVerse(), false, labels)).toBeNull();
  });

  it('quiz cards go to quiz layers, or to the lower thirds of a scene without one', () => {
    const q = { question: 'Wer?', options: ['Noah', 'Mose'], answer: 1, revealed: false };
    const b = bibleState({ quiz: q });
    expect(pictureOf(quiz, b, true, labels)).toEqual({ kind: 'quiz', quiz: { kind: 'studio', quiz: q, title: 'Bibelquiz' } });
    expect(pictureOf(lt, b, true, labels)).toBeNull();
    expect(pictureOf(lt, b, false, labels)).toEqual({ kind: 'lowerThird', lt: { reference: 'Wer?', text: 'A) Noah   B) Mose', edition: 'Bibelquiz' } });
    expect(pictureOf(lt, bibleState({ quiz: { ...q, revealed: true } }), false, labels)).toMatchObject({ lt: { text: 'Antwort: B) Mose' } });
    expect(pictureOf(full, b, false, labels)).toBeNull();
    // A workspace quiz wins over both.
    const ext = { reference: 'Frage 1 von 3 · 0:20', text: 'Wer?\nA) Noah', edition: 'Auswahl' };
    expect(pictureOf(quiz, bibleState({ quiz: q, external: ext }), true, labels)).toEqual({ kind: 'quiz', quiz: { kind: 'text', ...ext } });
    expect(pictureOf(lt, withVerse({ external: ext }), false, labels)).toEqual({ kind: 'lowerThird', lt: ext });
  });

  it('knows whether the scene on air shows a quiz layer', () => {
    const show = baseShow();
    expect(programHasQuiz(show)).toBe(false);
    const withQuiz = addSourceItem(show, 'scene-1', quiz, show.formats[0]!, 'item-q');
    expect(programHasQuiz(withQuiz)).toBe(true);
    const hidden = { ...withQuiz, scenes: withQuiz.scenes.map((s) => ({ ...s, items: s.items.map((i) => (i.id === 'item-q' ? { ...i, visible: false } : i)) })) };
    expect(programHasQuiz(hidden)).toBe(false);
  });
});

const settings: LiveSettings = { config: { destinations: [], video: '720p30' }, keys: [], presets: [], platform: { supported: true, reason: null, os: 'macos', version: '15' }, movedKeys: [] };
const baseShow = (): LiveShow => defaultShow(videoSettings('720p30'), videoSettings('720p30', 'portrait'));

describe('layouts and sizes', () => {
  it('a new lower third sits in the title-safe band at the bottom; cards fill the canvas', () => {
    const show = baseShow();
    const f = show.formats[0]!;
    const l = bibleLayout(lt, f);
    const box = lowerThirdBox(f.base);
    expect(l).toMatchObject({ ...box, rotation: 0, fit: 'fit', hidden: false });
    expect(box.x).toBeCloseTo(36 / 1280);
    expect(box.y + box.h).toBeCloseTo(1 - 36 / 720);
    expect(box.h).toBeGreaterThan(0.2);
    expect(box.h).toBeLessThan(0.4);
    expect(bibleLayout(full, f)).toMatchObject({ x: 0, y: 0, w: 1, h: 1 });
    // The "Add source" path of package D uses it.
    const added = addSourceItem(show, 'scene-1', lt, f, 'item-lt');
    expect(added.scenes[0]!.items.at(-1)!.layouts.landscape).toMatchObject(box);
    // Its own band in 9:16 too (not a thin strip derived from 16:9).
    const portrait = show.formats.find((x) => x.id === 'portrait')!;
    const tall = lowerThirdBox(portrait.base);
    expect(added.scenes[0]!.items.at(-1)!.layouts.portrait).toMatchObject(tall);
    // Same short side, but a taller band: the narrower band takes more lines.
    expect(tall.h * portrait.base.h).toBeGreaterThan(box.h * f.base.h * 1.4);
  });

  it('switching layout relays every unlocked item of the source', () => {
    let show = addSourceItem(baseShow(), 'scene-1', lt, baseShow().formats[0]!, 'a');
    show = { ...show, scenes: [...show.scenes, { id: 's2', name: '', items: [{ ...show.scenes[0]!.items.at(-1)!, id: 'b', locked: true }] }] };
    const next = switchVerseLayout(show, 'v', 'fullScreen');
    expect(next.sources.find((s) => s.id === 'v')).toMatchObject({ layout: 'fullScreen', style: 'ink' });
    expect(next.scenes[0]!.items.at(-1)!.layouts.landscape).toMatchObject({ x: 0, y: 0, w: 1, h: 1 });
    expect(next.scenes[0]!.items.at(-1)!.layouts.portrait).toMatchObject({ x: 0, y: 0, w: 1, h: 1 });
    // Back to a lower third: its own band in each format.
    const back = switchVerseLayout(next, 'v', 'lowerThird');
    const portrait = back.formats.find((f) => f.id === 'portrait')!;
    expect(back.scenes[0]!.items.at(-1)!.layouts.portrait).toMatchObject(lowerThirdBox(portrait.base));
    expect(next.scenes[1]!.items[0]!.layouts).toEqual(show.scenes[1]!.items[0]!.layouts);
    expect(switchVerseLayout(next, 'v', 'fullScreen')).toBe(next);
  });

  it('paints at the item box in the displayed output, type scaled to its 1080p unit', () => {
    const show = baseShow();
    const envs = layerEnvs(show);
    // The default verse layer covers the 1280×720 frame.
    expect(envs.get('verse-1')).toEqual({ box: { w: 1280, h: 720 }, unit: 720 / 1080 });
    expect(envs.has('camera-1')).toBe(false);
  });

  it('paints for the format shown in the editor, while live only when it is encoded', () => {
    const show = baseShow();
    const both = { ...show, formats: show.formats.map((f) => ({ ...f, active: true })) };
    const portrait = both.formats.find((f) => f.id === 'portrait')!;
    expect(paintFormat(both, 'portrait', true)).toBe(portrait);
    expect(layerEnvs(both, 'portrait').get('verse-1')).toEqual({ box: { w: portrait.output.w, h: portrait.output.h }, unit: Math.min(portrait.output.w, portrait.output.h) / 1080 });
    // Off air the shown format decides; on air a format nobody receives does not.
    expect(show.formats.find((f) => f.id === 'portrait')!.active).toBe(false);
    expect(paintFormat(show, 'portrait')!.id).toBe('portrait');
    expect(paintFormat(show, 'portrait', true)!.id).toBe('landscape');
    expect(paintFormat(both, 'nope')!.id).toBe('landscape');
  });
});

describe('painter', () => {
  const env = { box: { w: 640, h: 200 }, unit: 1 };
  const ltPic = (text: string): BiblePicture => ({ kind: 'lowerThird', lt: { reference: 'Joh 3,16', text, edition: 'LUT' } });

  it('fades in and out, cross-fades a new picture, cuts a new size, and skips what did not change', async () => {
    const { deps, bitmaps } = fakeLayerDeps();
    const sent: [unknown, number][] = [];
    const p = bibleLayerPainter((b, ms) => void sent.push([b, ms]), deps, (e) => {
      throw e;
    });
    p.update(null, 'ink', env);
    await flush();
    expect(sent).toEqual([]);
    p.update(ltPic('a'), 'ink', env);
    await flush();
    expect(sent.at(-1)).toEqual([bitmaps[0], APPEAR_MS]);
    expect(bitmaps[0]!.calls.some((c) => c.op === 'fillText' && c.args[0] === 'Joh 3,16')).toBe(true);
    p.update(ltPic('a'), 'ink', env);
    await flush();
    expect(sent).toHaveLength(1);
    p.update(ltPic('b'), 'ink', env);
    await flush();
    expect(sent.at(-1)![1]).toBe(CHANGE_MS);
    p.update(ltPic('b'), 'paper', { ...env, box: { w: 800, h: 200 } });
    await flush();
    expect(sent.at(-1)![1]).toBe(0);
    expect(bitmaps.at(-1)!.width).toBe(800);
    p.update(null, 'paper', env);
    await flush();
    expect(sent.at(-1)).toEqual([null, APPEAR_MS]);
    // Nothing on screen: a repaint has nothing to send.
    p.repaint();
    await flush();
    expect(sent).toHaveLength(4);
  });

  it('repaints its picture on request (new engine, emptied source)', async () => {
    const { deps, bitmaps } = fakeLayerDeps();
    const sent: number[] = [];
    const p = bibleLayerPainter((_b, ms) => void sent.push(ms), deps, () => undefined);
    p.update(ltPic('a'), 'ink', env);
    await flush();
    p.repaint();
    await flush();
    expect(sent).toEqual([APPEAR_MS, 0]);
    expect(bitmaps).toHaveLength(2);
  });
});

describe('runner', () => {
  function setup() {
    const live = createLiveStore(settings);
    const bible = createStore<BibleState>()(() => bibleState());
    const got: [string, unknown, number][] = [];
    const engine = { closed: false, sourceBitmap: (id: string, b: unknown, ms: number) => void got.push([id, b, ms]) };
    live.setState({ engine: engine as never });
    const { deps } = fakeLayerDeps();
    const runner = startBibleLayers(live, bible, () => labels, (e) => {
      throw e;
    }, deps);
    return { live, bible, got, runner, engine };
  }

  it('paints the verse layers of the show when the verse box shows something', async () => {
    const { live, bible, got, runner } = setup();
    await flush();
    expect(got).toEqual([]);
    bible.setState(withVerse());
    await flush();
    expect(got.map(([id, , ms]) => [id, ms])).toEqual([['verse-1', APPEAR_MS]]);
    // A full-screen verse layer added to the scene shows the same page.
    live.setState((s) => ({ show: addSourceItem(s.show, 'scene-1', full, s.show.formats[0]!, 'item-f') }));
    await flush();
    expect(got.at(-1)![0]).toBe('f');
    bible.setState({ shown: false });
    await flush();
    expect(got.slice(-2).map(([id, b, ms]) => [id, b, ms]).sort()).toEqual([
      ['f', null, APPEAR_MS],
      ['verse-1', null, APPEAR_MS],
    ]);
    runner.dispose();
  });

  it("sends the lower third again after the engine emptied it (its first lower-third source changed)", async () => {
    const { live, bible, got, runner } = setup();
    bible.setState(withVerse());
    await flush();
    const n = got.length;
    // A second lower third becomes the engine's first: both are sent again.
    live.setState((s) => ({ show: { ...s.show, sources: [{ ...lt, id: 'lt0' }, ...s.show.sources] } }));
    live.setState((s) => ({ show: addSourceItem(s.show, 'scene-1', s.show.sources[0]!, s.show.formats[0]!, 'item-lt0') }));
    await flush();
    expect(got.slice(n).map(([id]) => id).sort()).toEqual(['lt0', 'verse-1']);
    runner.dispose();
  });

  it('repaints at the size of the format shown in the editor', async () => {
    const { live, bible, got, runner } = setup();
    live.setState((s) => ({ show: { ...s.show, formats: s.show.formats.map((f) => ({ ...f, active: true })) } }));
    bible.setState(withVerse());
    await flush();
    expect((got.at(-1)![1] as { width: number }).width).toBe(1280);
    live.setState((s) => ({ editor: { ...s.editor, formatId: 'portrait' } }));
    await flush();
    const portrait = live.getState().show.formats.find((f) => f.id === 'portrait')!;
    expect(got.at(-1)!.slice(2)).toEqual([0]);
    expect((got.at(-1)![1] as { width: number; height: number })).toMatchObject({ width: portrait.output.w, height: portrait.output.h });
    runner.dispose();
  });

  it('repaints everything for a new engine and nothing after dispose', async () => {
    const { live, bible, got, runner } = setup();
    bible.setState(withVerse());
    await flush();
    const engine2 = { closed: false, sourceBitmap: (id: string, b: unknown, ms: number) => void got.push([`2:${id}`, b, ms]) };
    live.setState({ engine: engine2 as never });
    await flush();
    expect(got.at(-1)!.slice(0, 1)).toEqual(['2:verse-1']);
    runner.dispose();
    bible.setState({ shown: false });
    await flush();
    expect(got.at(-1)![0]).toBe('2:verse-1');
    expect(got.at(-1)![1]).not.toBeNull();
  });
});
