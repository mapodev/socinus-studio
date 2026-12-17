/**
 * Shared state across windows. Settings (theme, zoom, language, edition order …) change in every
 * window at once. Link groups A/B/C belong to a window's session: they are shared only on a link
 * *channel* — by default the session's own id, so windows stay independent; a window that links
 * with another session joins that session's channel (`setChannel(…, adopt)`).
 *
 * Every window keeps its own zustand stores. A local change is broadcast as a patch of the
 * changed keys, tagged with the store's channel; other windows on the same channel apply it
 * without sending it on (no feedback loops). Each key carries a Lamport stamp (clock, window
 * label), and a patch only overwrites keys whose stamp is older, so concurrent changes in two
 * windows end with the same value everywhere. Joining a channel forgets the stamps and asks the
 * peers on it ("hello") for their state. The reducer below is pure; `startStateSync` wires it to
 * the stores and events.
 */

export type Stamp = readonly [clock: number, origin: string];

export interface SyncState {
  /** This window's label. */
  self: string;
  clock: number;
  /** Stamp of the last write per key. */
  stamps: Readonly<Record<string, Stamp>>;
  /** Channel of the store; messages of other channels are ignored. None = shared by all. */
  channel?: string;
}

export interface SyncMessage {
  store: string;
  origin: string;
  clock: number;
  patch: Record<string, unknown>;
  channel?: string;
  /** A window joined `channel` and asks the others on it for their state. */
  hello?: boolean;
}

export function initialSync(self: string, channel?: string): SyncState {
  return { self, clock: 0, stamps: {}, channel };
}

export function sameChannel(a: string | undefined, b: string | undefined): boolean {
  return (a ?? '') === (b ?? '');
}

/** Lamport order with the window label as tie-breaker. */
export function newer(a: Stamp, b: Stamp | undefined): boolean {
  if (!b) return true;
  return a[0] > b[0] || (a[0] === b[0] && a[1] > b[1]);
}

/**
 * Whether two store values hold the same data: identical, or plain objects/arrays with the same
 * data inside. A copy with equal content (a rehydrate from storage, a merge that rebuilds its
 * objects) is no change, so it is not broadcast again to every window.
 */
export function sameData(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a)) {
    const bb = b as unknown[];
    return a.length === bb.length && a.every((v, i) => sameData(v, bb[i]));
  }
  if (Object.getPrototypeOf(a) !== Object.prototype || Object.getPrototypeOf(b) !== Object.prototype) return false;
  const ka = Object.keys(a);
  const ob = b as Record<string, unknown>;
  return ka.length === Object.keys(ob).length && ka.every((k) => Object.hasOwn(ob, k) && sameData((a as Record<string, unknown>)[k], ob[k]));
}

/** Data keys whose values changed between two store states (functions are actions, not data). */
export function changedKeys(prev: object, next: object): string[] {
  const p = prev as Record<string, unknown>;
  const n = next as Record<string, unknown>;
  return Object.keys(n).filter((k) => typeof n[k] !== 'function' && !sameData(n[k], p[k]));
}

/** All data keys of a store state. */
export function dataKeys(state: object): string[] {
  const s = state as Record<string, unknown>;
  return Object.keys(s).filter((k) => typeof s[k] !== 'function');
}

/** A local change of `keys`: the next clock value, stamped on those keys. */
export function localChange(s: SyncState, keys: readonly string[]): SyncState {
  const clock = s.clock + 1;
  const stamps = { ...s.stamps };
  for (const k of keys) stamps[k] = [clock, s.self];
  return { ...s, clock, stamps };
}

/** Moves to another channel: earlier stamps no longer count. */
export function joinChannel(s: SyncState, channel: string | undefined): SyncState {
  return { ...s, channel, stamps: {} };
}

/**
 * A patch from another window: the keys to apply (newer than ours, same channel) and the new
 * state. The clock follows every message, so a later local change is newer than anything seen.
 */
