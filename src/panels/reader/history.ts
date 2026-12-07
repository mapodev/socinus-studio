/** Back/forward history per panel (like a browser): pure functions over an immutable state. */
export interface History<T> {
  past: T[];
  future: T[];
}

export const HISTORY_LIMIT = 100;

export function emptyHistory<T>(): History<T> {
  return { past: [], future: [] };
}

/** New location: the current one goes onto the back stack, the forward stack is dropped. */
export function pushHistory<T>(h: History<T>, current: T): History<T> {
  return { past: [...h.past, current].slice(-HISTORY_LIMIT), future: [] };
}

export function goBack<T>(h: History<T>, current: T): { history: History<T>; value: T } | null {
  const value = h.past.at(-1);
  if (value === undefined) return null;
  return { history: { past: h.past.slice(0, -1), future: [current, ...h.future] }, value };
}

export function goForward<T>(h: History<T>, current: T): { history: History<T>; value: T } | null {
  const [value, ...rest] = h.future;
  if (value === undefined) return null;
  return { history: { past: [...h.past, current].slice(-HISTORY_LIMIT), future: rest }, value };
}
