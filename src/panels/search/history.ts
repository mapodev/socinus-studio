/** Suchverlauf, nur lokal (localStorage). A search also names the window's session. */
import { useEffect, useState } from 'react';
import { noteSessionSearch } from '../../app/sessions/sessions';

const KEY = 'sozzini.search.history';
const MAX = 30;
/** Window event after the history changed outside a search box (undo of "Clear"). */
const CHANGED = 'sozzini:search-history';

export function loadHistory(): string[] {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? '[]') as unknown;
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string').slice(0, MAX) : [];
  } catch {
    return [];
  }
}

export function pushHistory(entry: string): string[] {
  const q = entry.trim();
  if (q.length < 2) return loadHistory();
  noteSessionSearch(q);
  const next = [q, ...loadHistory().filter((h) => h !== q)].slice(0, MAX);
  localStorage.setItem(KEY, JSON.stringify(next));
  return next;
}

export function clearHistory(): void {
  localStorage.removeItem(KEY);
  window.dispatchEvent(new Event(CHANGED));
}

/** Puts a whole history back (undo of "Clear"). */
export function setHistory(entries: readonly string[]): void {
  localStorage.setItem(KEY, JSON.stringify(entries.slice(0, MAX)));
  window.dispatchEvent(new Event(CHANGED));
}

/** The history as state of a search box; follows clears and their undo. */
export function useSearchHistory(): [string[], (h: string[]) => void] {
  const [history, set] = useState(loadHistory);
  useEffect(() => {
    const reload = () => set(loadHistory());
    window.addEventListener(CHANGED, reload);
    return () => window.removeEventListener(CHANGED, reload);
  }, []);
  return [history, set];
}
