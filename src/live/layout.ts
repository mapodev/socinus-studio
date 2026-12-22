/**
 * Dock layout of the Live Studio window (1.0.0 package P, `docs/livestream/STUDIO.md` "Docks"): the
 * docks, the built-in layout presets as split trees, the dockview layout built from a tree, a saved
 * layout cleaned before it is restored, and the operator's saved layout (this computer's
 * `localStorage`, like the hotkeys). Pure: the dockview host is `ui/StudioLayout.tsx`, the dock
 * bodies are listed in `ui/docks.tsx`. A new panel becomes a dock with one id here (and its place in
 * the presets) and one entry in `ui/docks.tsx`.
 */
import type { SerializedDockview } from 'dockview-react';
import { sanitizeLayout } from '../app/session';

/** Every dock of the window, in the order of the "Docks" list. */
export const DOCK_IDS = [
  'program',
  'scenes',
  'layers',
  'sources',
  'filters',
  'mixer',
  'transitions',
  'controls',
  'stats',
  'verses',
  'content',
  'presenter',
  'devices',
  'formats',
  'destinations',
  'recording',
  'library',
  'templates',
  'hotkeys',
  'screen',
] as const;
export type DockId = (typeof DOCK_IDS)[number];

/** The dock with the preview and program views: always open, no tab, nothing tabbed into it. */
export const PROGRAM: DockId = 'program';

export function isDockId(v: unknown): v is DockId {
  return typeof v === 'string' && (DOCK_IDS as readonly string[]).includes(v);
}

/**
 * Where a dock goes when it is opened again or is new to a saved layout (a later version added it):
 * tabbed to the first of these that is open; with none open, a new group right of the program.
 */
export const DOCK_NEAR: Readonly<Record<DockId, readonly DockId[]>> = {
  program: [],
  scenes: ['layers', 'transitions'],
  layers: ['scenes', 'sources'],
  sources: ['filters', 'layers', 'scenes'],
  filters: ['sources', 'layers'],
  mixer: ['devices', 'controls'],
  transitions: ['controls', 'scenes'],
  controls: ['transitions', 'stats'],
  stats: ['hotkeys', 'library', 'controls'],
  verses: ['content', 'presenter'],
  content: ['verses', 'presenter'],
  presenter: ['content', 'verses'],
  devices: ['destinations', 'formats', 'mixer'],
  formats: ['destinations', 'recording'],
  destinations: ['formats', 'recording'],
  recording: ['destinations', 'formats'],
  library: ['templates', 'stats'],
  templates: ['library', 'stats'],
  hotkeys: ['stats', 'library'],
  screen: ['devices', 'destinations'],
};

/** The open dock a dock is tabbed to when it opens, or null (a new group right of the program). */
export function nearDock(id: DockId, open: ReadonlySet<string>): DockId | null {
  return DOCK_NEAR[id].find((d) => open.has(d)) ?? null;
}

// ---------------------------------------------------------------------------------------------
// Presets.

/** A group of tabbed docks (`active`: the one in front, else the first). */
export interface TabsNode {
  tabs: readonly DockId[];
  active?: DockId;
  /** Share of the parent's length (any positive unit; siblings are compared). */
  size: number;
}
/** Docks side by side across the parent's direction (a row inside a column and the other way round). */
export interface SplitNode {
  split: readonly LayoutNode[];
  size: number;
}
export type LayoutNode = TabsNode | SplitNode;
export interface LayoutTree {
  /** `row`: the top level runs left to right; `column`: top to bottom. */
  orientation: 'row' | 'column';
  children: readonly LayoutNode[];
}

export const PRESET_IDS = ['standard', 'teaching', 'production', 'compact'] as const;
export type PresetId = (typeof PRESET_IDS)[number];
export const DEFAULT_PRESET: PresetId = 'standard';

const tabs = (size: number, list: readonly DockId[], active?: DockId): TabsNode => (active ? { tabs: list, active, size } : { tabs: list, size });
const split = (size: number, children: readonly LayoutNode[]): SplitNode => ({ split: children, size });

/** Docks that are rarely touched during a show: tabbed behind the others in every preset. */
const SETUP: readonly DockId[] = ['destinations', 'formats', 'recording', 'devices', 'screen'];
const LIBRARY: readonly DockId[] = ['library', 'templates', 'hotkeys'];

/**
 * The built-in layouts. Each holds every dock exactly once (closing one is the operator's choice).
 * - standard: OBS's arrangement, the preview over scenes, layers, mixer, transitions and controls,
 *   properties and studio content on the right.
 * - teaching: Bible study and preaching, the verses, run sheet and presenter large on the right.
 * - production: studio mode with preview and program side by side across the whole width.
 * - compact: laptops, the preview with two tab groups.
 */
