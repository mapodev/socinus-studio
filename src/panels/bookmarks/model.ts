/**
 * Pure logic of the bookmarks panel: client-side sort and filter of the loaded bookmarks, and the
 * grouping of visited places by local calendar day.
 */
import type { Anchor, HistoryEntry } from '../../ipc/api';
import type { BookmarkEntry, BookmarkSort } from '../../ipc/bookmarks';

/** Category selection of the side column. */
export type CategorySel = { kind: 'all' } | { kind: 'none' } | { kind: 'category'; id: number };

/** Bible order, then works by slug, language, block and position (as Rust `BookmarkSort::Canon`). */
export function compareAnchors(a: Anchor, b: Anchor): number {
  if (a.type === 'bible' && b.type === 'bible') return a.canonFrom - b.canonFrom || a.canonTo - b.canonTo;
  if (a.type === 'bible') return -1;
  if (b.type === 'bible') return 1;
  return (
    (a.workSlug < b.workSlug ? -1 : a.workSlug > b.workSlug ? 1 : 0) ||
    (a.lang < b.lang ? -1 : a.lang > b.lang ? 1 : 0) ||
    a.blockId - b.blockId ||
    a.charStart - b.charStart
  );
}

export function sortBookmarks(list: readonly BookmarkEntry[], sort: BookmarkSort): BookmarkEntry[] {
  const out = [...list];
  if (sort === 'canon') out.sort((a, b) => compareAnchors(a.anchor, b.anchor) || a.id - b.id);
  else if (sort === 'date') out.sort((a, b) => b.createdAt - a.createdAt || b.id - a.id);
  else out.sort((a, b) => a.position - b.position || a.id - b.id);
  return out;
}

/**
 * Bookmarks of the selected category whose reference (as shown, `refOf`), label or note contain
 * every word of `query` (case-insensitive).
 */
export function filterBookmarks(list: readonly BookmarkEntry[], sel: CategorySel, query: string, refOf: (b: BookmarkEntry) => string): BookmarkEntry[] {
  const words = query.toLocaleLowerCase().split(/\s+/).filter(Boolean);
  return list.filter((b) => {
    if (sel.kind === 'none' && b.categoryId != null) return false;
    if (sel.kind === 'category' && b.categoryId !== sel.id) return false;
    if (words.length === 0) return true;
    const hay = `${refOf(b)} ${b.label} ${b.note}`.toLocaleLowerCase();
    return words.every((w) => hay.includes(w));
  });
}

/** Local calendar day of a Unix-millisecond time ("2026-12-08" in the user's time zone). */
export function localDay(ms: number): string {
  const d = new Date(ms);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

export interface DayGroup {
  /** Local day, "YYYY-MM-DD". */
  day: string;
  /** 0 = today, 1 = yesterday, more = older (local calendar days, not 24-hour spans). */
  ago: number;
  entries: HistoryEntry[];
}

/** Days between two local day keys. */
function daysBetween(later: string, earlier: string): number {
  const at = (k: string) => {
    const [y, m, d] = k.split('-').map(Number);
    return Date.UTC(y!, m! - 1, d!);
  };
  return Math.round((at(later) - at(earlier)) / 86_400_000);
}

/** Visits (newest first) grouped by local calendar day, newest day first. */
export function groupByDay(entries: readonly HistoryEntry[], now: number = Date.now()): DayGroup[] {
  const today = localDay(now);
  const groups: DayGroup[] = [];
  for (const e of entries) {
    const day = localDay(e.visitedAt);
    let g = groups.find((x) => x.day === day);
    if (!g) {
      g = { day, ago: Math.max(0, daysBetween(today, day)), entries: [] };
      groups.push(g);
    }
    g.entries.push(e);
  }
  for (const g of groups) g.entries.sort((a, b) => b.visitedAt - a.visitedAt || b.id - a.id);
  return groups.sort((a, b) => (a.day < b.day ? 1 : a.day > b.day ? -1 : 0));
}

/** Moves `ids` (in their current order) before `target` within `order` (manual drag and drop). */
export function moveBefore(order: readonly number[], ids: readonly number[], target: number | null): number[] {
  const moving = order.filter((id) => ids.includes(id));
  const rest = order.filter((id) => !ids.includes(id));
  const at = target == null ? rest.length : rest.indexOf(target);
  rest.splice(at < 0 ? rest.length : at, 0, ...moving);
  return rest;
}

/**
 * Moves `ids` one step up (`-1`) or down (`1`) within `order`, as one block (keyboard reordering,
 * Alt+↑/↓). Returns `order` unchanged when the block is already at that end.
 */
export function moveBy(order: readonly number[], ids: readonly number[], dir: -1 | 1): number[] {
  const at = order.map((id, i) => (ids.includes(id) ? i : -1)).filter((i) => i >= 0);
  if (at.length === 0) return [...order];
  const first = at[0]!;
  const last = at[at.length - 1]!;
  if (dir < 0) return first === 0 ? [...order] : moveBefore(order, ids, order[first - 1]!);
  if (last === order.length - 1) return [...order];
  return moveBefore(order, ids, order[last + 2] ?? null);
}
