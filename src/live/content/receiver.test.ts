/**
 * The Live Studio's end of the bridge (package S3): every message once and in order, held until the
 * show is loaded, gaps filled from the pending ones; entries cleaned and placed by verb and document.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LiveBridgeItem, LiveMessage, LiveSettings } from '../../ipc/api';
import { videoSettings } from '../encode';
import { defaultShow, MAX_QUOTE_REFS, MAX_RUN_NOTES, MAX_RUN_TITLE, type RunItem } from '../scene/model';
import { createLiveStore, type LiveStore } from '../store';

vi.mock('../../ipc/api', async (original) => ({
  ...(await original<typeof import('../../ipc/api')>()),
  api: {
    listVersions: async () => (await import('../sources/bibleFakes')).EDITIONS,
    getChapter: async (version: string, book: number, chapter: number) => (await import('../sources/bibleFakes')).fakeChapter(version, book, chapter),
  },
}));

const { BibleLayers, runSheetOf } = await import('../sources/bible');
await import('./cards/point');
await import('./cards/text');
const { startContent } = await import('./run');
const { cleanEntries, placeEntries, startReceiver, LOAD_WAIT_MS } = await import('./receiver');
const { contentStateOf } = await import('./cards');

const settings: LiveSettings = {
  config: { destinations: [], video: '720p30' },
  keys: [],
  presets: [],
  platform: { supported: true, reason: null, os: 'macos', version: '15.0' },
  movedKeys: [],
};

const point = (id: string, title = id, group?: RunItem['group']): RunItem => ({ id, kind: 'point', number: '', title, sub: '', ...(group ? { group } : {}) });
const items = (verb: 'show' | 'queue' | 'next', ...entries: unknown[]): LiveMessage => ({ type: 'items', verb, entries: entries as never });
const flush = async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve();
};

let live: LiveStore;
let bible: InstanceType<typeof BibleLayers>;
let content: ReturnType<typeof startContent>;
let emit: (item: LiveBridgeItem) => void;
let pending: LiveBridgeItem[];
let takes: number[];
let acks: number[];
let said: string[];

function receiver() {
  return startReceiver(live, content, {
    listen: async (handler) => {
      emit = handler;
      return () => undefined;
    },
    takePending: async (after) => {
      takes.push(after);
      return pending.filter((p) => p.seq > after);
    },
    say: (k) => void said.push(k),
    fail: (e) => void said.push(`fail:${String(e)}`),
    applied: (seq) => void acks.push(seq),
  });
}

beforeEach(async () => {
  live = createLiveStore(settings);
  live.setState({ show: defaultShow(videoSettings('720p30'), videoSettings('720p30', 'portrait')) });
  bible = new BibleLayers(live, { say: () => undefined, fail: () => undefined }, null);
  bible.register();
  await bible.loadEditions();
  content = startContent(live, { say: (k) => void said.push(k), fail: (e) => void said.push(`fail:${String(e)}`), t: (k) => k, uiLang: () => 'de' });
  pending = [];
  takes = [];
  acks = [];
  said = [];
});

afterEach(() => {
  content.dispose();
  bible.dispose();
  vi.useRealTimers();
});

const ids = () => runSheetOf(live.getState().show).map((r) => r.id);

describe('receiver contract', () => {
  it('holds messages until the show is loaded, then applies pending and live ones once, in order', async () => {
    pending = [
      { seq: 1, message: items('queue', point('a')) },
      { seq: 2, message: items('queue', point('b')) },
    ];
    const r = receiver();
    await flush();
    // The live event of seq 2 arrives before the show is loaded: held, not applied.
    emit({ seq: 2, message: items('queue', point('b')) });
    emit({ seq: 3, message: items('queue', point('c')) });
    expect(ids()).toEqual([]);
    expect(takes).toEqual([]);
    live.setState({ showFile: { id: 'show-1', name: 'Show' } });
    await flush();
    expect(takes).toEqual([0]);
    expect(ids()).toEqual(['a', 'b', 'c']);
    expect(r.applied()).toBe(3);
    expect(acks.at(-1)).toBe(3);
    // A repeat is skipped.
    emit({ seq: 3, message: items('queue', point('c2')) });
    await flush();
    expect(ids()).toEqual(['a', 'b', 'c']);
    r.dispose();
  });

  it('takes the pending messages again on a gap, and goes on after messages Rust dropped', async () => {
    live.setState({ showFile: { id: 'show-1', name: 'Show' } });
    const r = receiver();
    await flush();
    emit({ seq: 1, message: items('queue', point('a')) });
    pending = [
      { seq: 2, message: items('queue', point('b')) },
      { seq: 3, message: items('queue', point('c')) },
    ];
    emit({ seq: 3, message: items('queue', point('c')) });
    await flush();
    expect(ids()).toEqual(['a', 'b', 'c']);
    // Seq 4 and 5 are gone (dropped): 6 applies after one more look.
    pending = [];
    emit({ seq: 6, message: items('queue', point('f')) });
    await flush();
    expect(ids()).toEqual(['a', 'b', 'c', 'f']);
    expect(r.applied()).toBe(6);
    r.dispose();
  });

  it('applies a local message (a drop onto the window, S9) in turn, cleaned, outside the sequence', async () => {
    live.setState({ showFile: { id: 'show-1', name: 'Show' } });
    const r = receiver();
    await flush();
    emit({ seq: 1, message: items('queue', point('a')) });
    const dropped = r.local(items('queue', point('d'), { id: 'q', kind: 'quote', workId: 2, blockId: 3, start: null, end: null, author: 'A', work: 'W', text: 'PROTECTED' }));
    emit({ seq: 2, message: items('queue', point('b')) });
    await dropped;
    await flush();
    expect(ids()).toEqual(['a', 'd', 'q', 'b']);
    expect(JSON.stringify(runSheetOf(live.getState().show))).not.toContain('PROTECTED');
    expect(r.applied()).toBe(2);
    r.dispose();
    await expect(r.local(items('queue', point('late')))).rejects.toThrow();
    expect(ids()).not.toContain('late');
  });

  it('holds a local message until the show is loaded', async () => {
    const r = receiver();
    await flush();
    let done = false;
    const dropped = r.local(items('queue', point('early'))).then(() => (done = true));
    await flush();
    expect(done).toBe(false);
    expect(ids()).toEqual([]);
    live.setState({ showFile: { id: 'show-1', name: 'Show' } });
    await dropped;
    expect(ids()).toEqual(['early']);
    r.dispose();
  });

  it('applies anyway when persistence never loads a show', async () => {
    vi.useFakeTimers();
    pending = [{ seq: 1, message: items('queue', point('a')) }];
    const r = receiver();
    await vi.advanceTimersByTimeAsync(LOAD_WAIT_MS + 10);
    expect(ids()).toEqual(['a']);
    r.dispose();
  });

  it('runs controls: next, prev, take and clear', async () => {
    live.setState({ showFile: { id: 'show-1', name: 'Show' } });
    const r = receiver();
    await flush();
    emit({ seq: 1, message: items('queue', point('a'), point('b')) });
    emit({ seq: 2, message: { type: 'control', action: 'next' } });
    await flush();
    expect(bible.state.getState().runItem).toBe('a');
    emit({ seq: 3, message: { type: 'control', action: 'next' } });
    await flush();
    expect(contentStateOf(live).getState().card?.entryId).toBe('b');
    emit({ seq: 4, message: { type: 'control', action: 'clear' } });
    await flush();
    expect(contentStateOf(live).getState().card).toBeNull();
    emit({ seq: 5, message: { type: 'control', action: 'prev' } });
    await flush();
    expect(contentStateOf(live).getState().card?.entryId).toBe('a');
    r.dispose();
  });

  it('show takes the first entry, next cues it after the position', async () => {
    live.setState({ showFile: { id: 'show-1', name: 'Show' } });
    const r = receiver();
    await flush();
    emit({ seq: 1, message: items('queue', point('a'), point('b')) });
    emit({ seq: 2, message: items('show', point('s')) });
    await flush();
    expect(ids()).toEqual(['s', 'a', 'b']);
    expect(contentStateOf(live).getState().card?.entryId).toBe('s');
    emit({ seq: 3, message: items('next', point('n')) });
    await flush();
    expect(ids()).toEqual(['s', 'n', 'a', 'b']);
    expect(content.nextId()).toBe('n');
    r.dispose();
  });

  it('takes pending messages only once it listens, even when the show loaded first', async () => {
    live.setState({ showFile: { id: 'show-1', name: 'Show' } });
    let attach: (off: () => void) => void = () => undefined;
    const r = startReceiver(live, content, {
      listen: (handler) => {
        emit = handler;
        return new Promise((resolve) => (attach = resolve));
      },
      takePending: async (after) => {
        takes.push(after);
        return pending.filter((p) => p.seq > after);
      },
      say: () => undefined,
      fail: () => undefined,
      applied: (seq) => void acks.push(seq),
    });
    live.setState({ showFile: { id: 'show-1', name: 'Show 2' } });
    await flush();
    expect(takes).toEqual([]);
    attach(() => undefined);
    await flush();
    expect(takes).toEqual([0]);
    r.dispose();
  });

  it('keeps the ids, the position and the card when a document is sent again', async () => {
    live.setState({ showFile: { id: 'show-1', name: 'Show' } });
    const r = receiver();
    await flush();
    const g = (cueId: string) => ({ docId: 'sermon', cueId, title: 'Predigt', plannedS: null });
    emit({ seq: 1, message: items('queue', point('a', 'A', g('c1')), point('b', 'B', g('c2'))) });
    await flush();
    await bible.goRun('b');
    // The same ids again: kept as they are.
    emit({ seq: 2, message: items('queue', point('a', 'A2', g('c1')), point('b', 'B2', g('c2'))) });
    await flush();
    expect(ids()).toEqual(['a', 'b']);
    expect(contentStateOf(live).getState().card?.entryId).toBe('b');
    // New ids for the same cues: position, cue and card follow them.
    content.cue('a');
    emit({ seq: 3, message: items('queue', point('a3', 'A3', g('c1')), point('b3', 'B3', g('c2'))) });
    await flush();
    expect(ids()).toEqual(['a3', 'b3']);
    expect(bible.state.getState().runItem).toBe('b3');
    expect(contentStateOf(live).getState().card?.entryId).toBe('b3');
    expect(content.nextId()).toBe('a3');
    r.dispose();
  });

  it('falls back to a free edition for verses in one that may not go on air', async () => {
    live.setState({ showFile: { id: 'show-1', name: 'Show' } });
    const r = receiver();
    await flush();
    emit({ seq: 1, message: items('queue', { id: 'v', kind: 'verse', ranges: [[43003016, 43003016]], edition: 'U_NIV' }) });
    await flush();
    expect(runSheetOf(live.getState().show)[0]).toMatchObject({ kind: 'verse', edition: 'LUT1912' });
    expect(said).toContain('live.content.editionFallback');
    r.dispose();
  });
});

describe('entries', () => {
  it('cleans entries: unknown fields, quote text, broken entries, too many quotes, taken ids', () => {
    const quote = (i: number) => ({ id: `q${i}`, kind: 'quote', workId: 1, blockId: i, start: null, end: null, author: 'A', work: 'W', text: 'PROTECTED' });
    const out = cleanEntries(
      [
        { id: 'p', kind: 'point', number: '1', title: 'T', sub: '', html: '<b>x</b>' },
        { id: 'x', kind: 'hologram' },
        { id: 'p', kind: 'text', title: 'Again', text: '', source: '' },
        ...Array.from({ length: MAX_QUOTE_REFS + 5 }, (_, i) => quote(i)),
      ],
      new Set(['taken']),
      () => 'fresh',
    );
    expect(out[0]).toEqual({ id: 'p', kind: 'point', number: '1', title: 'T', sub: '' });
    expect(out[1]!.id).toBe('fresh');
    expect(out.filter((e) => e.kind === 'quote')).toHaveLength(MAX_QUOTE_REFS);
    expect(JSON.stringify(out)).not.toContain('PROTECTED');
    expect(cleanEntries('nope', new Set())).toEqual([]);
    const [long] = cleanEntries([{ id: 'l', kind: 'text', title: 'x'.repeat(500), text: 'y'.repeat(50_000), source: '', notes: 'n'.repeat(9000) }], new Set());
    expect(long).toMatchObject({ kind: 'text' });
    expect((long as { title: string }).title).toHaveLength(MAX_RUN_TITLE);
    expect(long!.notes).toHaveLength(MAX_RUN_NOTES);
  });

  it("replaces a document's entries in place when it is sent again", () => {
    const g = (title: string) => ({ docId: 'sermon', cueId: 'c', title, plannedS: null });
    const list = [point('x'), point('s1', 'old', g('Old')), point('s2', 'old', g('Old')), point('y')];
    const { list: out, placed } = placeEntries(list, [point('n1', 'new', g('New')), point('z')], null);
    expect(out.map((r) => r.id)).toEqual(['x', 'n1', 'y', 'z']);
    expect(placed.map((r) => r.id)).toEqual(['n1', 'z']);
    expect(placeEntries(list, [point('q')], 'x').list.map((r) => r.id)).toEqual(['x', 'q', 's1', 's2', 'y']);
    expect(placeEntries(list, [point('q')], '').list.map((r) => r.id)).toEqual(['q', 'x', 's1', 's2', 'y']);
  });
});
