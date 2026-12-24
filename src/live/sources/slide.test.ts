// @vitest-environment happy-dom
/**
 * Slide sources (docs/livestream/PLAN.md §13.5, package S5): follow frames from the workspace
 * carry no quote text and reach the painter; the own cursor walks a saved deck from the run sheet;
 * a quote slide charges the guard once per window session and shows its citation; portrait formats
 * get the slides' portrait layout (text clear of the vertical-video apps' zones) or the whole slide
 * letterboxed; "Send deck to run sheet" makes one entry per slide and saves an edited deck first.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LiveBridgeItem, LiveMessage, LiveQuote, LiveSettings } from '../../ipc/api';
import { newDeck, type Deck, type Slide } from '../../panels/slides/deck';
import { FORMAT_SIZE } from '../../panels/slides/layout';
import { drawSlide } from '../../panels/slides/render';
import { LABELS, sampleSlides } from '../../panels/slides/testing/samples';
import { deckDocId, deckEntries, slideMessage, type PresentedState } from '../content/from/slides';
import { quoteCache, quoteCacheOf } from '../content/quotes';
import { startReceiver } from '../content/receiver';
import { startContent } from '../content/run';
import { videoSettings } from '../encode';
import { defaultShow, type RunItem, type SlideSource } from '../scene/model';
import { insetRect, PLATFORM_ZONES } from '../scene/snap';
import { createLiveStore, type LiveStore } from '../store';
import { addSourceItem } from './add';
import { BibleLayers, runSheetOf, withRunSheet } from './bible';
import { formatEnvs, type ProvidedPainter } from './pictures';
import { deps } from './testFakes';
import { APPEAR_MS, paintedFormats } from './verse';

const { decks, notices, confirms, sent, gate } = vi.hoisted(() => ({ decks: new Map<string, unknown>(), notices: [] as string[], confirms: [] as boolean[], sent: [] as unknown[], gate: { wait: null as Promise<void> | null } }));

vi.mock('../../ipc/api', async (original) => {
  const o = await original<typeof import('../../ipc/api')>();
  return {
    ...o,
    api: {
      ...o.api,
      slidesLoad: async (id: string) => {
        if (gate.wait) await gate.wait;
        const d = decks.get(id);
        if (!d) throw new Error(`no deck ${id}`);
        return structuredClone(d);
      },
    },
  };
});
vi.mock('../../app/confirm', () => ({ confirmStep: async () => confirms.shift() ?? false }));
vi.mock('../../app/ui', () => ({ useUi: { getState: () => ({ showNotice: (n: { text: string }) => void notices.push(n.text) }) } }));
vi.mock('../content/send', () => ({ sendToLive: async (m: unknown) => void sent.push(m) }));

const { frameOf, paintFormat, slidePainter, slideStateOf, stepCursor } = await import('./slide');
const { deckToLive } = await import('../content/sendDocs');
await import('../content/cards/point');

const settings: LiveSettings = {
  config: { destinations: [], video: '720p30' },
  keys: [],
  presets: [],
  platform: { supported: true, reason: null, os: 'macos', version: '15.0' },
  movedKeys: [],
};

/** A stand-in for quote text: never a protected work's words. */
const QUOTE_TEXT = 'PLACEHOLDER-QUOTE-TEXT for the test';

interface Drawn {
  width: number;
  height: number;
  /** Text drawn, at canvas pixels (translation and scale of the transform applied). */
  texts: { text: string; x: number; y: number }[];
  /** The slide's letterbox transform in the canvas (`drawSlide`'s `setTransform`). */
  placed: number[];
}

/** Canvases recording text positions and the slide's placement. */
function recorder(out: Drawn[]) {
  return (width: number, height: number) => {
    let m = [1, 0, 0, 1, 0, 0];
    const stack: number[][] = [];
    const texts: Drawn['texts'] = [];
    let placed: number[] = [];
    const ctx = {
      font: '',
      fillStyle: '',
      textAlign: 'left',
      textBaseline: 'alphabetic',
      direction: 'ltr',
      letterSpacing: '0px',
      save: () => void stack.push(m),
      restore: () => void (m = stack.pop() ?? m),
      setTransform: (...a: number[]) => {
        m = a;
        if (a[0] !== 1 || a[4] !== 0 || a[5] !== 0) placed = a;
      },
      fillRect: () => undefined,
      translate: (x: number, y: number) => void (m = [m[0]!, m[1]!, m[2]!, m[3]!, m[4]! + x * m[0]!, m[5]! + y * m[3]!]),
      rotate: () => undefined,
      fillText: (text: string, x: number, y: number) => void texts.push({ text, x: m[0]! * x + m[4]!, y: m[3]! * y + m[5]! }),
      measureText: (t: string) => ({ width: t.length * 10 }),
    };
    return {
      width,
      height,
      getContext: () => ctx,
      transferToImageBitmap: () => {
        const b = { width, height, texts: [...texts], placed, close: () => undefined };
        out.push(b);
        return b;
      },
    };
  };
}

