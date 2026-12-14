import { describe, expect, it } from 'vitest';
import { createStore } from 'zustand/vanilla';
import { changedKeys, initialSync, joinChannel, localChange, newer, remoteChange, startStateSync, type SyncMessage, type SyncedStore } from './sync';

describe('cross-window sync reducer', () => {
  it('orders stamps by clock, then by window label', () => {
    expect(newer([2, 'main'], [1, 'win-2'])).toBe(true);
    expect(newer([1, 'win-2'], [1, 'main'])).toBe(true);
    expect(newer([1, 'main'], [1, 'win-2'])).toBe(false);
    expect(newer([1, 'main'], undefined)).toBe(true);
  });

  it('finds changed data keys and ignores actions', () => {
    const set = () => undefined;
    const prev = { zoom: 1, uiLang: 'de', order: ['KJV'], set };
    expect(changedKeys(prev, { ...prev, zoom: 1.1 })).toEqual(['zoom']);
    expect(changedKeys(prev, { ...prev, order: ['KJV', 'LUT1912'] })).toEqual(['order']);
    expect(changedKeys(prev, { ...prev, set: () => undefined })).toEqual([]);
  });

  it('treats an equal copy of an object as no change (rehydrate, merge)', () => {
    const prev = { order: ['KJV'], evening: { start: 1140, end: 420, scheme: 'cream' }, bible: { de: 'LUT1912' } };
    const copy = JSON.parse(JSON.stringify(prev)) as typeof prev;
    expect(changedKeys(prev, copy)).toEqual([]);
    expect(changedKeys(prev, { ...copy, evening: { ...copy.evening, scheme: 'black' } })).toEqual(['evening']);
    expect(changedKeys(prev, { ...copy, bible: { de: 'LUT1912', en: 'KJV' } })).toEqual(['bible']);
    expect(changedKeys({ a: [1, 2] }, { a: { 0: 1, 1: 2 } })).toEqual(['a']);
    expect(changedKeys({ a: null }, { a: {} })).toEqual(['a']);
  });

  it('ignores its own messages and applies newer keys only', () => {
    let a = initialSync('main');
    a = localChange(a, ['zoom']);
    expect(a.clock).toBe(1);
    expect(remoteChange(a, { store: 's', origin: 'main', clock: 5, patch: { zoom: 2 } }).apply).toEqual({});

    // win-2 changed zoom at the same clock: its label wins the tie; uiLang had no stamp yet.
    const r = remoteChange(a, { store: 's', origin: 'win-2', clock: 1, patch: { zoom: 1.2, uiLang: 'en' } });
    expect(r.apply).toEqual({ zoom: 1.2, uiLang: 'en' });
    // An older patch for zoom changes nothing; the clock follows the newest seen.
    const older = remoteChange(r.state, { store: 's', origin: 'win-3', clock: 0, patch: { zoom: 3 } });
    expect(older.apply).toEqual({});
    const later = remoteChange(older.state, { store: 's', origin: 'win-3', clock: 7, patch: { zoom: 3 } });
    expect(later.apply).toEqual({ zoom: 3 });
    expect(localChange(later.state, ['zoom']).clock).toBe(8);
  });

  it('converges when two windows change the same key at once', () => {
    const a = localChange(initialSync('main'), ['scheme']);
    const b = localChange(initialSync('win-2'), ['scheme']);
    const fromA: SyncMessage = { store: 's', origin: 'main', clock: a.clock, patch: { scheme: 'dark' } };
    const fromB: SyncMessage = { store: 's', origin: 'win-2', clock: b.clock, patch: { scheme: 'cream' } };
    const atA = remoteChange(a, fromB);
    const atB = remoteChange(b, fromA);
    // A takes B's value; B keeps its own: both end with the cream evening scheme.
    expect(atA.apply).toEqual({ scheme: 'cream' });
    expect(atB.apply).toEqual({});
  });
});

/** Windows wired through an in-memory event bus, like Tauri's broadcast. */
function bus() {
  const listeners = new Set<(m: SyncMessage) => void>();
  let sent = 0;
  return {
    send: (m: SyncMessage) => {
      sent += 1;
      // Deliver to everyone, the sender included (Tauri does the same for `emit`).
      for (const l of [...listeners]) l(structuredClone(m));
    },
    receive: (cb: (m: SyncMessage) => void) => {
      listeners.add(cb);
      return Promise.resolve(() => void listeners.delete(cb));
    },
    sent: () => sent,
  };
}

function settings() {
  return createStore<{ zoom: number; uiLang: string; setZoom: (z: number) => void }>()((set) => ({ zoom: 1, uiLang: 'de', setZoom: (zoom) => set({ zoom }) }));
}

describe('startStateSync', () => {
  it('spreads a change to every window without feedback loops', async () => {
    const b = bus();
    const main = settings();
    const second = settings();
    const third = settings();
    const stops = [
      startStateSync('main', { settings: main as unknown as SyncedStore }, b.send, b.receive),
      startStateSync('win-2', { settings: second as unknown as SyncedStore }, b.send, b.receive),
      startStateSync('win-3', { settings: third as unknown as SyncedStore }, b.send, b.receive),
    ];
    await Promise.resolve();

    main.getState().setZoom(1.25);
    expect(second.getState().zoom).toBe(1.25);
    expect(third.getState().zoom).toBe(1.25);
    // One message for one change: receivers apply it without sending it on.
    expect(b.sent()).toBe(1);

    third.setState({ uiLang: 'pl' });
    expect(main.getState().uiLang).toBe('pl');
    expect(second.getState().uiLang).toBe('pl');
    expect(b.sent()).toBe(2);

    stops.forEach((s) => s());
    main.getState().setZoom(2);
    expect(second.getState().zoom).toBe(1.25);
  });

  it('does not echo a state whose objects were rebuilt with the same content', async () => {
    const b = bus();
    const main = settings();
    const second = settings();
    const stops = [
      startStateSync('main', { settings: main as unknown as SyncedStore }, b.send, b.receive),
      startStateSync('win-2', { settings: second as unknown as SyncedStore }, b.send, b.receive),
    ];
    await Promise.resolve();
    // A rehydrate from storage sets every value again, objects as fresh copies.
    second.setState(JSON.parse(JSON.stringify(second.getState())) as Record<string, unknown>);
    expect(b.sent()).toBe(0);
    stops.forEach((s) => s());
  });
});

