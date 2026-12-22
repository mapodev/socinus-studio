/**
 * Layout tree of the split view (ADR 0012 point 1): how the panes of one reader panel are arranged.
 * A node is a pane or a split with an orientation (`row` = side by side, `column` = stacked), its
 * children and their relative sizes (fractions summing to 1). Splits nest, so mixed grids are possible.
 * Pure and JSON-safe: the tree is saved in the panel parameters (`params.split.tree`).
 *
 * - Operations return new trees and keep them normal (`normalize`): no split with fewer than two
 *   children, no split directly inside a split of the same orientation (they merge), sizes that sum to 1.
 * - Splits are addressed by their path (child indexes from the root).
 * - `layoutRects` turns a tree into rectangles for a box. A split that cannot fit the minimum pane size
 *   in its orientation is laid out in the other one when that fits (a row too narrow is stacked, a
 *   column too short goes side by side). The flip is computed here, at render time, and never saved.
 */

export type SplitDir = 'row' | 'column';

export interface PaneNode {
  kind: 'pane';
  id: string;
}

export interface SplitNode {
  kind: 'split';
  dir: SplitDir;
  children: LayoutNode[];
  /** Relative sizes of the children (fractions, sum 1). */
  sizes: number[];
}

export type LayoutNode = PaneNode | SplitNode;

/** Path of a split: child indexes from the root (`[]` = the root). */
export type SplitPath = readonly number[];

/** Same limit as the aligned parallel mode (`MAX_PARALLEL`). */
export const MAX_PANES = 6;
/** Smallest fraction a child of a split keeps when a sash moves. */
export const MIN_FRACTION = 0.08;
/** Keyboard step of a sash. */
export const SASH_STEP = 0.05;

export type PresetName = 'row2' | 'row3' | 'column2' | 'grid4' | 'oneTwo';
export const PRESETS: readonly PresetName[] = ['row2', 'row3', 'column2', 'grid4', 'oneTwo'];
/** Number of panes of each preset. */
export const PRESET_PANES: Readonly<Record<PresetName, number>> = { row2: 2, row3: 3, column2: 2, grid4: 4, oneTwo: 3 };

export const pane = (id: string): PaneNode => ({ kind: 'pane', id });

export function split(dir: SplitDir, children: LayoutNode[], sizes?: number[]): SplitNode {
  return { kind: 'split', dir, children, sizes: sizes ?? children.map(() => 1 / children.length) };
}

export const otherDir = (dir: SplitDir): SplitDir => (dir === 'row' ? 'column' : 'row');

/** Pane ids in reading order (left to right, top to bottom). */
export function paneIds(node: LayoutNode): string[] {
  if (node.kind === 'pane') return [node.id];
  return node.children.flatMap(paneIds);
}

export function countPanes(node: LayoutNode): number {
  return node.kind === 'pane' ? 1 : node.children.reduce((n, c) => n + countPanes(c), 0);
}

function fractions(sizes: readonly number[], n: number): number[] {
  const raw = Array.from({ length: n }, (_, i) => {
    const s = sizes[i];
    return s != null && Number.isFinite(s) && s > 0 ? s : 0;
  });
  const sum = raw.reduce((a, b) => a + b, 0);
  if (!(sum > 0) || !Number.isFinite(sum) || raw.some((s) => s === 0)) return raw.map(() => 1 / n);
  return raw.map((s) => s / sum);
}

/**
 * Normal form: single-child splits collapse into their child, a child split of the same orientation
 * merges into its parent (its sizes scaled into the parent's share), sizes are fractions summing to 1.
 */
export function normalize(node: LayoutNode): LayoutNode {
  if (node.kind === 'pane') return node;
  const sizes = fractions(node.sizes, node.children.length);
  const children: LayoutNode[] = [];
  const out: number[] = [];
  node.children.forEach((c, i) => {
    const n = normalize(c);
    const share = sizes[i] ?? 0;
    if (n.kind === 'split' && n.dir === node.dir) {
      n.children.forEach((cc, j) => {
        children.push(cc);
        out.push(share * (n.sizes[j] ?? 0));
      });
    } else {
      children.push(n);
      out.push(share);
    }
  });
  if (children.length === 0) throw new Error('empty split');
  if (children.length === 1) return children[0]!;
  return { kind: 'split', dir: node.dir, children, sizes: fractions(out, children.length) };
}

/** Path of the split that holds pane `id` directly, or null (the pane is the root or absent). */
export function parentPath(node: LayoutNode, id: string, path: number[] = []): number[] | null {
  if (node.kind === 'pane') return null;
  for (let i = 0; i < node.children.length; i += 1) {
    const c = node.children[i]!;
    if (c.kind === 'pane' && c.id === id) return path;
    const found = parentPath(c, id, [...path, i]);
    if (found) return found;
  }
  return null;
}

/** The split at `path`, or null. */
export function splitAt(node: LayoutNode, path: SplitPath): SplitNode | null {
  let cur: LayoutNode = node;
  for (const i of path) {
    if (cur.kind !== 'split') return null;
    const next = cur.children[i];
    if (!next) return null;
    cur = next;
  }
  return cur.kind === 'split' ? cur : null;
}