const flush = async () => {
  for (let i = 0; i < 30; i++) await Promise.resolve();
};

/** A saved deck of 12 slides with two quote slides (3 and 8), as the deck file holds it: no quote text. */
function twelve(): Deck {
  const base = sampleSlides().filter((s) => s.kind !== 'quote' && s.kind !== 'compare');
  const quote = (n: number, workId: number): Slide => ({ id: `q${n}`, kind: 'quote', notes: `notes ${n}`, text: '', author: 'Fausto Sozzini', work: `Work ${workId}`, quote: { workId, blockId: n, start: null, end: null } });
  const slides: Slide[] = [];
  for (let i = 0; i < 12; i++) slides.push(i === 2 ? quote(2, 7) : i === 7 ? quote(7, 8) : { ...base[i % base.length]!, id: `s${i}`, notes: `notes ${i}` });
  return { ...newDeck('Römerbrief', slides, 1, 'deck-twelve'), style: 'ink', theme: 'nacht' };
}

let live: LiveStore;
let drawn: Drawn[];
let fades: { on: boolean; fade: number }[];
let errors: unknown[];
let fetched: string[];
let painters: ProvidedPainter[];
let bible: BibleLayers;

/** A painter of `source` in format `formatId`; a source not in the show yet joins the program scene. */
function painterFor(source: SlideSource, formatId = 'landscape'): { painter: ProvidedPainter; update: () => void } {
  const s = live.getState().show;
  if (!s.sources.some((x) => x.id === source.id)) live.setState({ show: addSourceItem(s, s.programSceneId, source, s.formats[0]!) });
  const painter = slidePainter({ store: live, sink: (b, fade) => void fades.push({ on: !!b, fade }), deps: deps({ canvas: recorder(drawn) as never }), onError: (e) => void errors.push(e) }, () => Promise.resolve());
  painters.push(painter);
  const update = () => {
    const sh = live.getState().show;
    const env = formatEnvs(sh, new Map(), paintedFormats(sh)).get(source.id)!.get(formatId)!;
    painter.update(sh.sources.find((x) => x.id === source.id)!, env);
  };
  update();
  return { painter, update };
}

const speech = (t: (k: string, v?: Record<string, string | number>) => string = (k) => k) => ({ say: () => undefined, fail: (e: unknown) => void errors.push(e), t, uiLang: () => 'de' });

beforeEach(() => {
  live = createLiveStore(settings);
  // Both formats active (the portrait one is painted too); a loaded show (the receiver applies messages).
  const show = defaultShow(videoSettings('720p30'), videoSettings('720p30', 'portrait'));
  live.setState({ show: { ...show, formats: show.formats.map((f) => ({ ...f, active: true })) }, showFile: { id: 'show-1', name: 'Show' } });
  // The run position lives in E's Bible layers.
  bible = new BibleLayers(live, { say: () => undefined, fail: (e) => void errors.push(e) }, null);
  bible.register();
  drawn = [];
  fades = [];
  errors = [];
  fetched = [];
  painters = [];
  decks.clear();
  notices.length = 0;
  sent.length = 0;
  quoteCacheOf(live, () =>
    quoteCache(async (workId, blockId): Promise<LiveQuote> => {
      fetched.push(`${workId}:${blockId}`);
      return { text: QUOTE_TEXT, workTitle: `Work ${workId}`, author: 'Fausto Sozzini', lang: 'la', truncated: false };
    }),
  );
});

afterEach(() => {
  for (const p of painters) p.dispose();
  bible.dispose();
});

