/**
 * The presenter (docs/livestream/PLAN.md §13.3 "Presenter", package S8): on air, next, notes and
 * the run clock of the group on air against its plan; the clicker's blank and restore; notes never
 * reach a painter or the worker; the prompter's live line is built from labels only.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LiveBridgeState, LiveSettings } from '../../ipc/api';
import type { LiveEngine } from '../engine';
import { videoSettings } from '../encode';
import { defaultMap, hotkeyAction, runHotkeyAction } from '../hotkeys';
import { defaultShow, type RunItem } from '../scene/model';
import { BibleLayers, withRunSheet } from '../sources/bible';
import { fakeLayerDeps } from '../sources/bibleFakes';
import { startPictureSources } from '../sources/pictures';
import { deps } from '../sources/testFakes';
import { createLiveStore, type LiveStore } from '../store';
import { contentStateOf } from './cards';
import { liveLineOf } from './from/ids';
import { blank, blankOf, isBlanked, nextClock, notesOf, presenterClockOf, presenterView, tickClock } from './presenter';
import { startContent } from './run';
import './cardPainter';
import './cards/outline';
import './cards/point';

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

/** Notes that must stay with the speaker. */
const SECRET = 'SECRET-NOTE for the speaker only';

const group = (cueId: string, plannedS: number | null) => ({ docId: 'sermon:1', cueId, title: `Cue ${cueId}`, plannedS });
const LIST: RunItem[] = [
  { id: 'p1', kind: 'point', number: 'I', title: 'Gottes Liebe', sub: '', group: group('c1', 120), notes: SECRET },
  { id: 'p1b', kind: 'point', number: 'Ia', title: 'Sünder', sub: '', group: group('c1', 120) },
  { id: 'p2', kind: 'point', number: 'II', title: 'Glaube', sub: '', group: group('c2', 60), notes: `${SECRET} 2` },
  { id: 'free', kind: 'point', number: '', title: 'Ohne Gruppe', sub: '', notes: `${SECRET} 3` },
];

const flush = async () => {
  for (let i = 0; i < 30; i++) await Promise.resolve();
};

describe('presenter view', () => {
  it('shows on air, next and the notes of the entry or its cue', () => {
    const v = presenterView(LIST, 'p1b', 'p2', { key: null, since: null }, 0);
    expect(v.onAir?.id).toBe('p1b');
    expect(v.next?.id).toBe('p2');
    // No notes of its own: its cue's (on the cue's first entry).
    expect(v.notes).toBe(SECRET);
    expect(notesOf(LIST, LIST[3])).toBe(`${SECRET} 3`);
    expect(presenterView(LIST, null, 'p1', { key: null, since: null }, 0)).toMatchObject({ onAir: null, notes: '', elapsedS: null, over: false });
    // Nothing on air (blanked): the notes of the entry the run stands at stay.
    expect(presenterView(LIST, null, 'p2', { key: null, since: null }, 0, 'p1').notes).toBe(SECRET);
  });

  it('runs the clock per cue against its plan; the overrun is marked', () => {
    let clock = nextClock({ key: null, since: null }, LIST[0], 1_000);
    expect(clock.since).toBe(1_000);
    // Another entry of the same cue, or a clear between, keeps it running.
    expect(nextClock(clock, LIST[1], 50_000)).toBe(clock);
    expect(nextClock(clock, undefined, 50_000)).toBe(clock);
    expect(presenterView(LIST, 'p1b', null, clock, 101_000)).toMatchObject({ elapsedS: 100, plannedS: 120, over: false });
    expect(presenterView(LIST, null, null, clock, 131_000)).toMatchObject({ elapsedS: 130, plannedS: 120, over: true });
    // Elapsed and plan come from the clock's group, also before the clock moved to a new one.
    expect(presenterView(LIST, 'p2', null, clock, 131_000)).toMatchObject({ elapsedS: 130, plannedS: 120, over: true });
    // The next cue starts it again.
    clock = nextClock(clock, LIST[2], 140_000);
    expect(presenterView(LIST, 'p2', null, clock, 161_000)).toMatchObject({ elapsedS: 21, plannedS: 60, over: false });
    // An entry without a group: its own clock, no plan.
    clock = nextClock(clock, LIST[3], 200_000);
    expect(presenterView(LIST, 'free', null, clock, 205_000)).toMatchObject({ elapsedS: 5, plannedS: null, over: false });
  });
});