/** Replaces the node at `path` by `fn(node)`. */
function updateAt(node: LayoutNode, path: SplitPath, fn: (n: LayoutNode) => LayoutNode): LayoutNode {
  if (path.length === 0) return fn(node);
  if (node.kind !== 'split') return node;
  const [head, ...rest] = path;
  return { ...node, children: node.children.map((c, i) => (i === head ? updateAt(c, rest, fn) : c)) };
}

/**
 * Splits pane `target` in `dir` and puts the new pane `newId` after it (or before it). Inside a split of
 * the same orientation the new pane becomes a sibling and the two share the target's size; otherwise the
 * pane is replaced by a new split of the two, half and half. Unchanged at `MAX_PANES` or for an unknown
 * target or a duplicate id.
 */
export function splitPane(root: LayoutNode, target: string, dir: SplitDir, newId: string, before = false): LayoutNode {
  const ids = paneIds(root);
  if (ids.length >= MAX_PANES || !ids.includes(target) || ids.includes(newId)) return root;
  const parent = parentPath(root, target);
  const parentNode = parent ? splitAt(root, parent) : null;
  if (parentNode && parentNode.dir === dir) {
    return normalize(
      updateAt(root, parent!, (n) => {
        const s = n as SplitNode;
        const at = s.children.findIndex((c) => c.kind === 'pane' && c.id === target);
        const half = (s.sizes[at] ?? 0) / 2;
        const children = [...s.children];
        const sizes = [...s.sizes];
        children.splice(before ? at : at + 1, 0, pane(newId));
        sizes.splice(at, 1, half, half);
        return { ...s, children, sizes };
      }),
    );
  }
  const replace = (n: LayoutNode): LayoutNode => {
    if (n.kind === 'pane') return n.id === target ? split(dir, before ? [pane(newId), n] : [n, pane(newId)]) : n;
    return { ...n, children: n.children.map(replace) };
  };
  return normalize(replace(root));
}

/** Removes pane `id`; its share goes to its neighbours. Null when it was the only pane. */
export function closePane(root: LayoutNode, id: string): LayoutNode | null {
  if (root.kind === 'pane') return root.id === id ? null : root;
  const drop = (n: LayoutNode): LayoutNode | null => {
    if (n.kind === 'pane') return n.id === id ? null : n;
    const children: LayoutNode[] = [];
    const sizes: number[] = [];
    n.children.forEach((c, i) => {
      const d = drop(c);
      if (d) {
        children.push(d);
        sizes.push(n.sizes[i] ?? 0);
      }
    });
    if (children.length === 0) return null;
    return { ...n, children, sizes };
  };
  const out = drop(root);
  return out ? normalize(out) : null;
}

/** Switches the split at `path` between row and column. */
export function rotateSplit(root: LayoutNode, path: SplitPath): LayoutNode {
  if (!splitAt(root, path)) return root;
  return normalize(updateAt(root, path, (n) => ({ ...(n as SplitNode), dir: otherDir((n as SplitNode).dir) })));
}

/** Equal sizes for the children of the split at `path`. */
export function equalize(root: LayoutNode, path: SplitPath): LayoutNode {
  if (!splitAt(root, path)) return root;
  return updateAt(root, path, (n) => {
    const s = n as SplitNode;
    return { ...s, sizes: s.children.map(() => 1 / s.children.length) };
  });
}

/**
 * Moves the sash between children `index` and `index + 1` of the split at `path` by `delta` (a fraction
 * of the split); each of the two keeps at least `min` (at most half of their sum).
 */
export function moveSash(root: LayoutNode, path: SplitPath, index: number, delta: number, min = MIN_FRACTION): LayoutNode {
  const s = splitAt(root, path);
  if (!s || index < 0 || index + 1 >= s.children.length || !Number.isFinite(delta)) return root;
  const a = s.sizes[index] ?? 0;
  const b = s.sizes[index + 1] ?? 0;
  // Two children too small for `min` each share what they have: the bounds never cross (a crossed
  // pair would send every drag to one end).
  const m = Math.min(min, (a + b) / 2);
  const lo = m - a;
  const hi = b - m;
  const d = Math.min(hi, Math.max(lo, delta));
  if (d === 0) return root;
  return updateAt(root, path, (n) => {
    const sizes = [...(n as SplitNode).sizes];
    sizes[index] = a + d;
    sizes[index + 1] = b - d;
    return { ...(n as SplitNode), sizes };
  });
}