const presented = (deck: Deck, patch: Partial<PresentedState> = {}): PresentedState => ({ presenting: true, mode: 'present', deck, liveSlides: [], current: 0, blackout: false, ...patch });

describe('follow frames', () => {
  it('carry no quote text, no protected Bible text and no speaker notes', () => {
    const slides = sampleSlides();
    const deck = newDeck('D', slides, 1, 'deck-a');
    for (let i = 0; i < slides.length; i++) {
      const m = slideMessage(presented(deck, { current: i }));
      const s = slides[i]!;
      if (s.kind === 'quote' && s.text) expect(JSON.stringify(m)).not.toContain(s.text.slice(0, 40));
      if (s.kind === 'quote') expect((m.slide as { text: string }).text).toBe('');
      expect((m.slide as { notes: string }).notes).toBe('');
    }
    const prot = { id: 'p', kind: 'verse', notes: 'n', reference: 'Joh 3,16', text: 'PROTECTED-VERSE', edition: 'X', protected: true } as unknown as Slide;
    const cmp = { id: 'c', kind: 'compare', notes: '', reference: 'Joh 3,16', columns: [{ version: 'A', edition: 'A', text: 'free', protected: false, source: {} }, { version: 'B', edition: 'B', text: 'PROTECTED-COLUMN', protected: true, source: {} }] } as unknown as Slide;
    for (const s of [prot, cmp]) expect(JSON.stringify(slideMessage(presented(newDeck('', [s], 1, 'deck-b'))))).not.toMatch(/PROTECTED-/);
    expect(JSON.stringify(slideMessage(presented(newDeck('', [cmp], 1, 'deck-b'))))).toContain('free');
  });

  it('say which deck and slide, black at the end and while blacked out, no deck in live mode, count 0 when the presentation ends', () => {
    const deck = twelve();
    expect(slideMessage(presented(deck, { current: 4 }))).toMatchObject({ deckId: 'deck-twelve', index: 4, count: 12, design: { style: 'ink', theme: 'nacht', format: '16:9' } });
    expect(slideMessage(presented(deck, { current: 12 })).slide).toBeNull();
    expect(slideMessage(presented(deck, { blackout: true })).slide).toBeNull();
    expect(slideMessage(presented(deck, { mode: 'live', liveSlides: [deck.slides[0]!] })).deckId).toBeNull();
    const ended = slideMessage(presented(deck, { presenting: false }));
    expect(ended.count).toBe(0);
    expect(frameOf(ended)).toBeNull();
  });

  it('are checked again in the Live Studio: text emptied, bad decks and slides refused', () => {
    const hostile = { type: 'slide', deckId: '../x', index: 1e9, count: 3, design: { style: 'neon', format: '1:1' }, slide: { id: 'q', kind: 'quote', notes: 'n', text: QUOTE_TEXT, author: 'A', work: 'W', quote: { workId: 1, blockId: 2, start: null, end: null } } } as unknown as LiveMessage;
    const f = frameOf(hostile)!;
    expect(f).toMatchObject({ deckId: null, index: 999, style: 'paper', format: '16:9', theme: 'socinus' });
    expect(JSON.stringify(f)).not.toContain('PLACEHOLDER');
    expect(frameOf({ type: 'slide', deckId: 'd', index: 0, count: 1, design: { style: 'paper', format: '16:9' }, slide: { kind: 'nonsense' } } as LiveMessage)).toBeUndefined();
    expect(frameOf({ type: 'control', action: 'next' })).toBeUndefined();
    // Protected Bible text and protected columns emptied on this side too; a quote without a reference refused.
    const verse = { type: 'slide', deckId: 'd', index: 0, count: 1, design: { style: 'paper', format: '16:9' }, slide: { id: 'v', kind: 'verse', notes: 'n', reference: 'Joh 3,16', text: 'PROTECTED-VERSE', edition: 'X', protected: true } } as unknown as LiveMessage;
    expect(JSON.stringify(frameOf(verse))).not.toContain('PROTECTED');
    const cmp = { ...verse, slide: { id: 'c', kind: 'compare', notes: '', reference: 'Joh 3,16', columns: [{ version: 'A', edition: 'A', text: 'free', protected: false, source: {} }, { version: 'B', edition: 'B', text: 'PROTECTED-COLUMN', protected: true, source: {} }] } } as unknown as LiveMessage;
    expect(JSON.stringify(frameOf(cmp))).not.toContain('PROTECTED');
    expect(frameOf({ ...verse, slide: { id: 'q', kind: 'quote', notes: '', text: '', author: 'A', work: 'W', quote: { workId: 'x' } } } as unknown as LiveMessage)).toBeUndefined();
  });

  it('reach the painter through the receiver and repaint the program at once (unsaved deck, live mode)', async () => {
    const content = startContent(live, speech());
    let emit: (item: LiveBridgeItem) => void = () => undefined;
    const receiver = startReceiver(live, content, {
      listen: async (h) => {
        emit = h;
        return () => undefined;
      },
      takePending: async () => [],
      say: () => undefined,
      fail: (e) => void errors.push(e),
      applied: () => undefined,
    });
    await flush();
    const { painter } = painterFor({ id: 'follow-src', kind: 'slide', name: '', deckId: null, follow: true });
    await flush();
    // Nothing presented yet: nothing painted.
    expect(drawn).toHaveLength(0);
    // An unsaved deck (its id unknown to the Live Studio) at slide 2.
    const deck = { ...twelve(), id: 'deck-unsaved' };
    emit({ seq: 1, message: slideMessage(presented(deck, { current: 1 })) });
    await flush();
    expect(drawn).toHaveLength(1);
    expect(drawn[0]!.width).toBe(1280);
    // Live mode: a slide made on the spot.
    const made = { id: 'live-1', kind: 'section', notes: '', number: 'III', title: 'Gnade', subtitle: '' } as unknown as Slide;
    emit({ seq: 2, message: slideMessage(presented(deck, { mode: 'live', liveSlides: [made] })) });
    await flush();
    expect(drawn).toHaveLength(2);
    expect(drawn[1]!.texts.map((t) => t.text)).toContain('Gnade');
    // The same picture again paints nothing; the presentation ending takes it off.
    emit({ seq: 3, message: slideMessage(presented(deck, { mode: 'live', liveSlides: [made] })) });
    await flush();
    expect(drawn).toHaveLength(2);
    emit({ seq: 4, message: slideMessage(presented(deck, { presenting: false })) });
    await flush();
    expect(fades.at(-1)).toEqual({ on: false, fade: APPEAR_MS });
    expect(errors).toEqual([]);
    painter.dispose();
    receiver.dispose();
    content.dispose();
  });

  it('paint the slide as the presentation does: same layout, same place', async () => {
    const deck = twelve();
    painterFor({ id: 'f2', kind: 'slide', name: '', deckId: null, follow: true });
    slideStateOf(live).setState({ frame: frameOf(slideMessage(presented(deck, { current: 0 }))) });
    await flush();
    // The presentation window draws the same slide with the deck's design at its size.
    const own: Drawn[] = [];
    const canvas = recorder(own)(1280, 720);
    drawSlide(canvas.getContext() as never, deck.slides[0]!, { style: 'ink', theme: 'nacht', format: '16:9', labels: LABELS }, 1280, 720);
    canvas.transferToImageBitmap();
    expect(drawn[0]!.texts.length).toBeGreaterThan(0);
    expect(drawn[0]!.placed).toEqual(own[0]!.placed);
    expect(drawn[0]!.texts.map((t) => [t.text, Math.round(t.x), Math.round(t.y)])).toEqual(own[0]!.texts.map((t) => [t.text, Math.round(t.x), Math.round(t.y)]));
  });
});