export const PRESETS: Readonly<Record<PresetId, LayoutTree>> = {
  standard: {
    orientation: 'row',
    children: [
      split(74, [
        tabs(60, [PROGRAM]),
        split(40, [tabs(22, ['scenes']), tabs(24, ['layers']), tabs(30, ['mixer']), split(24, [tabs(52, ['transitions']), tabs(48, ['controls'])])]),
      ]),
      split(26, [tabs(50, ['sources', 'filters', 'verses', 'content', 'presenter']), tabs(28, SETUP), tabs(22, ['stats', ...LIBRARY])]),
    ],
  },
  teaching: {
    orientation: 'row',
    children: [
      split(64, [tabs(64, [PROGRAM]), split(36, [tabs(30, ['scenes']), tabs(40, ['mixer']), split(30, [tabs(55, ['controls']), tabs(45, ['transitions'])])])]),
      split(36, [tabs(40, ['verses']), tabs(34, ['presenter', 'content']), tabs(26, ['layers', 'sources', 'filters', 'stats', ...SETUP, ...LIBRARY])]),
    ],
  },
  production: {
    orientation: 'column',
    children: [
      tabs(58, [PROGRAM]),
      split(42, [
        tabs(16, ['scenes']),
        tabs(16, ['layers', 'sources', 'filters']),
        tabs(26, ['mixer']),
        split(16, [tabs(50, ['transitions']), tabs(50, ['controls'])]),
        tabs(26, ['stats', 'verses', 'content', 'presenter', ...SETUP, ...LIBRARY]),
      ]),
    ],
  },
  compact: {
    orientation: 'row',
    children: [
      split(68, [tabs(66, [PROGRAM]), tabs(34, ['scenes', 'layers', 'mixer', 'transitions'])]),
      split(32, [tabs(34, ['controls', 'stats']), tabs(66, ['sources', 'filters', 'verses', 'content', 'presenter', ...SETUP, ...LIBRARY])]),
    ],
  },
};

/** Docks of a tree, in order (duplicates kept, for the checks). */
export function treeDocks(tree: LayoutTree): DockId[] {
  const out: DockId[] = [];
  const walk = (n: LayoutNode) => ('tabs' in n ? out.push(...n.tabs) : n.split.forEach(walk));
  tree.children.forEach(walk);
  return out;
}

/** A group of a tree as a rectangle in the unit square (the thumbnails of the presets). */
export interface TreeBox {
  x: number;
  y: number;
  w: number;
  h: number;
  docks: readonly DockId[];
}

/** The groups of a tree laid out in the unit square. */
export function treeBoxes(tree: LayoutTree): TreeBox[] {
  const out: TreeBox[] = [];
  const place = (list: readonly LayoutNode[], x: number, y: number, w: number, h: number, horizontal: boolean) => {
    const sum = list.reduce((a, c) => a + c.size, 0);
    let at = 0;
    for (const n of list) {
      const share = n.size / sum;
      const box = horizontal ? { x: x + w * at, y, w: w * share, h } : { x, y: y + h * at, w, h: h * share };
      at += share;
      if ('tabs' in n) out.push({ ...box, docks: n.tabs });
      else place(n.split, box.x, box.y, box.w, box.h, !horizontal);
    }
  };
  place(tree.children, 0, 0, 1, 1, tree.orientation === 'row');
  return out;
}

type GridNode = SerializedDockview['grid']['root'];
type Orientation = SerializedDockview['grid']['orientation'];
const HORIZONTAL = 'HORIZONTAL' as Orientation;
const VERTICAL = 'VERTICAL' as Orientation;

/** The nominal size a tree is laid out in; dockview scales it to the window proportionally. */
export const NOMINAL = { w: 1280, h: 780 } as const;

/**
 * The dockview layout of a tree, laid out in `size` (sizes are rounded; dockview scales them to its
 * container). Group ids are `g1`, `g2` …; the program's group is locked and has no tab.
 */
export function buildLayout(tree: LayoutTree, title: (id: DockId) => string, size: { w: number; h: number } = NOMINAL): SerializedDockview {
  const panels: SerializedDockview['panels'] = {};
  let groups = 0;
  let firstGroup: string | undefined;
  // `length`: this node's extent along its parent's direction; `across`: the other extent.
  const node = (n: LayoutNode, length: number, across: number, horizontal: boolean): GridNode => {
    if ('tabs' in n) {
      const id = `g${++groups}`;
      firstGroup ??= id;
      for (const dock of n.tabs) panels[dock] = { id: dock, contentComponent: dock, title: title(dock) };
      const program = n.tabs.includes(PROGRAM);
      const data = { views: [...n.tabs], activeView: n.active ?? n.tabs[0], id, ...(program ? { locked: true, hideHeader: true } : {}) };
      return { type: 'leaf', data, size: Math.round(length) } as GridNode;
    }
    // A split runs across its parent: its children divide `across`.
    return { type: 'branch', data: children(n.split, across, length, !horizontal), size: Math.round(length) } as GridNode;
  };
  const children = (list: readonly LayoutNode[], total: number, across: number, horizontal: boolean): GridNode[] => {
    const sum = list.reduce((a, c) => a + c.size, 0);
    return list.map((c) => node(c, (total * c.size) / sum, across, horizontal));
  };
  const horizontal = tree.orientation === 'row';
  const root = {
    type: 'branch',
    data: children(tree.children, horizontal ? size.w : size.h, horizontal ? size.h : size.w, horizontal),
    size: horizontal ? size.h : size.w,
  } as GridNode;
  return {
    grid: { root, width: size.w, height: size.h, orientation: horizontal ? HORIZONTAL : VERTICAL },
    panels,
    activeGroup: firstGroup,
  };
}

