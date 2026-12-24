/**
 * Saved state of the split view (ADR 0012 point 7): `params.split` of a reader panel holds the layout
 * tree and, per companion pane, its source, mode, coupling and — while decoupled — its own place. The
 * primary pane (`MAIN`) is the panel's reader itself; its state stays in the panel parameters as before.
 * Everything here is pure and JSON-safe; the minimum-size flip of `layoutRects` is never saved.
 */
import {
  MAX_PANES,
  PRESET_PANES,
  closePane,
  countPanes,
  equalize,
  moveSash,
  pane,
  paneIds,
  parentPath,
  parseLayout,
  preset,
  rotateSplit,
  splitPane,
  type LayoutNode,
  type PresetName,
  type SplitDir,
  type SplitPath,
} from '../../../core/split/layoutTree';

/** Id of the primary pane (the panel's own reader). */
export const MAIN = 'main';

export type PaneMode = 'read' | 'interlinear';

export interface PanePlace {
  book: number;
  chapter: number;
  /** Top verse (local number) when the pane was left. */
  verse?: number;
}

/** A companion pane. */
export interface PaneConfig {
  /** Bible edition or imported Bible module (version code), `cmt:<id>` (commentary) or `work:<id>` (work). */
  source: string;
  mode: PaneMode;
  /** Coupled; for a work pane "follow verse". */
  coupled: boolean;
  /** Own place of a decoupled pane (never a reading place, history entry or jump target). */
  place?: PanePlace;
  /** Own section of a work pane read freely (plan 1.0.0 PC4). */
  section?: number;
}

export interface SplitState {
  tree: LayoutNode;
  panes: Record<string, PaneConfig>;
}

function parsePlace(raw: unknown): PanePlace | undefined {
  if (raw == null || typeof raw !== 'object') return undefined;
  const o = raw as Record<string, unknown>;
  const ok = (n: unknown, min: number, max: number) => typeof n === 'number' && Number.isInteger(n) && n >= min && n <= max;
  if (!ok(o.book, 1, 999) || !ok(o.chapter, 1, 999)) return undefined;
  return { book: o.book as number, chapter: o.chapter as number, ...(ok(o.verse, 0, 999) ? { verse: o.verse as number } : {}) };
}

/**
 * The split state of panel parameters, checked; null when the panel shows one pane (absent, broken or a
 * single pane). Companion panes without a valid source are dropped from the tree.
 */
export function parseSplit(raw: unknown): SplitState | null {
  if (raw == null || typeof raw !== 'object') return null;
  const o = raw as Record<string, unknown>;
  let tree = parseLayout(o.tree);
  if (!tree || !paneIds(tree).includes(MAIN)) return null;
  const rawPanes = (o.panes && typeof o.panes === 'object' ? o.panes : {}) as Record<string, unknown>;
  const panes: Record<string, PaneConfig> = {};
  for (const id of paneIds(tree)) {
    if (id === MAIN) continue;
    // Own keys only, and only ids this view makes (`p2`, `p3`, …).
    const p = /^p\d{1,3}$/.test(id) && Object.hasOwn(rawPanes, id) ? (rawPanes[id] as Record<string, unknown> | undefined) : undefined;
    const source = p && typeof p === 'object' && typeof p.source === 'string' && p.source.length > 0 && p.source.length <= 64 ? p.source : null;
    if (!source) {
      tree = closePane(tree, id) ?? pane(MAIN);
      continue;
    }
    const place = parsePlace(p!.place);
    const sec = p!.section;
    const section = typeof sec === 'number' && Number.isInteger(sec) && sec > 0 && sec < 1e9 ? sec : undefined;
    panes[id] = { source, mode: p!.mode === 'interlinear' ? 'interlinear' : 'read', coupled: p!.coupled !== false, ...(place ? { place } : {}), ...(section ? { section } : {}) };
  }
  if (countPanes(tree) < 2) return null;
  return { tree, panes };
}

/** A fresh id for a new pane (`p2`, `p3`, …). */
export function newPaneId(state: SplitState | null): string {
  const used = new Set(state ? paneIds(state.tree) : [MAIN]);
  for (let n = 2; ; n += 1) if (!used.has(`p${n}`)) return `p${n}`;
}

