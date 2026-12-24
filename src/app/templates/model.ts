/**
 * Workspace templates (PLAN-1.0.0 §4, PT2): the arrangement of a template as a small tree — splits
 * (`row` = side by side, `column` = stacked) with relative sizes, and groups of panels (the tabs of one
 * dock group) — and its conversion to and from dockview's serialised layout. The same tree draws a
 * template's preview (`Thumbnail.tsx`) and builds its workspace, so a preview shows what applying
 * builds. Pure and JSON-safe.
 */
import type { SerializedDockview } from 'dockview-react';

export type TemplateDir = 'row' | 'column';

export interface TemplatePanel {
  /** Panel kind (registry id). */
  component: string;
  /** Panel parameters (link group, edition, split view …). */
  params?: Record<string, unknown>;
}

export interface TemplateGroup {
  kind: 'group';
  panels: TemplatePanel[];
  /** Index of the tab in front (default 0). */
  active?: number;
}

export interface TemplateSplit {
  kind: 'split';
  dir: TemplateDir;
  children: TemplateNode[];
  /** Relative sizes of the children (fractions summing to 1). */
  sizes: number[];
}

export type TemplateNode = TemplateGroup | TemplateSplit;

export const panel = (component: string, params?: Record<string, unknown>): TemplatePanel => (params ? { component, params } : { component });
export const group = (panels: TemplatePanel[], active?: number): TemplateGroup => (active ? { kind: 'group', panels, active } : { kind: 'group', panels });
export const row = (children: TemplateNode[], sizes?: number[]): TemplateSplit => ({ kind: 'split', dir: 'row', children, sizes: sizes ?? children.map(() => 1 / children.length) });
export const column = (children: TemplateNode[], sizes?: number[]): TemplateSplit => ({ kind: 'split', dir: 'column', children, sizes: sizes ?? children.map(() => 1 / children.length) });

/** Fractions that sum to 1; anything not a positive finite number counts as an equal share. */
function fractions(sizes: readonly number[], n: number): number[] {
  const raw = Array.from({ length: n }, (_, i) => {
    const s = sizes[i];
    return typeof s === 'number' && Number.isFinite(s) && s > 0 ? s : NaN;
  });
  const valid = raw.filter((s) => !Number.isNaN(s));
  const fill = valid.length > 0 ? valid.reduce((a, b) => a + b, 0) / valid.length : 1;
  const all = raw.map((s) => (Number.isNaN(s) ? fill : s));
  const sum = all.reduce((a, b) => a + b, 0);
  return all.map((s) => s / sum);
}

/**
 * The tree in normal form: no empty group, no split with fewer than two children, no split directly
 * inside a split of the same direction (they merge, sizes multiplied), sizes that sum to 1, the front
 * tab inside its group. Null when nothing is left.
 */
export function normalizeTree(node: TemplateNode): TemplateNode | null {
  if (node.kind === 'group') {
    if (node.panels.length === 0) return null;
    const active = Number.isInteger(node.active) && node.active! > 0 && node.active! < node.panels.length ? node.active : undefined;
    return group(node.panels, active);
  }
  const sizes = fractions(node.sizes, node.children.length);
  const children: TemplateNode[] = [];
  const out: number[] = [];
  node.children.forEach((c, i) => {
    const n = normalizeTree(c);
    if (!n) return;
    if (n.kind === 'split' && n.dir === node.dir) {
      n.children.forEach((cc, j) => {
        children.push(cc);
        out.push(sizes[i]! * n.sizes[j]!);
      });
    } else {
      children.push(n);
      out.push(sizes[i]!);
    }
  });
  if (children.length === 0) return null;
  if (children.length === 1) return children[0]!;
  return { kind: 'split', dir: node.dir, children, sizes: fractions(out, children.length) };
}

/** Panels in reading order (left to right, top to bottom). */
export function templatePanels(node: TemplateNode): TemplatePanel[] {
  return node.kind === 'group' ? node.panels : node.children.flatMap(templatePanels);
}

/** Number of groups (dock cells) of a tree. */
export function countGroups(node: TemplateNode): number {
  return node.kind === 'group' ? 1 : node.children.reduce((n, c) => n + countGroups(c), 0);
}

// ---------------------------------------------------------------------------------------------
// Tree → dockview

type GridNode = SerializedDockview['grid']['root'];

export interface BuildOptions {
  /** Size of the dock the layout is built for (dockview scales it to the real size). */
  width: number;
  height: number;
  /** Makes panel and group ids unique for this build. */
  stamp: number;
  /** Tab title of a panel kind. */
  title: (component: string) => string;
  /** Index (reading order) of the panel that is active when the layout is ready (default 0). */
  focus?: number;
}

/** Integer lengths for `fractions` of `total`, the last one taking the rounding rest. */
function lengths(fr: readonly number[], total: number): number[] {
  const out = fr.map((f) => Math.max(1, Math.round(f * total)));
  out[out.length - 1] = Math.max(1, total - out.slice(0, -1).reduce((a, b) => a + b, 0));
  return out;
}

/**
 * The dockview layout of a tree (what `api.fromJSON` takes). Panel ids are `<kind>-t<n>-<stamp>`,
 * group ids `t<stamp>-g<n>`; every panel gets the parameters of the tree (copied) and its title.
 */
