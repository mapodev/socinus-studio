/**
 * Studio content on air (package S3): take, clear, next and previous through E's run sheet; slots
 * made on the first take; quotes through the guard once per window; and no protected text in the
 * saved show, the bridge state, the session log or `localStorage`.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LIVE_BRIDGE_LIMITS, type LiveBridgeState, type LiveQuote, type LiveSettings } from '../../ipc/api';
import { SessionRecorder } from '../../panels/preachinglog/recorder';
import { videoSettings } from '../encode';
import { checkShow, defaultShow, layoutFor, MAX_RUN_ITEMS, MAX_RUN_TITLE, type RunItem } from '../scene/model';
import { createLiveStore, type LiveStore } from '../store';

vi.mock('../../ipc/api', async (original) => ({
  ...(await original<typeof import('../../ipc/api')>()),
  api: {
    listVersions: async () => (await import('../sources/bibleFakes')).EDITIONS,
    getChapter: async (version: string, book: number, chapter: number) => (await import('../sources/bibleFakes')).fakeChapter(version, book, chapter),
  },
}));

const { BibleLayers, runSheetOf, withRunSheet } = await import('../sources/bible');
const { contentStateOf } = await import('./cards');
await import('./cards/point');
await import('./cards/text');
// S6's quote card (it replaces S3's plain one in the app).
await import('./cards/quote');
const { startContent } = await import('./run');
const { quoteCache } = await import('./quotes');
const { bridgeState, startPublisher } = await import('./publish');

/** Stands for protected work text: must never leave the window's memory. */
const SECRET = 'PROTECTED-WORK-TEXT Christus est verus Deus';

const settings: LiveSettings = {
  config: { destinations: [], video: '720p30' },
  keys: [],
  presets: [],
  platform: { supported: true, reason: null, os: 'macos', version: '15.0' },
  movedKeys: [],
};

function memoryStorage(): Storage & { dump: () => string } {
  const m = new Map<string, string>();
  return {
    get length() {
      return m.size;
    },
    clear: () => m.clear(),
    getItem: (k) => m.get(k) ?? null,
    key: (i) => [...m.keys()][i] ?? null,
    removeItem: (k) => void m.delete(k),
    setItem: (k, v) => void m.set(k, v),
    dump: () => JSON.stringify([...m.entries()]),
  };
}

const ENTRIES: RunItem[] = [
  { id: 'point-1', kind: 'point', number: '1', title: 'Gott ist einer', sub: 'Dtn 6,4' },
  { id: 'verse-1', kind: 'verse', ranges: [[43003016, 43003016]], edition: 'LUT1912' },
  { id: 'text-1', kind: 'text', title: 'Illustration', text: 'Ein kurzer Text.', source: '' },
  { id: 'quote-1', kind: 'quote', workId: 7, blockId: 12, start: null, end: null, author: 'Faustus Socinus', work: 'De Jesu Christo servatore' },
];

let live: LiveStore;
let storage: ReturnType<typeof memoryStorage>;
let bible: InstanceType<typeof BibleLayers>;
let said: string[];
let fetched: number;
let content: ReturnType<typeof startContent>;

beforeEach(async () => {
  live = createLiveStore(settings);
  const show = defaultShow(videoSettings('720p30'), videoSettings('720p30', 'portrait'));
  live.setState({ show: withRunSheet(show, ENTRIES), showFile: { id: 'show-1', name: 'Show' } });
  storage = memoryStorage();
  said = [];
  bible = new BibleLayers(live, { say: (k) => void (k && said.push(k)), fail: (e) => void said.push(`fail:${String(e)}`) }, storage);
  bible.register();
  await bible.loadEditions();
  fetched = 0;
  const fetch = async (): Promise<LiveQuote> => {
    fetched++;
    return { text: SECRET, workTitle: 'De Jesu Christo servatore', author: 'Faustus Socinus', lang: 'la', truncated: false };
  };
  content = startContent(live, { say: (k) => void said.push(k), fail: (e) => void said.push(`fail:${String(e)}`), t: (k) => k, uiLang: () => 'de' }, { quotes: quoteCache(fetch) });
});

afterEach(() => {
  content.dispose();
  bible.dispose();
});

const card = () => contentStateOf(live).getState().card;
const cardSources = () => live.getState().show.sources.filter((s) => s.kind === 'card');