/** A preset arrangement of the first `PRESET_PANES[name]` of `ids` (the caller supplies enough ids). */
export function preset(name: PresetName, ids: readonly string[]): LayoutNode {
  const p = ids.slice(0, PRESET_PANES[name]).map(pane);
  if (p.length === 0) throw new Error('preset without panes');
  if (p.length === 1) return p[0]!;
  switch (name) {
    case 'row2':
    case 'row3':
      return normalize(split('row', p));
    case 'column2':
      return normalize(split('column', p));
    case 'grid4':
      return normalize(p.length < 4 ? split('row', p) : split('column', [split('row', p.slice(0, 2)), split('row', p.slice(2, 4))]));
    case 'oneTwo':
      return normalize(p.length < 3 ? split('row', p) : split('row', [p[0]!, split('column', p.slice(1, 3))]));
  }
}

/**
 * A tree from saved parameters: checked and normalised. Unknown shapes, duplicate or empty ids and
 * more than `MAX_PANES` panes give null (the panel then shows one pane).
 */
export function parseLayout(raw: unknown): LayoutNode | null {
  const seen = new Set<string>();
  const walk = (x: unknown, depth: number): LayoutNode | null => {
    if (depth > 8 || x == null || typeof x !== 'object') return null;
    const o = x as Record<string, unknown>;
    if (o.kind === 'pane') {
      if (typeof o.id !== 'string' || !/^[A-Za-z0-9_-]{1,32}$/.test(o.id) || o.id === '__proto__' || seen.has(o.id)) return null;
      seen.add(o.id);
      return pane(o.id);
    }
    if (o.kind !== 'split' || (o.dir !== 'row' && o.dir !== 'column') || !Array.isArray(o.children) || o.children.length === 0) return null;
    const children: LayoutNode[] = [];
    for (const c of o.children) {
      const n = walk(c, depth + 1);
      if (!n) return null;
      children.push(n);
    }
    const sizes = Array.isArray(o.sizes) ? o.sizes.map((s) => (typeof s === 'number' ? s : 0)) : [];
    return { kind: 'split', dir: o.dir, children, sizes };
  };
  const tree = walk(raw, 0);
  if (!tree || seen.size > MAX_PANES) return null;
  try {
    return normalize(tree);
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------------------------
// Layout in a box

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface Size {
  w: number;
  h: number;
}

/** A sash between two children of a split, in box coordinates. */
export interface SashRect {
  path: number[];
  index: number;
  /** Orientation the split is drawn in (a row has vertical sashes). */
  dir: SplitDir;
  /** Orientation saved in the tree (differs when the split is flipped for lack of room). */
  savedDir: SplitDir;
  /** Position of the border along the split's axis (x for a row, y for a column). */
  at: number;
  /** Extent of the split across its axis. */
  from: number;
  to: number;
  /** Length of the split along its axis (to convert pixels into fractions). */
  length: number;
}

export interface Layout {
  panes: Map<string, Rect>;
  sashes: SashRect[];
}

/** Smallest box a node needs when every split keeps its orientation. */
export function minSize(node: LayoutNode, min: Size): Size {
  if (node.kind === 'pane') return min;
  const sizes = node.children.map((c) => minSize(c, min));
  return node.dir === 'row'
    ? { w: sizes.reduce((a, s) => a + s.w, 0), h: Math.max(...sizes.map((s) => s.h)) }
    : { w: Math.max(...sizes.map((s) => s.w)), h: sizes.reduce((a, s) => a + s.h, 0) };
}

/** Orientation a split is drawn in for a box: saved if it fits, else the other one if that fits. */
export function drawnDir(node: SplitNode, box: Size, min: Size): SplitDir {
  const fits = (d: SplitDir) => {
    const m = minSize({ ...node, dir: d }, min);
    return m.w <= box.w + 0.5 && m.h <= box.h + 0.5;
  };
  if (fits(node.dir)) return node.dir;
  const other = otherDir(node.dir);
  return fits(other) ? other : node.dir;
}

/** Rectangles of every pane and sash of `root` in `box` (whole pixels). */
export function layoutRects(root: LayoutNode, box: Rect, min: Size): Layout {
  const panes = new Map<string, Rect>();
  const sashes: SashRect[] = [];
  const place = (node: LayoutNode, r: Rect, path: number[]) => {
    if (node.kind === 'pane') {
      panes.set(node.id, r);
      return;
    }
    const dir = drawnDir(node, r, min);
    const row = dir === 'row';
    const length = row ? r.w : r.h;
    const start = row ? r.x : r.y;
    let acc = 0;
    let edge = start;
    node.children.forEach((c, i) => {
      acc += node.sizes[i] ?? 0;
      const next = i === node.children.length - 1 ? start + length : Math.round(start + acc * length);
      const cr: Rect = row ? { x: edge, y: r.y, w: next - edge, h: r.h } : { x: r.x, y: edge, w: r.w, h: next - edge };
      place(c, cr, [...path, i]);
      if (i < node.children.length - 1) {
        sashes.push({ path, index: i, dir, savedDir: node.dir, at: next, from: row ? r.y : r.x, to: row ? r.y + r.h : r.x + r.w, length });
      }
      edge = next;
    });
  };
  place(root, { x: Math.round(box.x), y: Math.round(box.y), w: Math.round(box.w), h: Math.round(box.h) }, []);
  return { panes, sashes };
}
