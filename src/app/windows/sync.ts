/**
 * Shared state across windows: settings (theme, zoom, language, edition order …) and the link
 * groups A/B/C change in every window at once, so a reader in one window drives the lexicon in
 * another.
 *
 * Every window keeps its own zustand stores (persisted to the shared local storage). A local
 * change is broadcast as a patch of the changed keys; other windows apply it without sending it
 * on (no feedback loops). Each key carries a Lamport stamp (clock, window label), and a patch only
 * overwrites keys whose stamp is older, so concurrent changes in two windows end with the same
 * value everywhere. The reducer below is pure; `startStateSync` wires it to the stores and events.
 */

export type Stamp = readonly [clock: number, origin: string];

export interface SyncState {
  /** This window's label. */
  self: string;
  clock: number;
  /** Stamp of the last write per key. */
  stamps: Readonly<Record<string, Stamp>>;
}

export interface SyncMessage {
  store: string;
  origin: string;
  clock: number;
  patch: Record<string, unknown>;
}

export function initialSync(self: string): SyncState {
  return { self, clock: 0, stamps: {} };
}

/** Lamport order with the window label as tie-breaker. */
export function newer(a: Stamp, b: Stamp | undefined): boolean {
  if (!b) return true;
  return a[0] > b[0] || (a[0] === b[0] && a[1] > b[1]);
}

/** Data keys whose values changed between two store states (functions are actions, not data). */
export function changedKeys(prev: object, next: object): string[] {
  const p = prev as Record<string, unknown>;
  const n = next as Record<string, unknown>;
  return Object.keys(n).filter((k) => typeof n[k] !== 'function' && !Object.is(n[k], p[k]));
}

/** A local change of `keys`: the next clock value, stamped on those keys. */
export function localChange(s: SyncState, keys: readonly string[]): SyncState {
  const clock = s.clock + 1;
  const stamps = { ...s.stamps };
  for (const k of keys) stamps[k] = [clock, s.self];
  return { ...s, clock, stamps };
}

/** A patch from another window: the keys to apply (newer than ours) and the new state. */
export function remoteChange(s: SyncState, msg: SyncMessage): { state: SyncState; apply: Record<string, unknown> } {
  if (msg.origin === s.self) return { state: s, apply: {} };
  const stamp: Stamp = [msg.clock, msg.origin];
  const stamps = { ...s.stamps };
  const apply: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(msg.patch)) {
    if (newer(stamp, stamps[k])) {
      stamps[k] = stamp;
      apply[k] = v;
    }
  }
  return { state: { ...s, clock: Math.max(s.clock, msg.clock), stamps }, apply };
}

/** The part of a zustand store the sync needs. */
export interface SyncedStore {
  getState: () => object;
  setState: (partial: Record<string, unknown>) => void;
  subscribe: (listener: (next: object, prev: object) => void) => () => void;
}

/**
 * Keeps `stores` in step with the other windows. `send` broadcasts a message, `receive`
 * subscribes to messages (resolves to the unsubscribe function). Returns the cleanup.
 */
export function startStateSync(
  self: string,
  stores: Record<string, SyncedStore>,
  send: (msg: SyncMessage) => void,
  receive: (cb: (msg: SyncMessage) => void) => Promise<() => void>,
): () => void {
  const states: Record<string, SyncState> = {};
  let applying = false;
  const unsubs = Object.entries(stores).map(([name, store]) => {
    states[name] = initialSync(self);
    return store.subscribe((next, prev) => {
      if (applying) return;
      const keys = changedKeys(prev, next);
      if (keys.length === 0) return;
      states[name] = localChange(states[name]!, keys);
      const all = next as Record<string, unknown>;
      send({ store: name, origin: self, clock: states[name]!.clock, patch: Object.fromEntries(keys.map((k) => [k, all[k]])) });
    });
  });
  let stopReceive: (() => void) | null = null;
  let alive = true;
  void receive((msg) => {
    const store = stores[msg.store];
    const state = states[msg.store];
    if (!store || !state) return;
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
  return () => {
    alive = false;
    unsubs.forEach((u) => u());
    stopReceive?.();
  };
}
