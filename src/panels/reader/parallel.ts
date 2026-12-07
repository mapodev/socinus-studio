/**
 * Parallel mode: align verses of several versions into rows (like `ParallelRow` of the app).
 *
 * Two verses share a row when they share a canon ID, also transitively (`verse_map`, 1:n and n:1).
 * Rows are ordered by their smallest canon ID.
 */
export interface Aligned {
  canonIds: readonly number[];
}

export interface ParallelRow<V> {
  canonIds: number[];
  /** Per column the verses of this row (empty if the version lacks the passage). */
  cells: V[][];
}

export function alignParallel<V extends Aligned>(columns: readonly (readonly V[])[]): ParallelRow<V>[] {
  // Union-find over canon IDs.
  const parent = new Map<number, number>();
  const find = (x: number): number => {
    let root = x;
    while (parent.get(root) !== root) root = parent.get(root)!;
    let cur = x;
    while (cur !== root) {
      const next = parent.get(cur)!;
      parent.set(cur, root);
      cur = next;
    }
    return root;
  };
  const union = (a: number, b: number) => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent.set(Math.max(ra, rb), Math.min(ra, rb));
  };
  for (const col of columns) {
    for (const v of col) {
      for (const id of v.canonIds) if (!parent.has(id)) parent.set(id, id);
      for (let i = 1; i < v.canonIds.length; i += 1) union(v.canonIds[0]!, v.canonIds[i]!);
    }
  }

  const rows = new Map<number, ParallelRow<V>>();
  columns.forEach((col, ci) => {
    for (const v of col) {
      const first = v.canonIds[0];
      if (first === undefined) continue;
      const root = find(first);
      let row = rows.get(root);
      if (!row) {
        row = { canonIds: [], cells: columns.map(() => []) };
        rows.set(root, row);
      }
      row.cells[ci]!.push(v);
      for (const id of v.canonIds) if (!row.canonIds.includes(id)) row.canonIds.push(id);
    }
  });
  const out = [...rows.values()];
  for (const r of out) r.canonIds.sort((a, b) => a - b);
  return out.sort((a, b) => a.canonIds[0]! - b.canonIds[0]!);
}
