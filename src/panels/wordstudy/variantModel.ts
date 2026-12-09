/** Pure helpers of the translation-variant views. */

/** Related words a chart may include (Rust `chart::MAX_WITH`). */
export const MAX_WITH = 8;

/** Splits a text at the marked UTF-16 ranges (overlapping or unsorted ranges are merged). */
export function markedParts(text: string, marks: readonly (readonly [number, number])[]): { text: string; mark: boolean }[] {
  const ranges = marks
    .map(([a, b]) => [Math.max(0, Math.min(a, text.length)), Math.max(0, Math.min(b, text.length))] as [number, number])
    .filter(([a, b]) => b > a)
    .sort((x, y) => x[0] - y[0]);
  const merged: [number, number][] = [];
  for (const r of ranges) {
    const last = merged[merged.length - 1];
    if (last && r[0] <= last[1]) last[1] = Math.max(last[1], r[1]);
    else merged.push([r[0], r[1]]);
  }
  const out: { text: string; mark: boolean }[] = [];
  let pos = 0;
  for (const [a, b] of merged) {
    if (a > pos) out.push({ text: text.slice(pos, a), mark: false });
    out.push({ text: text.slice(a, b), mark: true });
    pos = b;
  }
  if (pos < text.length || out.length === 0) out.push({ text: text.slice(pos), mark: false });
  return out;
}

/** Related words included in the translation chart: toggles one, at most `max`, in list order. */
export function toggleIncluded(included: readonly number[], n: number, max = MAX_WITH): number[] {
  if (included.includes(n)) return included.filter((x) => x !== n);
  return included.length >= max ? [...included] : [...included, n];
}
