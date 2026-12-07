/** Suchverlauf, nur lokal (localStorage). */
const KEY = 'sozzini.search.history';
const MAX = 30;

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
  const next = [q, ...loadHistory().filter((h) => h !== q)].slice(0, MAX);
  localStorage.setItem(KEY, JSON.stringify(next));
  return next;
}

export function clearHistory(): void {
  localStorage.removeItem(KEY);
}