describe('presenter in a Live Studio', () => {
  let live: LiveStore;
  let bible: BibleLayers;
  let content: ReturnType<typeof startContent>;
  const errors: unknown[] = [];

  beforeEach(() => {
    live = createLiveStore(settings);
    const show = defaultShow(videoSettings('720p30'), videoSettings('720p30', 'portrait'));
    live.setState({ show: withRunSheet({ ...show, formats: show.formats.map((f) => ({ ...f, active: true })) }, LIST) });
    bible = new BibleLayers(live, { say: () => undefined, fail: (e) => void errors.push(e) }, null);
    bible.register();
    content = startContent(live, { say: () => undefined, fail: (e) => void errors.push(e), t: (k) => k, uiLang: () => 'de' });
    errors.length = 0;
  });

  afterEach(() => {
    content.dispose();
    bible.dispose();
  });

  it('blanks what is on air and brings it back (clicker B and "."), also through the hotkey action', async () => {
    expect(await content.take(LIST[0]!)).toBe(true);
    expect(content.onAirId()).toBe('p1');
    expect(await blank(live)).toBe(true);
    expect(content.onAirId()).toBeNull();
    expect(contentStateOf(live).getState().card).toBeNull();
    expect(await blank(live)).toBe(true);
    expect(content.onAirId()).toBe('p1');
    // The default keys reach the same action.
    expect(defaultMap('macos').bindings.filter((b) => b.action === 'presenter-blank').map((b) => b.key)).toEqual(['KeyB', 'Period']);
    expect(hotkeyAction('presenter-blank')?.group).toBe('run');
    expect(runHotkeyAction('presenter-blank', { store: live, speech: { t: (k: string) => k } as never })).toBe(true);
    await flush();
    expect(content.onAirId()).toBeNull();
  });

  it('keeps the clock of the window with what is on air', async () => {
    expect(await content.take(LIST[0]!)).toBe(true);
    tickClock(live, content, LIST, 10_000);
    expect(presenterClockOf(live).getState()).toEqual({ key: 'sermon:1\u001fc1', since: 10_000 });
    expect(await content.take(LIST[1]!)).toBe(true);
    tickClock(live, content, LIST, 20_000);
    expect(presenterClockOf(live).getState().since).toBe(10_000);
    expect(await content.take(LIST[2]!)).toBe(true);
    tickClock(live, content, LIST, 30_000);
    expect(presenterClockOf(live).getState()).toEqual({ key: 'sermon:1\u001fc2', since: 30_000 });
    // Its group left the run sheet (another show, a re-sent document): the clock stops.
    content.clear();
    tickClock(live, content, [LIST[0]!], 40_000);
    expect(presenterClockOf(live).getState()).toEqual({ key: null, since: null });
  });

  it('puts back exactly what it blanked, not the cued entry', async () => {
    expect(await content.take(LIST[0]!)).toBe(true);
    content.cue('p2');
    expect(await blank(live)).toBe(true);
    expect(isBlanked(live)).toBe(true);
    expect(await blank(live)).toBe(true);
    expect(contentStateOf(live).getState().card?.entryId).toBe('p1');
    expect(contentStateOf(live).getState().cued).toBe('p2');
    expect(isBlanked(live)).toBe(false);
  });

  it('blanks an aside card (its position further on) and puts it back aside', async () => {
    const OUT: RunItem = { id: 'o1', kind: 'outline', title: 'Gliederung', points: ['I. Gott', 'II. Glaube'], active: 1 };
    live.setState({ show: withRunSheet(live.getState().show, [OUT, ...LIST]) });
    expect(await content.take(LIST[2]!)).toBe(true);
    expect(await content.take(OUT)).toBe(true);
    // The outline is shown aside: the run stays at p2, so nothing of the run sheet counts as on air.
    expect(bible.state.getState().runItem).toBe('p2');
    expect(content.onAirId()).toBeNull();
    expect(content.showing()).toEqual({ entryId: 'o1' });
    expect(await blank(live)).toBe(true);
    expect(contentStateOf(live).getState().card).toBeNull();
    expect(await blank(live)).toBe(true);
    expect(contentStateOf(live).getState().card?.entryId).toBe('o1');
    expect(bible.state.getState().runItem).toBe('p2');
  });

  it('blanks a take still waiting (it never comes on air) and puts its entry back', async () => {
    const waiting = content.take(LIST[0]!);
    expect(content.showing()).toEqual({ entryId: 'p1' });
    expect(await blank(live)).toBe(true);
    expect(await waiting).toBe(false);
    expect(contentStateOf(live).getState().card).toBeNull();
    expect(await blank(live)).toBe(true);
    expect(contentStateOf(live).getState().card?.entryId).toBe('p1');
  });

  it('forgets a blank once something else went on air and off: the position comes back', async () => {
    expect(await content.take(LIST[0]!)).toBe(true);
    expect(await blank(live)).toBe(true);
    expect(await content.take(LIST[2]!)).toBe(true);
    content.clear();
    expect(isBlanked(live)).toBe(false);
    expect(await blank(live)).toBe(true);
    expect(contentStateOf(live).getState().card?.entryId).toBe('p2');
    expect(blankOf(live).getState().was).toBeNull();
  });

  it('never hands notes to a painter or the worker (take path)', async () => {
    const calls: string[] = [];
    const engine = new Proxy(
      { closed: false },
      {
        get: (target, prop) => (prop in target ? (target as Record<string | symbol, unknown>)[prop] : (...args: unknown[]) => void calls.push(JSON.stringify([String(prop), args]))),
      },
    );
    live.setState({ engine: engine as unknown as LiveEngine });
    const layer = fakeLayerDeps();
    const runner = startPictureSources(live, () => undefined, deps({ canvas: layer.deps.canvas as never }));
    await flush();
    for (const item of LIST) {
      expect(await content.take(item)).toBe(true);
      await flush();
      // What the card painter gets: the pages of the entry on air.
      expect(JSON.stringify(contentStateOf(live).getState().card)).not.toContain('SECRET');
    }
    expect(await blank(live)).toBe(true);
    await flush();
    expect(layer.bitmaps.length).toBeGreaterThan(0);
    // The painter did draw the entries (so the check below looks at real drawing calls).
    expect(JSON.stringify(layer.bitmaps.map((b) => b.calls))).toContain('Gottes Liebe');
    expect(JSON.stringify(layer.bitmaps.map((b) => b.calls))).not.toContain('SECRET');
    expect(calls.length).toBeGreaterThan(0);
    expect(calls.join('\n')).not.toContain('SECRET');
    expect(errors).toEqual([]);
    runner.dispose();
  });
});

describe('prompter live line', () => {
  const state = (patch: Partial<LiveBridgeState>): LiveBridgeState => ({
    phase: 'live',
    ack: 0,
    onAir: 'a',
    next: 'b',
    entries: [
      { id: 'a', kind: 'point', label: 'I Gottes Liebe', group: null },
      { id: 'b', kind: 'verse', label: 'Röm 5,8', group: null },
    ],
    ...patch,
  });

  it('shows the labels on air and next, live only while the stream is live, nothing while the studio is closed', () => {
    expect(liveLineOf(state({}))).toEqual({ onAir: 'I Gottes Liebe', next: 'Röm 5,8', live: true });
    expect(liveLineOf(state({ phase: 'off', onAir: null }))).toEqual({ onAir: '', next: 'Röm 5,8', live: false });
    expect(liveLineOf(null)).toBeNull();
    // From another window: checked before use.
    expect(liveLineOf({ phase: 'live', onAir: 7, next: 'x', entries: 'no' } as unknown as LiveBridgeState)).toBeNull();
    expect(liveLineOf({ ...state({}), onAir: 7 as unknown as string })).toEqual({ onAir: '', next: 'Röm 5,8', live: true });
  });
});