describe('own cursor', () => {
  it('walks a 12-slide deck from the run sheet; quote slides charge once and show their citation; a clear takes it off', async () => {
    const deck = twelve();
    decks.set(deck.id, deck);
    const entries = deckEntries(deck);
    live.setState({ show: withRunSheet(live.getState().show, entries as RunItem[]) });
    const content = startContent(live, speech());
    // The first take adds an own-cursor source to the program scene.
    expect(await content.take(entries[0]!)).toBe(true);
    const source = live.getState().show.sources.find((s): s is SlideSource => s.kind === 'slide')!;
    expect(source).toMatchObject({ follow: false, deckId: deck.id });
    const { update } = painterFor(source);
    await flush();
    expect(drawn).toHaveLength(1);
    for (let i = 1; i < 12; i++) {
      expect(await content.takeNext()).toBe(true);
      update();
      await flush();
      expect(slideStateOf(live).getState().cursors[source.id]!.index).toBe(i);
    }
    expect(drawn).toHaveLength(12);
    // Two quote slides: each fetched once (the take asks, the painter finds it in the window's cache).
    expect(fetched).toEqual(['7:2', '8:7']);
    const quoteSlide = drawn[2]!.texts.map((t) => t.text).join(' ');
    expect(quoteSlide).toContain('Fausto Sozzini');
    expect(quoteSlide).toContain('Work 7');
    expect(quoteSlide).toContain('PLACEHOLDER');
    // Back to the first quote slide: no second charge.
    expect(await content.take(entries[2]!)).toBe(true);
    await flush();
    expect(fetched).toEqual(['7:2', '8:7']);
    // Back and Next of the properties move the same cursor.
    expect(stepCursor(live, live.getState().show.sources.find((s) => s.id === source.id) as SlideSource, 1)).toBe(true);
    expect(slideStateOf(live).getState().cursors[source.id]!.index).toBe(3);
    // A clear takes the slide off; the next take shows it again.
    content.clear();
    await flush();
    expect(fades.at(-1)!.on).toBe(false);
    expect(await content.take(entries[5]!)).toBe(true);
    await flush();
    expect(fades.at(-1)!.on).toBe(true);
    // A second deck in the same scene reuses the source.
    const other = { ...twelve(), id: 'deck-other', title: 'Other' };
    decks.set(other.id, other);
    const more = deckEntries(other);
    live.setState({ show: withRunSheet(live.getState().show, [...runSheetOf(live.getState().show), ...more] as RunItem[]) });
    expect(await content.take(more[0]!)).toBe(true);
    expect(live.getState().show.sources.filter((s) => s.kind === 'slide')).toHaveLength(1);
    expect(errors).toEqual([]);
    content.dispose();
  });

  it('changes nothing when a clear comes while the deck is still loading', async () => {
    const deck = twelve();
    decks.set(deck.id, deck);
    const entries = deckEntries(deck);
    live.setState({ show: withRunSheet(live.getState().show, entries as RunItem[]) });
    const content = startContent(live, speech());
    let open: () => void = () => undefined;
    gate.wait = new Promise<void>((r) => (open = r));
    const taking = content.take(entries[4]!);
    content.clear();
    open();
    gate.wait = null;
    expect(await taking).toBe(false);
    expect(slideStateOf(live).getState().cursors).toEqual({});
    expect(live.getState().show.sources.some((s) => s.kind === 'slide')).toBe(false);
    expect(content.onAirId()).toBeNull();
    content.dispose();
  });

  it('goes off when a card or a verse goes on air, or another deck is chosen (review S5 #1, #3)', async () => {
    const deck = twelve();
    decks.set(deck.id, deck);
    const point: RunItem = { id: 'pt', kind: 'point', number: 'I', title: 'Gottes Liebe', sub: '' };
    const entries = deckEntries(deck);
    live.setState({ show: withRunSheet(live.getState().show, [...entries, point] as RunItem[]) });
    const content = startContent(live, speech());
    expect(await content.take(entries[1]!)).toBe(true);
    const source = live.getState().show.sources.find((s): s is SlideSource => s.kind === 'slide')!;
    const { update } = painterFor(source);
    await flush();
    expect(fades.at(-1)!.on).toBe(true);
    expect(content.onAirId()).toBe(entries[1]!.id);
    // A card take: the slide goes off, the card is on air.
    expect(await content.take(point)).toBe(true);
    update();
    await flush();
    expect(fades.at(-1)!.on).toBe(false);
    expect(content.onAirId()).toBe('pt');
    // Back to a slide, then a verse goes on air (E's layers): the slide goes off.
    expect(await content.take(entries[3]!)).toBe(true);
    await flush();
    expect(fades.at(-1)!.on).toBe(true);
    bible.state.setState({ shown: true, runItem: null });
    await flush();
    expect(fades.at(-1)!.on).toBe(false);
    bible.state.setState({ shown: false });
    // Another deck chosen in the properties: the old deck's slide does not stay.
    expect(await content.take(entries[4]!)).toBe(true);
    await flush();
    expect(fades.at(-1)!.on).toBe(true);
    live.setState((st) => ({ show: { ...st.show, sources: st.show.sources.map((x) => (x.id === source.id ? { ...source, deckId: 'deck-other' } : x)) } }));
    update();
    await flush();
    expect(fades.at(-1)!.on).toBe(false);
    expect(errors).toEqual([]);
    content.dispose();
  });

  it('paints the guard\'s attribution and a cut mark, asks a refused quote again only when the slide comes back, and fetches nothing off program', async () => {
    let refuse = true;
    let truncated = false;
    const asked: number[] = [];
    const live2 = live;
    quoteCacheOf(live2).clear();
    // A fresh window cache with a fetch the test controls.
    const own = quoteCache(async (workId): Promise<LiveQuote> => {
      asked.push(workId);
      if (refuse) throw new Error('guard: limit');
      return { text: QUOTE_TEXT, workTitle: 'Guard Work', author: 'Guard Author', lang: 'la', truncated };
    });
    const swap = live2.getState().show;
    live = createLiveStore(settings);
    live.setState({ show: swap, showFile: { id: 'show-2', name: 'Show' } });
    quoteCacheOf(live, () => own);
    const follow: SlideSource = { id: 'fq', kind: 'slide', name: '', deckId: null, follow: true };
    const { update } = painterFor(follow);
    const deck = twelve();
    const showSlide = (i: number) => slideStateOf(live).setState({ frame: frameOf(slideMessage(presented(deck, { current: i }))) });
    showSlide(2);
    await flush();
    expect(asked).toEqual([7]);
    expect(errors).toHaveLength(1);
    // Other frames of the same slide do not ask again; another slide and back does.
    showSlide(2);
    slideStateOf(live).setState({ frame: { ...slideStateOf(live).getState().frame! } });
    await flush();
    expect(asked).toEqual([7]);
    refuse = false;
    truncated = true;
    showSlide(1);
    await flush();
    showSlide(2);
    await flush();
    expect(asked).toEqual([7, 7]);
    const texts = drawn.at(-1)!.texts.map((t) => t.text).join(' ');
    expect(texts).toContain('Guard Author');
    expect(texts).toContain('Guard Work');
    expect(texts).toContain('…');
    expect(texts).not.toContain('Fausto Sozzini');
    // Off program (only in another scene or hidden): nothing is fetched.
    live.setState((st) => ({ show: { ...st.show, scenes: st.show.scenes.map((sc) => ({ ...sc, items: sc.items.map((i) => (i.sourceId === follow.id ? { ...i, visible: false } : i)) })) } }));
    update();
    showSlide(7);
    await flush();
    expect(asked).toEqual([7, 7]);
  });

  it('a deck rehearsed in the preview of studio mode fetches no quote; the take does (audit B3)', async () => {
    const follow: SlideSource = { id: 'fq', kind: 'slide', name: '', deckId: null, follow: true };
    const { update } = painterFor(follow);
    // The scene with the slides is cued in the preview; an empty one is on air.
    const show = live.getState().show;
    const slides = show.programSceneId;
    const studio = { on: true, previewSceneId: slides, transition: { kind: 'cut' as const, ms: 300, direction: 'left' as const }, panicSceneId: null };
    live.setState({ show: { ...show, scenes: [...show.scenes, { id: 'scene-empty', name: '', items: [] }], programSceneId: 'scene-empty', studio } });
    update();
    slideStateOf(live).setState({ frame: frameOf(slideMessage(presented(twelve(), { current: 2 }))) });
    await flush();
    expect(fetched).toEqual([]);
    live.setState((st) => ({ show: { ...st.show, programSceneId: slides } }));
    update();
    await flush();
    expect(fetched).toEqual(['7:2']);
  });

  it('says so when the saved deck lost the slide', async () => {
    const deck = twelve();
    decks.set(deck.id, { ...deck, slides: deck.slides.slice(0, 2) });
    const entries = deckEntries(deck);
    live.setState({ show: withRunSheet(live.getState().show, entries as RunItem[]) });
    const content = startContent(live, speech((k, v) => `${k}:${v?.n ?? ''}`));
    await expect(content.take(entries[5]!)).rejects.toThrow('live.slide.missing:6');
    content.dispose();
  });
});