// ---------------------------------------------------------------------------------------------
// A saved layout made safe to restore.

interface LeafData {
  views: string[];
  activeView?: string;
  id: string;
  [key: string]: unknown;
}

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function leaves(node: GridNode, out: LeafData[] = []): LeafData[] {
  if (node.type === 'leaf') out.push(node.data as LeafData);
  else for (const c of node.data as GridNode[]) leaves(c, out);
  return out;
}

export interface CleanLayout {
  layout: SerializedDockview;
  /** Docks the saved layout did not know (added in a later version): opened near their neighbours. */
  added: DockId[];
}

/**
 * A saved layout made safe for `fromJSON`, or null (restore the default then): only known docks,
 * each once and under its own id; no popout windows (the picture never leaves this window); the
 * program present in the grid (not floating), alone in its group, locked and without a tab; not
 * maximized. `known`: the docks of the version that saved it (null: every dock of this version, so
 * a closed dock stays closed).
 */
export function cleanLayout(raw: unknown, known: readonly string[] | null): CleanLayout | null {
  if (!isObject(raw) || !isObject(raw.panels) || !isObject(raw.grid)) return null;
  // Panels under their own id only (a dock is one panel), without popouts.
  const panels: Record<string, unknown> = {};
  for (const [key, p] of Object.entries(raw.panels)) {
    if (isDockId(key) && isObject(p) && p.id === key && p.contentComponent === key) panels[key] = p;
  }
  const grid = { ...raw.grid };
  delete grid.maximizedNode;
  const layout = sanitizeLayout({ ...raw, grid, panels, popoutGroups: undefined }, new Set(DOCK_IDS));
  if (!layout) return null;
  delete layout.popoutGroups;
  const gridLeaves = leaves(layout.grid.root);
  const floating = (layout.floatingGroups ?? []).map((f) => f.data as LeafData);
  const seen = new Set<string>();
  for (const leaf of [...gridLeaves, ...floating]) {
    for (const v of leaf.views) {
      if (seen.has(v)) return null;
      seen.add(v);
    }
  }
  const programLeaf = gridLeaves.find((l) => l.views.includes(PROGRAM));
  if (!programLeaf || programLeaf.views.length !== 1) return null;
  programLeaf.locked = true;
  programLeaf.hideHeader = true;
  programLeaf.activeView = PROGRAM;
  const knownSet = new Set<string>(known ?? DOCK_IDS);
  const added = DOCK_IDS.filter((id) => !knownSet.has(id) && !seen.has(id));
  return { layout, added };
}

// ---------------------------------------------------------------------------------------------
// The operator's saved layout and window settings (this computer, the Live window's storage).

export const LAYOUT_KEY = 'sozzini.live.layout';
/** Larger stored values are ignored (a layout of every dock is a few kilobytes). */
const MAX_STORED = 256 * 1024;

/** `dark`: the studio's own dark scheme (default, PLAN §2.8); `app`: the scheme of the app. */
export type StudioAppearance = 'dark' | 'app';

export interface StudioLayoutPrefs {
  /** The dock layout as dockview saves it; null until the first change. */
  layout: unknown;
  /** The docks of the version that saved `layout`. */
  known: string[] | null;
  /** Docks cannot be dragged, closed or floated (OBS's "Lock docks"). */
  locked: boolean;
  appearance: StudioAppearance;
}

export const DEFAULT_PREFS: StudioLayoutPrefs = { layout: null, known: null, locked: false, appearance: 'dark' };

type KeyValue = Pick<Storage, 'getItem' | 'setItem'>;

function storage(): KeyValue | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}

export function readPrefs(store: KeyValue | null = storage()): StudioLayoutPrefs {
  try {
    const text = store?.getItem(LAYOUT_KEY);
    if (!text || text.length > MAX_STORED) return { ...DEFAULT_PREFS };
    const raw: unknown = JSON.parse(text);
    if (!isObject(raw)) return { ...DEFAULT_PREFS };
    return {
      layout: isObject(raw.layout) ? raw.layout : null,
      known: Array.isArray(raw.known) ? raw.known.filter((k): k is string => typeof k === 'string') : null,
      locked: raw.locked === true,
      appearance: raw.appearance === 'app' ? 'app' : 'dark',
    };
  } catch {
    return { ...DEFAULT_PREFS };
  }
}

/** Writes the prefs with `patch` applied (a full or private storage is ignored: the layout stays as it is). */
export function writePrefs(patch: Partial<StudioLayoutPrefs>, store: KeyValue | null = storage()): StudioLayoutPrefs {
  const next = { ...readPrefs(store), ...patch };
  try {
    const text = JSON.stringify({ v: 1, ...next });
    if (text.length <= MAX_STORED) store?.setItem(LAYOUT_KEY, text);
  } catch {
    // Storage full or unavailable: nothing to do, the window keeps its layout until it closes.
  }
  return next;
}