export function toSerialized(tree: TemplateNode, opts: BuildOptions): SerializedDockview {
  const root0 = normalizeTree(tree);
  if (!root0) throw new Error('empty template');
  const width = Math.max(200, Math.round(opts.width));
  const height = Math.max(150, Math.round(opts.height));
  const panels: SerializedDockview['panels'] = {};
  let nPanel = 0;
  let nGroup = 0;
  let focusGroup: string | undefined;
  const focus = opts.focus ?? 0;

  const leaf = (g: TemplateGroup, size: number): GridNode => {
    const id = `t${opts.stamp}-g${++nGroup}`;
    const views = g.panels.map((p) => {
      const n = nPanel++;
      const pid = `${p.component}-t${n}-${opts.stamp}`;
      panels[pid] = { id: pid, contentComponent: p.component, title: opts.title(p.component), params: structuredClone(p.params ?? {}) };
      if (n === focus) focusGroup = id;
      return pid;
    });
    return { type: 'leaf', size, data: { views, activeView: views[g.active ?? 0] ?? views[0]!, id } };
  };
  /** `size`: the node's length along its parent's axis; `w`/`h`: its box. */
  const emit = (node: TemplateNode, size: number, w: number, h: number): GridNode => {
    if (node.kind === 'group') return leaf(node, size);
    const along = node.dir === 'row' ? w : h;
    const ls = lengths(node.sizes, along);
    return {
      type: 'branch',
      size,
      data: node.children.map((c, i) => (node.dir === 'row' ? emit(c, ls[i]!, ls[i]!, h) : emit(c, ls[i]!, w, ls[i]!))),
    };
  };

  // The root of a dockview grid is a branch; its size is the length across its orientation.
  const rootSplit = root0.kind === 'split' ? root0 : { kind: 'split' as const, dir: 'row' as const, children: [root0], sizes: [1] };
  const along = rootSplit.dir === 'row' ? width : height;
  const ls = lengths(rootSplit.sizes, along);
  const root: GridNode = {
    type: 'branch',
    size: rootSplit.dir === 'row' ? height : width,
    data: rootSplit.children.map((c, i) => (rootSplit.dir === 'row' ? emit(c, ls[i]!, ls[i]!, height) : emit(c, ls[i]!, width, ls[i]!))),
  };
  return {
    grid: { root, width, height, orientation: (rootSplit.dir === 'row' ? 'HORIZONTAL' : 'VERTICAL') as SerializedDockview['grid']['orientation'] },
    panels,
    activeGroup: focusGroup ?? `t${opts.stamp}-g1`,
  };
}

// ---------------------------------------------------------------------------------------------
// dockview → tree

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/**
 * The tree of a saved dockview layout (for its preview and its export): the grid only (floating and
 * pop-out groups are not part of an arrangement), panels with their kind and parameters. Views the
 * layout does not describe are left out; null when no panel is left.
 */
export function fromSerialized(raw: unknown): TemplateNode | null {
  if (!isObject(raw) || !isObject(raw.grid) || !isObject(raw.panels)) return null;
  const panels = raw.panels;
  const horizontal = raw.grid.orientation !== 'VERTICAL';
  const walk = (node: unknown, dir: TemplateDir, depth: number): TemplateNode | null => {
    if (!isObject(node) || depth > 12) return null;
    if (node.type === 'leaf') {
      const data = node.data;
      if (!isObject(data) || !Array.isArray(data.views)) return null;
      const list: TemplatePanel[] = [];
      let active = 0;
      for (const v of data.views) {
        const p = typeof v === 'string' && Object.hasOwn(panels, v) ? panels[v] : null;
        if (!isObject(p) || typeof p.contentComponent !== 'string') continue;
        if (v === data.activeView) active = list.length;
        list.push(panel(p.contentComponent, isObject(p.params) ? { ...p.params } : undefined));
      }
      return list.length > 0 ? group(list, active) : null;
    }
    if (node.type !== 'branch' || !Array.isArray(node.data)) return null;
    const children: TemplateNode[] = [];
    const sizes: number[] = [];
    for (const c of node.data) {
      const n = walk(c, dir === 'row' ? 'column' : 'row', depth + 1);
      if (!n) continue;
      children.push(n);
      sizes.push(isObject(c) && typeof c.size === 'number' ? c.size : 0);
    }
    return normalizeTree({ kind: 'split', dir, children, sizes });
  };
  return walk(raw.grid.root, horizontal ? 'row' : 'column', 0);
}

// ---------------------------------------------------------------------------------------------
// Boxes of a preview

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** The box of each group of a tree inside `box`, `gap` apart (reading order). */
export function groupBoxes(tree: TemplateNode, box: Box, gap: number): { group: TemplateGroup; box: Box }[] {
  if (tree.kind === 'group') return [{ group: tree, box }];
  const n = tree.children.length;
  const fr = fractions(tree.sizes, n);
  const along = (tree.dir === 'row' ? box.w : box.h) - gap * (n - 1);
  const out: { group: TemplateGroup; box: Box }[] = [];
  let at = tree.dir === 'row' ? box.x : box.y;
  tree.children.forEach((c, i) => {
    const len = along * fr[i]!;
    const b = tree.dir === 'row' ? { x: at, y: box.y, w: len, h: box.h } : { x: box.x, y: at, w: box.w, h: len };
    out.push(...groupBoxes(c, b, gap));
    at += len + gap;
  });
  return out;
}
