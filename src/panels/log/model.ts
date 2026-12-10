/** Pure logic of the Log panel: merging pages, filtering, labels. */
import type { LogEntry, LogLevel } from '../../ipc/log';

/** Entries the panel keeps (the size of the ring in Rust). */
export const KEEP = 2_000;

export const LEVELS: readonly LogLevel[] = ['error', 'warn', 'info', 'debug'];

export type LevelFilter = Record<LogLevel, boolean>;

export const ALL_LEVELS: LevelFilter = { error: true, warn: true, info: true, debug: true };

/**
 * Adds a page to the list: an entry already shown (a repeat of the last message) is replaced, new
 * ones are appended; the oldest go beyond `keep`.
 */
export function mergeEntries(list: readonly LogEntry[], incoming: readonly LogEntry[], keep = KEEP): LogEntry[] {
  if (incoming.length === 0) return list as LogEntry[];
  const out = list.slice();
  const index = new Map(out.map((e, i) => [e.seq, i]));
  for (const e of incoming) {
    const at = index.get(e.seq);
    if (at === undefined) {
      index.set(e.seq, out.length);
      out.push(e);
    } else out[at] = e;
  }
  return out.length > keep ? out.slice(out.length - keep) : out;
}

/** Entries of the chosen levels whose message or origin contains `query` (any case). */
export function filterEntries(list: readonly LogEntry[], levels: LevelFilter, query: string): LogEntry[] {
  const q = query.trim().toLowerCase();
  return list.filter((e) => levels[e.level] && (!q || e.message.toLowerCase().includes(q) || e.target.toLowerCase().includes(q)));
}

export function countLevels(list: readonly LogEntry[]): Record<LogLevel, number> {
  const n: Record<LogLevel, number> = { error: 0, warn: 0, info: 0, debug: 0 };
  for (const e of list) n[e.level]++;
  return n;
}

/** Where an entry comes from: the window, a crash, or the program (Rust). */
export function sourceOf(target: string): 'ui' | 'panic' | 'app' {
  if (target === 'ui' || target.startsWith('ui:')) return 'ui';
  if (target === 'panic') return 'panic';
  return 'app';
}

/** Short origin: the last module of a Rust path ("studio_lib::commands::search" → "search"), the kind of a window entry. */
export function shortTarget(target: string): string {
  if (target.startsWith('ui:')) return target.slice(3);
  const parts = target.split('::');
  return parts[parts.length - 1] ?? target;
}

/**
 * The selection after a click on `seq`: alone, toggled (⌘/Ctrl) or a range from `anchor` within
 * the shown entries (⇧).
 */
export function clickSelection(
  selected: ReadonlySet<number>,
  shown: readonly LogEntry[],
  seq: number,
  anchor: number | null,
  mode: 'single' | 'toggle' | 'range',
): Set<number> {
  if (mode === 'toggle') {
    const next = new Set(selected);
    if (next.has(seq)) next.delete(seq);
    else next.add(seq);
    return next;
  }
  if (mode === 'range' && anchor !== null) {
    const a = shown.findIndex((e) => e.seq === anchor);
    const b = shown.findIndex((e) => e.seq === seq);
    if (a >= 0 && b >= 0) {
      const [from, to] = a < b ? [a, b] : [b, a];
      return new Set(shown.slice(from, to + 1).map((e) => e.seq));
    }
  }
  return selected.size === 1 && selected.has(seq) ? new Set() : new Set([seq]);
}
