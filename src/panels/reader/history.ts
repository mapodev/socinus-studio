/** Back/forward history per panel (like a browser): pure functions over an immutable state. */
export interface History<T> {
  past: T[];
  future: T[];
}

export const HISTORY_LIMIT = 100;

export function emptyHistory<T>(): History<T> {
  return { past: [], future: [] };
}

/**
 * New location: the current one goes onto the back stack, the forward stack is dropped. With
 * `same`, an entry equal to the newest one on the back stack is not stored twice.
 */
export function pushHistory<T>(h: History<T>, current: T, same?: (a: T, b: T) => boolean): History<T> {
  const last = h.past.at(-1);
  if (same && last !== undefined && same(last, current)) return h.future.length === 0 ? h : { past: h.past, future: [] };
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

/** `steps` entries back (< 0) or forward (> 0) at once, like picking from a browser's back menu. */
export function goSteps<T>(h: History<T>, current: T, steps: number): { history: History<T>; value: T } | null {
  if (steps === 0) return null;
  let history = h;
  let value = current;
  for (let i = 0; i < Math.abs(steps); i++) {
    const next = steps < 0 ? goBack(history, value) : goForward(history, value);
    if (!next) return null;
    ({ history, value } = next);
  }
  return { history, value };
}

/** One entry of the recent-positions menu: `steps` for `goSteps`, 0 = where the panel is now. */
export interface RecentEntry<T> {
  value: T;
  steps: number;
}

export const RECENT_LIMIT = 15;

/**
 * Recent positions for the menu, newest forward entry first … current … older entries last
 * (`dir` = only one side, nearest first, for the menus of the back and forward buttons).
 */
export function recentEntries<T>(h: History<T>, current: T, dir?: 'back' | 'forward', max = RECENT_LIMIT): RecentEntry<T>[] {
  const back = h.past.map((value, i) => ({ value, steps: i - h.past.length })).reverse();
  const forward = h.future.map((value, i) => ({ value, steps: i + 1 }));
  if (dir === 'back') return back.slice(0, max);
  if (dir === 'forward') return forward.slice(0, max);
  const ahead = forward.slice(0, Math.min(forward.length, Math.max(Math.floor((max - 1) / 2), max - 1 - back.length)));
  return [...ahead.reverse(), { value: current, steps: 0 }, ...back.slice(0, max - 1 - ahead.length)];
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

type PlaceLike = { book: number; chapter: number; verse?: number; top?: number };

/** Same passage including the end of a verse range. */
export function samePassage(a: { book: number; chapter: number; verse?: number; verseTo?: number }, b: { book: number; chapter: number; verse?: number; verseTo?: number }): boolean {
  return a.book === b.book && a.chapter === b.chapter && (a.verse ?? 0) === (b.verse ?? 0) && (a.verseTo ?? 0) === (b.verseTo ?? 0);
}

/** Same place (book, chapter, verse, top row): such entries are not stacked twice. */
export function samePlace(a: PlaceLike, b: PlaceLike): boolean {
  return a.book === b.book && a.chapter === b.chapter && (a.verse ?? 0) === (b.verse ?? 0) && (a.top ?? 0) === (b.top ?? 0);
}

/**
 * A place in the history: a passage, optionally with the verse the user was at (`verse`, focused
 * and marked on return) or the row that was at the top of the view (`top`, a canon ID: scrolled to
 * the top on return, not marked).
 */
export interface Place {
  book: number;
  chapter: number;
  verse?: number;
  top?: number;
}

/**
 * The place a reader leaves: the selected verse (`selected` = its smallest canon ID), else the
 * jump target while it is still on screen, else the row at the top of the view (none at the
 * chapter start). `visible` = canon IDs of the rows on screen, top first, as rendered (so local
 * and canonical chapter numbers need not agree).
 */
export function placeOf(p: { book: number; chapter: number; verse?: number }, selected: number | null, visible: { canons: number[]; atStart: boolean } | null): Place {
  const base = { book: p.book, chapter: p.chapter };
  if (selected != null) {
    // Where the edition counts differently (Luther's Joel 3 = canonical Joel 2:28–32) the verse
    // number would name another verse: keep the row like a top row.
    const counted = Math.floor(selected / 1_000_000) === p.book && Math.floor(selected / 1000) % 1000 === p.chapter;
    return counted ? { ...base, verse: selected % 1000 } : { ...base, top: selected };
  }
  if (!visible) return p.verse ? { ...base, verse: p.verse } : base;
  if (p.verse != null && visible.canons.includes(p.book * 1_000_000 + p.chapter * 1000 + p.verse)) return { ...base, verse: p.verse };
  const top = visible.canons[0];
  return visible.atStart || top == null ? base : { ...base, top };
}

/** A passage or place as saved: book and chapter, optional verse / verseTo / top, all positive integers. */
export function isPassage(v: unknown): v is { book: number; chapter: number; verse?: number; verseTo?: number; top?: number } {
  if (typeof v !== 'object' || v === null) return false;
  const p = v as Record<string, unknown>;
  const positive = (x: unknown) => Number.isInteger(x) && (x as number) > 0;
  const optional = (x: unknown) => x === undefined || positive(x);
  return positive(p.book) && positive(p.chapter) && optional(p.verse) && optional(p.verseTo) && optional(p.top);
}