export function remoteChange(s: SyncState, msg: SyncMessage): { state: SyncState; apply: Record<string, unknown> } {
  if (msg.origin === s.self) return { state: s, apply: {} };
  const clock = Math.max(s.clock, msg.clock);
  if (!sameChannel(msg.channel, s.channel)) return { state: { ...s, clock }, apply: {} };
  const stamp: Stamp = [msg.clock, msg.origin];
  const stamps = { ...s.stamps };
  const apply: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(msg.patch)) {
    if (newer(stamp, stamps[k])) {
      stamps[k] = stamp;
      apply[k] = v;
    }
  }
  return { state: { ...s, clock, stamps }, apply };
}

/** The part of a zustand store the sync needs. */
export interface SyncedStore {
  getState: () => object;
  setState: (partial: Record<string, unknown>) => void;
  subscribe: (listener: (next: object, prev: object) => void) => () => void;
}

/** Cleanup function of a running sync, with channel control. */
export interface StateSync {
  (): void;
  /**
   * Puts `store` on `channel`. With `adopt` the window takes the state of the windows already on
   * that channel (explicit linking); without, it keeps its own (start, unlinking).
   */
  setChannel: (store: string, channel: string | undefined, adopt?: boolean) => void;
  channel: (store: string) => string | undefined;
}

/**
 * Keeps `stores` in step with the other windows. `send` broadcasts a message, `receive`
 * subscribes to messages (resolves to the unsubscribe function); `channels` gives stores their
 * first channel (stores without one are shared by all windows).
 */
export function startStateSync(
  self: string,
  stores: Record<string, SyncedStore>,
  send: (msg: SyncMessage) => void,
  receive: (cb: (msg: SyncMessage) => void) => Promise<() => void>,
  channels: Record<string, string> = {},
): StateSync {
  const states: Record<string, SyncState> = {};
  let applying = false;
  const broadcast = (name: string, keys: readonly string[], all: Record<string, unknown>) => {
    states[name] = localChange(states[name]!, keys);
    const s = states[name]!;
    send({ store: name, origin: self, clock: s.clock, channel: s.channel, patch: Object.fromEntries(keys.map((k) => [k, all[k]])) });
  };
  const unsubs = Object.entries(stores).map(([name, store]) => {
    states[name] = initialSync(self, channels[name]);
    return store.subscribe((next, prev) => {
      if (applying) return;
      const keys = changedKeys(prev, next);
      if (keys.length > 0) broadcast(name, keys, next as Record<string, unknown>);
    });
  });
  let stopReceive: (() => void) | null = null;
  let alive = true;
  void receive((msg) => {
    const store = stores[msg.store];
    const state = states[msg.store];
    if (!store || !state || !alive) return;
    if (msg.hello) {
      states[msg.store] = { ...state, clock: Math.max(state.clock, msg.clock) };
      // A window joined our channel: it gets our state (stamped newer than its hello).
      if (msg.origin !== self && sameChannel(msg.channel, state.channel)) {
        const all = store.getState() as Record<string, unknown>;
        broadcast(msg.store, dataKeys(all), all);
      }
      return;
    }
    const { state: nextState, apply } = remoteChange(state, msg);
    states[msg.store] = nextState;
    if (Object.keys(apply).length === 0) return;
    applying = true;
    try {
      store.setState(apply);
    } finally {
      applying = false;
    }
  }).then((u) => {
    if (alive) stopReceive = u;
    else u();
  });
  const stop = () => {
    alive = false;
    unsubs.forEach((u) => u());
    stopReceive?.();
  };
  return Object.assign(stop, {
    setChannel: (name: string, channel: string | undefined, adopt = false) => {
      const state = states[name];
      if (!state) return;
      states[name] = joinChannel(state, channel);
      if (adopt) send({ store: name, origin: self, clock: states[name]!.clock, channel, patch: {}, hello: true });
    },
    channel: (name: string) => states[name]?.channel,
  });
}