type P = { book: number; chapter: number };
function links() {
  return createStore<{ passage: Record<'A' | 'B' | 'C', P>; setPassage: (g: 'A' | 'B' | 'C', p: P) => void }>()((set) => ({
    passage: { A: { book: 43, chapter: 1 }, B: { book: 43, chapter: 1 }, C: { book: 43, chapter: 1 } },
    setPassage: (g, p) => set((s) => ({ passage: { ...s.passage, [g]: p } })),
  }));
}

describe('link channels (sessions)', () => {
  it('ignores patches of other channels but keeps the clock moving', () => {
    const s = initialSync('main', 's-a');
    const other = remoteChange(s, { store: 'links', origin: 'win-2', clock: 9, channel: 's-b', patch: { passage: 1 } });
    expect(other.apply).toEqual({});
    expect(other.state.clock).toBe(9);
    const same = remoteChange(s, { store: 'links', origin: 'win-2', clock: 2, channel: 's-a', patch: { passage: 1 } });
    expect(same.apply).toEqual({ passage: 1 });
    // A message without channel (settings) never reaches a store that has one, and vice versa.
    expect(remoteChange(s, { store: 'links', origin: 'win-2', clock: 3, patch: { passage: 2 } }).apply).toEqual({});
    expect(remoteChange(initialSync('main'), { store: 'settings', origin: 'win-2', clock: 3, channel: 's-a', patch: { zoom: 2 } }).apply).toEqual({});
    // Joining a channel forgets old stamps.
    expect(joinChannel(localChange(s, ['passage']), 's-b').stamps).toEqual({});
  });

  /** Three windows, each with settings and links; links start on the session's own channel. */
  async function three() {
    const b = bus();
    const win = (label: string, session: string) => {
      const st = settings();
      const lk = links();
      const sync = startStateSync(label, { settings: st as unknown as SyncedStore, links: lk as unknown as SyncedStore }, b.send, b.receive, { links: session });
      return { st, lk, sync };
    };
    const w = { main: win('main', 's-1'), second: win('win-2', 's-2'), third: win('win-3', 's-3') };
    await Promise.resolve();
    return { b, ...w };
  }

  it('keeps link groups apart per session while settings stay shared', async () => {
    const { main, second, third } = await three();
    second.lk.getState().setPassage('A', { book: 45, chapter: 8 });
    expect(main.lk.getState().passage.A).toEqual({ book: 43, chapter: 1 });
    expect(third.lk.getState().passage.A).toEqual({ book: 43, chapter: 1 });
    main.lk.getState().setPassage('B', { book: 1, chapter: 1 });
    expect(second.lk.getState().passage.B).toEqual({ book: 43, chapter: 1 });
    // Settings still reach every window.
    second.st.getState().setZoom(1.5);
    expect(main.st.getState().zoom).toBe(1.5);
    expect(third.st.getState().zoom).toBe(1.5);
  });

  it('links a window to another session on request, and unlinks it again', async () => {
    const { main, second, third } = await three();
    main.lk.getState().setPassage('A', { book: 40, chapter: 5 });
    // win-2 joins main's session: it takes main's groups at once…
    second.sync.setChannel('links', 's-1', true);
    expect(second.lk.getState().passage.A).toEqual({ book: 40, chapter: 5 });
    // …and from now on they move together, both ways; win-3 stays independent.
    second.lk.getState().setPassage('A', { book: 40, chapter: 6 });
    expect(main.lk.getState().passage.A).toEqual({ book: 40, chapter: 6 });
    main.lk.getState().setPassage('A', { book: 40, chapter: 7 });
    expect(second.lk.getState().passage.A).toEqual({ book: 40, chapter: 7 });
    expect(third.lk.getState().passage.A).toEqual({ book: 43, chapter: 1 });

    // Back to its own session: it keeps where it is, and is independent again.
    second.sync.setChannel('links', 's-2');
    main.lk.getState().setPassage('A', { book: 41, chapter: 1 });
    expect(second.lk.getState().passage.A).toEqual({ book: 40, chapter: 7 });
    second.lk.getState().setPassage('C', { book: 2, chapter: 2 });
    expect(main.lk.getState().passage.C).toEqual({ book: 43, chapter: 1 });
  });

  it('a window joining late still wins over stale stamps (Lamport clock follows the hello)', async () => {
    const { main, third } = await three();
    // win-3 has a busy clock of its own before linking.
    for (let i = 1; i <= 20; i += 1) third.lk.getState().setPassage('A', { book: 1, chapter: i });
    third.sync.setChannel('links', 's-1', true);
    expect(third.lk.getState().passage.A).toEqual({ book: 43, chapter: 1 });
    // main's next change (its clock is low) must still reach win-3.
    main.lk.getState().setPassage('A', { book: 66, chapter: 22 });
    expect(third.lk.getState().passage.A).toEqual({ book: 66, chapter: 22 });
    expect(third.sync.channel('links')).toBe('s-1');
  });
});