/** Source of a new pane: the first of `candidates` not shown yet, else the first one. */
export function nextSource(state: SplitState | null, primary: string, candidates: readonly string[]): string {
  const shown = new Set([primary, ...Object.values(state?.panes ?? {}).map((p) => p.source)]);
  return candidates.find((c) => !shown.has(c)) ?? candidates[0] ?? primary;
}

/** Splits pane `target` (the primary when the panel shows one pane) with a new companion pane. */
export function addPane(state: SplitState | null, target: string, dir: SplitDir, source: string): SplitState | null {
  const tree = state?.tree ?? pane(MAIN);
  if (countPanes(tree) >= MAX_PANES) return state;
  const id = newPaneId(state);
  const next = splitPane(tree, target, dir, id);
  if (next === tree) return state;
  return { tree: next, panes: { ...(state?.panes ?? {}), [id]: { source, mode: 'read', coupled: true } } };
}

/** Removes a companion pane; null when only the primary is left (the panel shows one pane again). */
export function removePane(state: SplitState, id: string): SplitState | null {
  if (id === MAIN) return state;
  const tree = closePane(state.tree, id);
  if (!tree || countPanes(tree) < 2) return null;
  const panes = { ...state.panes };
  delete panes[id];
  return { tree, panes };
}

/**
 * A preset arrangement: the panes shown so far keep their order and settings; missing ones are added
 * with the sources `fill` hands out, surplus ones are closed.
 */
export function applyPreset(state: SplitState | null, name: PresetName, fill: (taken: readonly string[]) => string): SplitState {
  const want = PRESET_PANES[name];
  const ids = state ? paneIds(state.tree) : [MAIN];
  const panes: Record<string, PaneConfig> = {};
  const keep = [MAIN, ...ids.filter((id) => id !== MAIN)].slice(0, want);
  for (const id of keep) if (id !== MAIN && state?.panes[id]) panes[id] = state.panes[id]!;
  const used = new Set(ids);
  while (keep.length < want) {
    let n = 2;
    while (used.has(`p${n}`)) n += 1;
    const id = `p${n}`;
    used.add(id);
    panes[id] = { source: fill(Object.values(panes).map((p) => p.source)), mode: 'read', coupled: true };
    keep.push(id);
  }
  return { tree: preset(name, keep), panes };
}

export function setPane(state: SplitState, id: string, patch: Partial<PaneConfig>): SplitState {
  const cur = state.panes[id];
  if (!cur) return state;
  const next: PaneConfig = { ...cur, ...patch };
  if (patch.coupled === true || patch.source !== undefined) {
    delete next.place;
    if (patch.section === undefined) delete next.section;
  }
  return { ...state, panes: { ...state.panes, [id]: next } };
}

/** Couples every companion pane ("Synchronise all panes"); their own places are forgotten. */
export function coupleAll(state: SplitState): SplitState {
  const panes: Record<string, PaneConfig> = {};
  for (const [id, p] of Object.entries(state.panes)) {
    const next = { ...p, coupled: true };
    delete next.place;
    delete next.section;
    panes[id] = next;
  }
  return { ...state, panes };
}

/** Rotates the split that holds pane `id` (row ↔ column). */
export function rotateAround(state: SplitState, id: string): SplitState {
  const path = parentPath(state.tree, id);
  return path ? { ...state, tree: rotateSplit(state.tree, path) } : state;
}

/** Equal sizes for the split that holds pane `id`. */
export function equalizeAround(state: SplitState, id: string): SplitState {
  const path = parentPath(state.tree, id);
  return path ? { ...state, tree: equalize(state.tree, path) } : state;
}

/** Moves a sash by `delta` (a share of its split); `min` = the smallest share a pane may keep. */
export function resizeSash(state: SplitState, path: SplitPath, index: number, delta: number, min?: number): SplitState {
  const tree = moveSash(state.tree, path, index, delta, min);
  return tree === state.tree ? state : { ...state, tree };
}

export function equalizeSplit(state: SplitState, path: SplitPath): SplitState {
  return { ...state, tree: equalize(state.tree, path) };
}
