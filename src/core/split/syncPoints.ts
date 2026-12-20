/**
 * Anchor pairs of the split view (ADR 0012 point 5; port of Socinus Bible `reader/split/syncPoints.ts`):
 * which verses of two panes correspond. Pure, no React, no DOM; the coupler (`coupler.ts`) builds the
 * pairs once per pair of verse lists and computes offsets with them (`syncOffset.ts`).
 *
 * **Key per verse** (`syncKeyOf`): the first KJV canon id of the verse (`canonIds[0]` of `ReaderVerse`
 * and `MappedVerse`; the reader writes it as `data-canon`). Imported modules carry KJV canon ids through
 * their `verse_map`, so every source of Studio compares in one key space. Psalm titles are verse 0 in
 * the KJV numbering (`…000`) on both sides; editions that split one KJV verse into two give both the
 * same key.
 *
 * **Anchors** (`buildSyncPoints`): index pairs (a, b) with the same key in the two lists, for each key
 * the first verse of each side (Luther 3 John 14 and 15 both carry KJV 14: only Luther 14 is an anchor,
 * Luther 15 lies between anchors). Of these candidates the longest chain strictly increasing in both
 * indexes is kept (O(n log n)); pairs against the order (rearranged Septuagint chapters, a module's own
 * numbering, Romans 16:25–27 placed after 14:23) drop out and are counted in `dropped`. Verses without an
 * anchor are interpolated between their neighbouring anchors in `syncOffset.ts`.
 */

/** Key of a verse for synchronisation; null = this verse cannot be an anchor. */
export type SyncKey = number | null;

/** The key of a verse: its first canon id, or null when it has none. */
export function syncKeyOf(verse: { canonIds: readonly number[] }): SyncKey {
  const id = verse.canonIds[0];
  return id != null && Number.isFinite(id) ? id : null;
}

/**
 * Anchors of two lists: `a[k]` and `b[k]` are the indexes of the k-th anchor in list A and list B, both
 * strictly increasing.
 */
export interface SyncPoints {
  a: Int32Array;
  b: Int32Array;
  /** Pairs with the same key (first verse of each side per key) before the chain was taken. */
  candidates: number;
  /** Of these, pairs that fell out because they run against the order (`candidates − a.length`). */
  dropped: number;
}

/**
 * Anchors from the keys of two lists (see the head of this file). O(n log n) in the number of
 * candidates, O(n) memory. A key that appears more than once on a side counts with its first verse.
 */
export function buildSyncPoints(keysA: ArrayLike<SyncKey | undefined>, keysB: ArrayLike<SyncKey | undefined>): SyncPoints {
  const firstInB = new Map<number, number>();
  for (let j = 0; j < keysB.length; j += 1) {
    const key = keysB[j];
    if (key != null && !firstInB.has(key)) firstInB.set(key, j);
  }
  // Candidates in increasing order of a (A in reading order, each key once).
  const candA: number[] = [];
  const candB: number[] = [];
  const seenInA = new Set<number>();
  for (let i = 0; i < keysA.length; i += 1) {
    const key = keysA[i];
    if (key == null || seenInA.has(key)) continue;
    seenInA.add(key);
    const j = firstInB.get(key);
    if (j !== undefined) {
      candA.push(i);
      candB.push(j);
    }
  }
  const chain = longestIncreasingChain(candB);
  const a = new Int32Array(chain.length);
  const b = new Int32Array(chain.length);
  chain.forEach((candidate, k) => {
    a[k] = candA[candidate] ?? 0;
    b[k] = candB[candidate] ?? 0;
  });
  return { a, b, candidates: candA.length, dropped: candA.length - chain.length };
}

/**
 * Positions of the longest strictly increasing subsequence of `values` (patience sorting with
 * predecessors, O(n log n)). Among chains of equal length the result is deterministic.
 */
export function longestIncreasingChain(values: readonly number[]): number[] {
  const n = values.length;
  // tails[len] = position of the smallest end value of a chain of length len + 1.
  const tails = new Int32Array(n);
  const previous = new Int32Array(n);
  let length = 0;
  for (let i = 0; i < n; i += 1) {
    const value = values[i] ?? 0;
    // First length whose end value is ≥ value (strictly increasing: equal values replace).
    let low = 0;
    let high = length;
    while (low < high) {
      const middle = (low + high) >>> 1;
      if ((values[tails[middle] ?? 0] ?? 0) < value) low = middle + 1;
      else high = middle;
    }
    previous[i] = low > 0 ? (tails[low - 1] ?? -1) : -1;
    tails[low] = i;
    if (low === length) length += 1;
  }
  const chain = new Array<number>(length);
  let position = length > 0 ? (tails[length - 1] ?? -1) : -1;
  for (let k = length - 1; k >= 0; k -= 1) {
    chain[k] = position;
    position = previous[position] ?? -1;
  }
  return chain;
}

/** The number of the anchor at index `index` of side `side`, or −1 (binary search). */
export function syncPointAt(points: SyncPoints, side: 'a' | 'b', index: number): number {
  const indices = side === 'a' ? points.a : points.b;
  let low = 0;
  let high = indices.length - 1;
  while (low <= high) {
    const middle = (low + high) >>> 1;
    const value = indices[middle] ?? 0;
    if (value === index) return middle;
    if (value < index) low = middle + 1;
    else high = middle - 1;
  }
  return -1;
}
