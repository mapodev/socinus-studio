/**
 * Session restore (FEATURES B05): the workspace is saved on every layout or parameter change
 * and restored on start. Saved layouts may name panels that no longer exist (removed or renamed
 * panel kinds); `sanitizeLayout` drops them and every group left empty, so the rest still opens.
 * Link-group passages persist in their own store (`sozzini.links`).
 */
import type { SerializedDockview } from 'dockview-react';

type GridNode = SerializedDockview['grid']['root'];
interface LeafData {
  views: string[];
  activeView?: string;
  id: string;
  [key: string]: unknown;
}

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/**
 * Deepest grid node kept (the root is depth 0). Real layouts nest a few levels; a stored value
 * nested deeper is damaged, and walking it without a bound overflowed the stack (QA2 Live #1).
 */
export const MAX_GRID_DEPTH = 32;

/** Removes unknown views from a grid node; returns null if nothing is left (or it nests too deep). */
function cleanNode(node: GridNode, keep: (id: string) => boolean, depth = 0): GridNode | null {
  if (!isObject(node) || depth > MAX_GRID_DEPTH) return null;
  if (node.type === 'leaf') {
    const data = node.data as LeafData;
    if (!isObject(data) || !Array.isArray(data.views)) return null;
    const views = data.views.filter((v) => typeof v === 'string' && keep(v));
    if (views.length === 0) return null;
    const activeView = data.activeView && views.includes(data.activeView) ? data.activeView : views[0];
    return { ...node, data: { ...data, views, activeView } };
  }
  if (node.type === 'branch' && Array.isArray(node.data)) {
    const children = (node.data as GridNode[]).map((c) => cleanNode(c, keep, depth + 1)).filter((c): c is GridNode => c !== null);
    if (children.length === 0) return null;
    return { ...node, data: children };
  }
  return null;
}

function leafGroupIds(node: GridNode, out: Set<string>): Set<string> {
  if (node.type === 'leaf') out.add((node.data as LeafData).id);
  else for (const c of node.data as GridNode[]) leafGroupIds(c, out);
  return out;
}

/**
 * Keeps only panels whose component is in `known`; drops floating/popout groups that lose all
 * panels. Returns null when the layout is unusable or empty (caller falls back to a preset).
 */
export function sanitizeLayout(raw: unknown, known: ReadonlySet<string>): SerializedDockview | null {
  if (!isObject(raw) || !isObject(raw.grid) || !isObject(raw.panels)) return null;
  const layout = raw as unknown as SerializedDockview;
  const panels: SerializedDockview['panels'] = {};
  for (const [id, p] of Object.entries(layout.panels)) {
    if (isObject(p) && typeof p.contentComponent === 'string' && known.has(p.contentComponent)) panels[id] = p;
  }
  const keep = (id: string) => id in panels;
  const root = cleanNode(layout.grid.root, keep);
  if (!root) return null;
  // The root of a dockview grid is always a branch.
  const grid = { ...layout.grid, root: root.type === 'branch' ? root : { type: 'branch' as const, data: [root], size: root.size } };

  // A stored value may hold anything here (an older dockview, a damaged store): only arrays of objects count.
  const groupsOf = <G extends { data?: unknown }>(list: readonly G[] | undefined): G[] =>
    (Array.isArray(list) ? (list as readonly unknown[]) : [])
      .filter((f): f is G => isObject(f))
      .map((f): G | null => {
        const data = cleanNode({ type: 'leaf', data: f.data } as GridNode, keep);
        return data ? { ...f, data: data.data } : null;
      })
      .filter((f): f is G => f !== null);
  const floatingGroups = groupsOf(layout.floatingGroups);
  const popoutGroups = groupsOf(layout.popoutGroups);

  // Panels referenced by no group would be orphans; keep only those in a group.
  const inGroups = new Set<string>();
  const collect = (n: GridNode) => {
    if (n.type === 'leaf') for (const v of (n.data as LeafData).views) inGroups.add(v);
    else for (const c of n.data as GridNode[]) collect(c);
  };
  collect(grid.root);
  for (const f of [...floatingGroups, ...popoutGroups]) for (const v of (f.data as LeafData).views) inGroups.add(v);
  for (const id of Object.keys(panels)) if (!inGroups.has(id)) delete panels[id];
  if (Object.keys(panels).length === 0) return null;

  const groups = leafGroupIds(grid.root, new Set());
  for (const f of floatingGroups) groups.add((f.data as LeafData).id);
  const activeGroup = layout.activeGroup && groups.has(layout.activeGroup) ? layout.activeGroup : undefined;
  const out: SerializedDockview = { ...layout, grid, panels, activeGroup };
  if (Array.isArray(layout.floatingGroups)) out.floatingGroups = floatingGroups;
  else delete out.floatingGroups;
  if (Array.isArray(layout.popoutGroups)) out.popoutGroups = popoutGroups;
  else delete out.popoutGroups;
  return out;
}
