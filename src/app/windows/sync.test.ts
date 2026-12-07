import { describe, expect, it } from 'vitest';
import { createStore } from 'zustand/vanilla';
import { changedKeys, initialSync, localChange, newer, remoteChange, startStateSync, type SyncMessage, type SyncedStore } from './sync';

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
    expect(changedKeys(prev, { ...prev, order: ['KJV'] })).toEqual(['order']);
    expect(changedKeys(prev, { ...prev, set: () => undefined })).toEqual([]);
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
});