describe('take', () => {
  it('puts a point card into a new lower-third slot of the scene on air, laid out in every format', async () => {
    expect(await bible.goRun('point-1')).toBe(true);
    const [slot] = cardSources();
    expect(slot).toMatchObject({ kind: 'card', placement: 'lowerThird', style: 'ink' });
    const show = live.getState().show;
    const item = show.scenes[0]!.items.find((i) => i.sourceId === slot!.id)!;
    expect(item.visible).toBe(true);
    expect(Object.keys(item.layouts).sort()).toEqual(['landscape', 'portrait']);
    // 9:16: above the apps' captions.
    const portrait = show.formats.find((f) => f.id === 'portrait')!;
    const l = layoutFor(item, portrait, show.formats);
    expect((l.y + l.h) * 1920).toBeLessThanOrEqual(1420 + 0.5);
    expect(card()).toMatchObject({ entryId: 'point-1', kind: 'point', sourceId: slot!.id, page: 0 });
    expect(bible.state.getState().runItem).toBe('point-1');
    expect(content.onAirId()).toBe('point-1');
    // A second take reuses the slot.
    await bible.goRun('text-1');
    expect(cardSources()).toHaveLength(1);
    expect(card()?.entryId).toBe('text-1');
  });

  it('takes the card off when a verse goes on air, and the verse off when a card does', async () => {
    await bible.goRun('point-1');
    await bible.goRun('verse-1');
    expect(card()).toBeNull();
    expect(bible.state.getState().shown).toBe(true);
    await bible.goRun('text-1');
    expect(bible.state.getState().shown).toBe(false);
    expect(card()?.entryId).toBe('text-1');
  });

  it('steps with next and previous, takes the cued entry, and clear keeps the position', async () => {
    expect(await content.next()).toBe(true);
    expect(bible.state.getState().runItem).toBe('point-1');
    await content.next();
    expect(bible.state.getState().runItem).toBe('verse-1');
    await content.prev();
    expect(bible.state.getState().runItem).toBe('point-1');
    content.clear();
    expect(card()).toBeNull();
    expect(content.onAirId()).toBeNull();
    expect(bible.state.getState().runItem).toBe('point-1');
    // Take after a clear: the same entry again.
    await content.takeNext();
    expect(card()?.entryId).toBe('point-1');
    content.cue('quote-1');
    expect(content.nextId()).toBe('quote-1');
    await content.takeNext();
    expect(card()?.entryId).toBe('quote-1');
    expect(contentStateOf(live).getState().cued).toBeNull();
  });

  it('drops a verse still loading when the card is taken after it, or when cleared', async () => {
    const verse = bible.goRun('verse-1');
    await bible.goRun('point-1');
    await verse;
    expect(bible.state.getState().shown).toBe(false);
    expect(card()?.entryId).toBe('point-1');
    const again = bible.goRun('verse-1');
    content.clear();
    await again;
    expect(bible.state.getState().shown).toBe(false);
    expect(content.onAirId()).toBeNull();
  });

  it('drops a quote card still waiting for the guard when a verse is taken after it', async () => {
    let answer: (q: LiveQuote) => void = () => undefined;
    const slow = startContent(live, { say: () => undefined, fail: () => undefined, t: (k) => k, uiLang: () => 'de' }, { quotes: quoteCache(() => new Promise((resolve) => (answer = resolve))) });
    content.dispose();
    content = slow;
    const quote = bible.goRun('quote-1');
    await Promise.resolve();
    await bible.goRun('verse-1');
    answer({ text: SECRET, workTitle: 'W', author: 'A', lang: 'la', truncated: false });
    expect(await quote).toBe(false);
    expect(card()).toBeNull();
    expect(bible.state.getState().shown).toBe(true);
  });

  it('takes the card off when the program goes to a scene without its slot, and adds the slot there on the next take', async () => {
    await bible.goRun('point-1');
    const slot = cardSources()[0]!.id;
    const first = live.getState().show.scenes[0]!;
    const other = { ...first, id: 'scene-2', name: 'Other', items: first.items.filter((i) => i.sourceId !== slot) };
    live.setState((s) => ({ show: { ...s.show, scenes: [...s.show.scenes, other] } }));
    expect(card()?.entryId).toBe('point-1');
    live.setState((s) => ({ show: { ...s.show, programSceneId: 'scene-2' } }));
    expect(card()).toBeNull();
    expect(content.onAirId()).toBeNull();
    await bible.goRun('text-1');
    const program = live.getState().show.scenes.find((x) => x.id === 'scene-2')!;
    expect(program.items.some((i) => i.sourceId === slot && i.visible)).toBe(true);
    expect(card()?.entryId).toBe('text-1');
  });

  it('forgets the cue once its entry goes on air another way', async () => {
    content.cue('text-1');
    await bible.goRun('text-1');
    expect(contentStateOf(live).getState().cued).toBeNull();
    expect(content.nextId()).toBe('quote-1');
  });

  it('pages a long text card before it goes to the next entry', async () => {
    const long = { id: 'text-2', kind: 'text', title: 'Lang', text: 'Ein Satz, der lang ist und weitergeht. '.repeat(20), source: '' } as const;
    live.setState((s) => ({ show: withRunSheet(s.show, [long, ...ENTRIES]) }));
    await bible.goRun('text-2');
    const pages = card()!.pages.length;
    expect(pages).toBeGreaterThan(1);
    for (let i = 1; i < pages; i++) {
      await content.next();
      expect(card()).toMatchObject({ entryId: 'text-2', page: i });
    }
    await content.next();
    expect(card()?.entryId).toBe('point-1');
  });

  it('hides lower-third cards after the look says', async () => {
    vi.useFakeTimers();
    try {
      live.setState((s) => ({ show: { ...s.show, look: { style: 'ink', lowerThirdS: 5 } } }));
      await bible.goRun('point-1');
      expect(card()).not.toBeNull();
      vi.advanceTimersByTime(5000);
      expect(card()).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('marks every take in the session log, "author, work" for a quote', async () => {
    const recorder = new SessionRecorder(Date.now());
    live.setState({ recorder, phase: 'live' });
    await bible.goRun('point-1');
    await bible.goRun('quote-1');
    expect(recorder.marks.map((m) => m.label)).toEqual(['1 Gott ist einer', 'Faustus Socinus, De Jesu Christo servatore']);
  });

  it('says so and changes nothing for a kind no package shows yet', async () => {
    live.setState((s) => ({ show: withRunSheet(s.show, [...ENTRIES, { id: 'person-1', kind: 'person', name: 'Faustus Socinus', dates: '1539–1604', role: '', portrait: null }]) }));
    await bible.goRun('point-1');
    expect(await bible.goRun('person-1')).toBe(false);
    expect(said).toContain('live.content.noCard');
    expect(card()?.entryId).toBe('point-1');
  });
});

describe('work quotes', () => {
  it('reads the quote through the guard once per window, however often it is taken', async () => {
    await bible.goRun('quote-1');
    content.clear();
    await bible.goRun('quote-1');
    await bible.goRun('point-1');
    await bible.goRun('quote-1');
    expect(fetched).toBe(1);
    expect(JSON.stringify(card()!.pages)).toContain(SECRET);
  });

  it('pages a long quote and takes it again without asking the guard again (S6)', async () => {
    let asked = 0;
    const long = startContent(live, { say: () => undefined, fail: (e) => void said.push(`fail:${String(e)}`), t: (k) => k, uiLang: () => 'de' }, {
      quotes: quoteCache(async () => {
        asked++;
        return { text: `${SECRET}, sed et alia multa dicenda sunt. `.repeat(14), workTitle: 'De Jesu Christo servatore', author: 'Faustus Socinus', lang: 'la', truncated: true };
      }),
    });
    content.dispose();
    content = long;
    await bible.goRun('quote-1');
    const pages = card()!.pages.length;
    expect(pages).toBeGreaterThan(2);
    for (let i = 1; i < pages; i++) expect(await content.next()).toBe(true);
    expect(card()!.page).toBe(pages - 1);
    expect(await content.prev()).toBe(true);
    content.clear();
    await bible.goRun('quote-1');
    expect(card()!.page).toBe(0);
    expect(asked).toBe(1);
    // Author and work from the guard's answer on every page.
    expect(card()!.pages.every((p) => p.author === 'Faustus Socinus' && p.work === 'De Jesu Christo servatore')).toBe(true);
  });

  it('never fetches a protected entry ahead', async () => {
    content.cue('quote-1');
    await Promise.resolve();
    expect(fetched).toBe(0);
  });

  it('refuses the take and keeps what is on air when the guard says no', async () => {
    const refused = startContent(live, { say: () => undefined, fail: (e) => void said.push(`fail:${String(e)}`), t: (k) => k, uiLang: () => 'de' }, { quotes: quoteCache(() => Promise.reject(new Error('limit'))) });
    content.dispose();
    content = refused;
    await bible.goRun('point-1');
    expect(await bible.goRun('quote-1')).toBe(false);
    expect(said).toContain('fail:Error: limit');
    expect(card()?.entryId).toBe('point-1');
  });

  it('keeps quote text out of the saved show, the bridge state, the session log and localStorage', async () => {
    const recorder = new SessionRecorder(Date.now());
    live.setState({ recorder, phase: 'live' });
    await bible.goRun('quote-1');
    expect(card()!.pages.some((p) => String(p.text).includes(SECRET))).toBe(true);
    const saved = checkShow(JSON.parse(JSON.stringify(live.getState().show)));
    expect(saved.ok).toBe(true);
    expect(JSON.stringify(saved.ok && saved.show)).not.toContain('PROTECTED');
    expect(JSON.stringify(live.getState().show)).not.toContain('PROTECTED');
    expect(JSON.stringify(bridgeState(live, content, 3, (k) => k))).not.toContain('PROTECTED');
    expect(JSON.stringify(recorder.marks)).not.toContain('PROTECTED');
    expect(storage.dump()).not.toContain('PROTECTED');
    expect(JSON.stringify(runSheetOf(live.getState().show))).not.toContain('PROTECTED');
    // Off air, the card's pages are gone from the window state too.
    content.clear();
    expect(JSON.stringify(contentStateOf(live).getState())).not.toContain('PROTECTED');
  });
});

describe('bridge state', () => {
  it('lists labels, the entry on air and the next one; never notes or payloads', async () => {
    live.setState((s) => ({ show: withRunSheet(s.show, ENTRIES.map((e) => (e.id === 'text-1' ? { ...e, notes: 'PRIVATE NOTE', group: { docId: 'doc-1', cueId: 'cue-2', title: 'Predigt', plannedS: 120 } } : e))) }));
    await bible.goRun('point-1');
    const state = bridgeState(live, content, 4, (k) => k);
    expect(state).toMatchObject({ phase: 'off', ack: 4, onAir: 'point-1', next: 'verse-1' });
    expect(state.entries.map((e) => [e.id, e.kind, e.label])).toEqual([
      ['point-1', 'point', '1 Gott ist einer'],
      ['verse-1', 'verse', 'Joh 3,16'],
      ['text-1', 'text', 'Illustration'],
      ['quote-1', 'quote', 'Faustus Socinus, De Jesu Christo servatore'],
    ]);
    expect(state.entries[2]!.group).toEqual({ docId: 'doc-1', cueId: 'cue-2', title: 'Predigt', plannedS: 120 });
    expect(JSON.stringify(state)).not.toContain('PRIVATE');
    expect(JSON.stringify(state)).not.toContain('Ein kurzer Text');
  });

  it('stays within the bridge limits however long the run sheet is, so the ack always gets through', () => {
    const long = 'ż'.repeat(MAX_RUN_TITLE);
    const many = Array.from({ length: MAX_RUN_ITEMS }, (_, i): RunItem => ({ id: `e${i}`, kind: 'point', number: '', title: long, sub: '', group: { docId: 'doc', cueId: `c${i}`, title: long, plannedS: null } }));
    live.setState((s) => ({ show: withRunSheet(s.show, many) }));
    const state = bridgeState(live, content, 9, (k) => k);
    expect(new TextEncoder().encode(JSON.stringify(state)).length).toBeLessThanOrEqual(LIVE_BRIDGE_LIMITS.stateBytes);
    expect(state.entries.length).toBeGreaterThan(0);
    expect(state.entries.length).toBeLessThan(MAX_RUN_ITEMS);
    expect(Array.from(state.entries[0]!.label)).toHaveLength(LIVE_BRIDGE_LIMITS.labelChars);
    expect(Array.from(state.entries[0]!.group!.title)).toHaveLength(LIVE_BRIDGE_LIMITS.labelChars);
    expect(state.ack).toBe(9);
  });

  it('sends a refused state again, an empty one at once, and a waiting one on dispose', async () => {
    const sent: LiveBridgeState[] = [];
    let fails = 1;
    let timer: (() => void) | null = null;
    const publisher = startPublisher(
      live,
      content,
      () => 5,
      () => (k) => k,
      async (state) => {
        sent.push(state);
        if (fails-- > 0) throw new Error('refused');
      },
      () => undefined,
      (fn) => (timer = fn),
    );
    timer!();
    await Promise.resolve();
    await Promise.resolve();
    expect(sent.map((x) => x.entries.length)).toEqual([ENTRIES.length, 0]);
    timer = null;
    publisher.touch();
    timer!();
    expect(sent).toHaveLength(3);
    // A state still waiting goes out when the window closes.
    live.setState({ phase: 'live' });
    publisher.dispose();
    expect(sent.at(-1)?.phase).toBe('live');
  });
});
