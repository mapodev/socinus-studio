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

/** Entries kept per direction when the history is saved with the panel (session layout). */
export const SAVED_HISTORY = 30;

/** The history as saved in the panel parameters (bounded). */
export function savedHistory<T>(h: History<T>, max = SAVED_HISTORY): History<T> {
  return { past: h.past.slice(-max), future: h.future.slice(0, max) };
}

/** A saved history back from panel parameters; damaged entries are dropped. */
export function restoreHistory<T>(raw: unknown, valid: (v: unknown) => v is T): History<T> {
  if (typeof raw !== 'object' || raw === null) return emptyHistory();
  const r = raw as { past?: unknown; future?: unknown };
  const list = (v: unknown) => (Array.isArray(v) ? v.filter(valid).slice(-HISTORY_LIMIT) : []);
  return { past: list(r.past), future: list(r.future) };
}

/** A passage as saved (book and chapter at least). */
export function isPassage(v: unknown): v is { book: number; chapter: number; verse?: number; verseTo?: number } {
  if (typeof v !== 'object' || v === null) return false;
  const p = v as Record<string, unknown>;
  return Number.isInteger(p.book) && Number.isInteger(p.chapter) && (p.book as number) > 0 && (p.chapter as number) > 0;
}