describe('portrait formats', () => {
  it('lays the slide out for 9:16 with its text clear of the TikTok and Shorts zones, or letterboxes the whole slide', async () => {
    const deck = twelve();
    decks.set(deck.id, deck);
    const entries = deckEntries(deck);
    live.setState({ show: withRunSheet(live.getState().show, entries as RunItem[]) });
    const content = startContent(live, speech());
    expect(await content.take(entries[2]!)).toBe(true);
    const show = live.getState().show;
    const source = show.sources.find((s): s is SlideSource => s.kind === 'slide')!;
    // The source fills the canvas of every format.
    const item = show.scenes.find((s) => s.id === show.programSceneId)!.items.find((i) => i.sourceId === source.id)!;
    for (const f of show.formats) expect(item.layouts[f.id]).toMatchObject({ x: 0, y: 0, w: 1, h: 1 });
    const portrait = show.formats.find((f) => f.base.h > f.base.w)!;
    expect(paintFormat(source, '16:9', portrait.base)).toBe('9:16');
    expect(paintFormat({ ...source, portrait: 'letterbox' }, '16:9', portrait.base)).toBe('16:9');
    expect(paintFormat(source, '4:3', { w: 1280, h: 720 })).toBe('4:3');
    painterFor(source, portrait.id);
    await flush();
    const tall = drawn.at(-1)!;
    expect(tall.width / tall.height).toBeCloseTo(9 / 16, 2);
    // In base pixels of the 1080×1920 layout: every text anchor inside every platform's safe region.
    const k = FORMAT_SIZE['9:16'].width / tall.width;
    expect(tall.texts.length).toBeGreaterThan(0);
    for (const z of PLATFORM_ZONES) {
      const safe = insetRect({ w: 1080, h: 1920 }, z.covered);
      for (const t of tall.texts) {
        expect(t.y * k, `${z.id}: ${t.text}`).toBeGreaterThanOrEqual(safe.y);
        expect(t.y * k, `${z.id}: ${t.text}`).toBeLessThanOrEqual(safe.y + safe.h);
        expect(t.x * k, `${z.id}: ${t.text}`).toBeGreaterThanOrEqual(safe.x);
        expect(t.x * k, `${z.id}: ${t.text}`).toBeLessThanOrEqual(safe.x + safe.w);
      }
    }
    // Letterboxed: the 16:9 slide whole, centred, scaled to the width.
    const boxed = { ...source, portrait: 'letterbox' as const };
    live.setState((s) => ({ show: { ...s.show, sources: s.show.sources.map((x) => (x.id === source.id ? boxed : x)) } }));
    painterFor(boxed, portrait.id);
    await flush();
    const box = drawn.at(-1)!;
    const scale = box.width / 1920;
    expect(box.placed[0]).toBeCloseTo(scale, 5);
    expect(box.placed[4]).toBeCloseTo(0, 5);
    expect(box.placed[5]).toBeCloseTo((box.height - 1080 * scale) / 2, 5);
    content.dispose();
  });
});

describe('send deck to run sheet', () => {
  it('makes one entry per slide in one group, with the speaker notes', () => {
    let n = 0;
    const entries = deckEntries(twelve(), () => `e${n++}`);
    expect(entries).toHaveLength(12);
    expect(entries[3]).toEqual({ id: 'e3', kind: 'slide', deckId: 'deck-twelve', index: 3, group: { docId: deckDocId('deck-twelve'), cueId: '', title: 'Römerbrief', plannedS: null }, notes: 'notes 3' });
  });

  it('saves an edited deck first when the user agrees, else sends nothing', async () => {
    let state = { deck: twelve(), dirty: true };
    const saves: number[] = [];
    const slides = {
      get: () => state,
      save: async () => {
        saves.push(1);
        state = { ...state, dirty: false };
      },
      savedIds: async () => ['deck-twelve'],
    };
    confirms.push(false);
    expect(await deckToLive(slides)).toBe(0);
    expect(saves).toEqual([]);
    expect(sent).toEqual([]);
    confirms.push(true);
    expect(await deckToLive(slides)).toBe(12);
    expect(saves).toEqual([1]);
    expect(sent).toHaveLength(1);
    expect((sent[0] as { entries: unknown[] }).entries).toHaveLength(12);
    // Saved and unchanged: sent without asking.
    expect(await deckToLive(slides)).toBe(12);
    expect(saves).toEqual([1]);
    // Never saved (not in the list): asked too.
    confirms.push(false);
    expect(await deckToLive({ ...slides, savedIds: async () => [] })).toBe(0);
  });
});
