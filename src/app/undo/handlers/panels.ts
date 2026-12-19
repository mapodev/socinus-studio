/**
 * Undo of closing and moving panels (V030-PLAN §6 U2). A closed panel is kept as its transfer
 * (kind, title, parameters with passage and link group, scroll) plus where it sat: its group and
 * tab index, or — when the group went with it — a neighbouring group and the side it was on.
 * Recorded at the action level (tab ×, ⌘W, tab menu, moves); `onDidRemovePanel` also fires on
 * layout changes and window closes, so it is never used for recording.
 */
import type { DockviewApi, DockviewGroupPanel, IDockviewPanel, SerializedDockview } from 'dockview-react';
import { emitToWindow, PANEL_ADOPTED, windowsApi, type PanelTransfer } from '../../../ipc/windows';
import { inTauri } from '../../../ipc/api';
import { getDockApi } from '../../workspaceApi';
import { addTransfers, panelTransfer } from '../../windows/transfer';
import { recordUi, registerUndoHandler } from '../index';
import { knownPanels } from './known';
import { confirmDiscard, unsavedWork } from '../../unsaved';

export type Side = 'left' | 'right' | 'above' | 'below';

/** Where a panel sat: in `group` at `index`, or next to `near` on `side`. */
export interface PanelPlace {
  group?: string;
  index?: number;
  near?: { group: string; side: Side };
}

export interface PanelSnapshot {
  panel: PanelTransfer;
  place: PanelPlace;
}

type GridNode = SerializedDockview['grid']['root'];

function leaves(node: GridNode): string[] {
  if (node.type === 'leaf') return [(node.data as { id: string }).id];
  return (node.data as GridNode[]).flatMap(leaves);
}

/**
 * The group next to `groupId` in a serialized grid and the side `groupId` is on, seen from it
 * ("right" = it was right of the neighbour). Null when it is the only group.
 */
export function neighbourOf(grid: SerializedDockview['grid'], groupId: string): { group: string; side: Side } | null {
  const visit = (node: GridNode, horizontal: boolean): { group: string; side: Side } | null => {
    if (node.type !== 'branch') return null;
    const kids = node.data as GridNode[];
    const i = kids.findIndex((k) => k.type === 'leaf' && (k.data as { id: string }).id === groupId);
    if (i >= 0) {
      if (kids.length < 2) return null;
      const before = i > 0;
      const sibling = kids[before ? i - 1 : i + 1]!;
      const ids = leaves(sibling);
      const group = before ? ids[ids.length - 1]! : ids[0]!;
      const side: Side = horizontal ? (before ? 'right' : 'left') : before ? 'below' : 'above';
      return { group, side };
    }
    for (const k of kids) {
      const found = visit(k, !horizontal);
      if (found) return found;
    }
    return null;
  };
  return visit(grid.root, grid.orientation === 'HORIZONTAL');
}

/** The panel and its place, taken right before it closes. */
export function snapshotPanel(api: DockviewApi, panel: IDockviewPanel): PanelSnapshot {
  const group = panel.group;
  const place: PanelPlace = {};
  if (group && group.panels.length > 1) {
    place.group = group.id;
    place.index = Math.max(0, group.panels.findIndex((p) => p.id === panel.id));
  } else if (group) {
    try {
      place.near = neighbourOf(api.toJSON().grid, group.id) ?? undefined;
    } catch {
      // No grid (floating group): the panel comes back next to the active one.
    }
  }
  return { panel: panelTransfer(panel), place };
}

/** Ids that restored panels got because their own id was taken meanwhile (snapshot id → id). */
const restoredAs = new Map<string, string>();

/** The id the panel of a snapshot has in this window now. */
export function currentId(snapshotId: string): string {
  return restoredAs.get(snapshotId) ?? snapshotId;
}

function samePanel(panel: IDockviewPanel, t: PanelTransfer): boolean {
  return panel.api.component === t.component && JSON.stringify(panel.params ?? {}) === JSON.stringify(t.params);
}

/**
 * Puts a snapshot back in its place (or as near as the layout still allows). A different panel
 * that took the id meanwhile (e.g. a preset's `reader-main`) stays; the snapshot comes back with
 * a fresh id. Returns the id of the restored panel, or null.
 */
export function restorePanel(api: DockviewApi, snap: PanelSnapshot): string | null {
  const existing = api.getPanel(snap.panel.id);
  if (existing && samePanel(existing, snap.panel)) {
    existing.api.setActive();
    restoredAs.delete(snap.panel.id);
    return existing.id;
  }
  const { place } = snap;
  const group = place.group ? api.getGroup(place.group) : undefined;
  const near = place.near ? api.getGroup(place.near.group) : undefined;
  let ids: string[];
  if (group) {
    ids = addTransfers(api, [snap.panel], knownPanels(), { group: group as DockviewGroupPanel, position: 'center', index: place.index });
  } else if (near && place.near) {
    const position = ({ left: 'left', right: 'right', above: 'top', below: 'bottom' } as const)[place.near.side];
    ids = addTransfers(api, [snap.panel], knownPanels(), { group: near as DockviewGroupPanel, position });
  } else ids = addTransfers(api, [snap.panel], knownPanels());
  const id = ids[0] ?? null;
  if (id && id !== snap.panel.id) restoredAs.set(snap.panel.id, id);
  else restoredAs.delete(snap.panel.id);
  return id;
}

function closeById(id: string): void {
  getDockApi()?.getPanel(currentId(id))?.api.close();
}

registerUndoHandler<PanelSnapshot>('panel.close', {
  undo: (p) => {
    const api = getDockApi();
    if (!api || !restorePanel(api, p)) throw new Error('panel not restored');
  },
  redo: (p) => closeById(p.panel.id),
});

/** Closes a panel (default: the active one) as an undoable step. */
export function closePanel(panel?: IDockviewPanel | null): void {
  const api = getDockApi();
  const p = panel ?? api?.activePanel;
  if (!api || !p) return;
  // An editor without autosave (quiz builder) holds unsaved changes: ask first (`unsaved.ts`).
  const work = unsavedWork(p.id);
  if (work.length > 0) {
    void confirmDiscard(work, 'closePanel').then((ok) => {
      if (ok && api.panels.includes(p)) closeNow(api, p);
    });
    return;
  }
  closeNow(api, p);
}

function closeNow(api: DockviewApi, p: IDockviewPanel): void {
  const snap = snapshotPanel(api, p);
  p.api.close();
  noteClosed(snap);
  recordUi({ type: 'panel.close', labelKey: 'undo.panel.close', args: { title: p.title ?? '' }, scope: 'session', undo: snap, redo: snap });
}

// --- Reopening closed panels (tab strip menu "Reopen Closed Tab") ------------------------------

/** Panels the user closed in this window, the last closed at the end. */
const closed: PanelSnapshot[] = [];
const MAX_CLOSED = 20;

/** Remembers a panel the user closed (taken right before it closed). */
export function noteClosed(snap: PanelSnapshot): void {
  closed.push(snap);
  if (closed.length > MAX_CLOSED) closed.shift();
}

export function hasClosedPanel(): boolean {
  return closed.length > 0;
}

/** Reopens the panel closed last where it sat (or as near as the layout allows); its id or null. */
export function reopenClosedPanel(api: DockviewApi): string | null {
  const snap = closed.pop();
  return snap ? restorePanel(api, snap) : null;
}

/**
 * The × of dockview's built-in tabs closes through `closePanel` (undoable): a capture listener
 * runs first and prevents the tab's own close (dockview skips clicks whose default is prevented).
 */
export function captureTabClose(api: DockviewApi, root: Document | HTMLElement = document): () => void {
  const onClick = (e: Event) => {
    const action = (e.target as Element | null)?.closest?.('.dv-default-tab-action');
    if (!action) return;
    const panel = api.panels.find((p) => p.view.tab.element.contains(action));
    if (!panel) return;
    e.preventDefault();
    closePanel(panel);
  };
  root.addEventListener('click', onClick, true);
  return () => root.removeEventListener('click', onClick, true);
}

// --- Moving to another window ------------------------------------------------------------------

/** Undo of a move: back into this window; redo: out again (to the same window if it still exists). */
export interface PanelMove extends PanelSnapshot {
  /** The window it went to. */
  target: string;
  /** Its id there (the target gives a fresh id when the id is taken). */
  targetId: string;
}

let quietRemovals = 0;

/**
 * Runs `fn`, which removes panels without that being a window close the user could undo (moving
 * out, merging, undo/redo of layouts): an emptied secondary window then closes quietly. Dockview
 * reports removals synchronously, so the flag is exact.
 */
export function quietly<T>(fn: () => T): T {
  quietRemovals += 1;
  try {
    return fn();
  } finally {
    quietRemovals -= 1;
  }
}

/** Is a panel being removed inside `quietly`? (Read in `onDidRemovePanel`.) */
export function removingQuietly(): boolean {
  return quietRemovals > 0;
}

/** Where a moved panel is now, after redo moved it again (snapshot id → target and id). */
const movedTo = new Map<string, { target: string; targetId: string }>();

/** Waiting moves: `<window>\n<id sent>` → resolve with the id the window gave the panel. */
const placements = new Map<string, (id: string | null) => void>();

/**
 * Resolves with the id window `target` gives the panel sent as `id` (it answers with
 * `PANELS_PLACED`), or null when it does not answer in time. Call before sending.
 */
export function awaitPlacement(target: string, id: string, ms = 4000): Promise<string | null> {
  const key = `${target}\n${id}`;
  placements.get(key)?.(null);
  return new Promise((resolve) => {
    const timer = window.setTimeout(() => {
      placements.delete(key);
      resolve(null);
    }, ms);
    placements.set(key, (placed) => {
      window.clearTimeout(timer);
      placements.delete(key);
      resolve(placed);
    });
  });
}

/** Window `by` placed panels (`[sent id, its id there]`). */
export function notePlaced(by: string, placed: readonly (readonly [string, string])[]): void {
  for (const [sent, id] of placed) placements.get(`${by}\n${sent}`)?.(id);
}

registerUndoHandler<PanelMove>('panel.move', {
  undo: async (p) => {
    const api = getDockApi();
    if (!api || !restorePanel(api, p)) throw new Error('panel not restored');
    // The other window gives up its copy (by the id it has there) and closes quietly if empty.
    const where = movedTo.get(p.panel.id) ?? { target: p.target, targetId: p.targetId };
    movedTo.delete(p.panel.id);
    if (inTauri()) await emitToWindow(where.target, PANEL_ADOPTED, where.targetId).catch(() => undefined);
  },
  redo: async (p) => {
    const api = getDockApi();
    const panel = api?.getPanel(currentId(p.panel.id));
    if (!api || !panel || !inTauri()) return;
    const transfer = panelTransfer(panel);
    const open = (await windowsApi.list().catch(() => [])).some((w) => w.label === p.target);
    let where: { target: string; targetId: string } | null;
    if (open) {
      const placed = awaitPlacement(p.target, transfer.id);
      await windowsApi.sendPanels(p.target, [transfer]);
      const targetId = await placed;
      where = targetId ? { target: p.target, targetId } : null;
    } else {
      // A new window starts empty, so the panel keeps its id there.
      where = { target: await windowsApi.open([transfer]), targetId: transfer.id };
    }
    // No answer: the panel stays here (a copy there loses nothing; closing it here could).
    if (!where) throw new Error('the other window did not take the panel');
    quietly(() => panel.api.close());
    movedTo.set(p.panel.id, where);
  },
});

/** Records a finished move of `snap` to window `target`, where it has the id `targetId`. */
export function recordMove(snap: PanelSnapshot, target: string, targetId: string): void {
  const move: PanelMove = { ...snap, target, targetId };
  recordUi({ type: 'panel.move', labelKey: 'undo.panel.move', args: { title: snap.panel.title ?? '' }, scope: 'session', undo: move, redo: move });
}

// --- Moving within the window (tab drags) -------------------------------------------------------

/**
 * Where a panel sits for a move inside the window: its group and tab index, and — when it is the
 * group's only panel, so the group goes once the panel leaves — the neighbour and side to build
 * the group again.
 */
export interface DockPlace {
  group: string;
  index: number;
  near?: { group: string; side: Side };
}

/** Undo of a tab dragged inside the window: back to `from`; redo: to `to`. */
export interface PanelRelocate {
  id: string;
  from: DockPlace;
  to: DockPlace;
}

/** Groups built again by undo/redo of a move (old id → id now), so later steps still find them. */
const groupAs = new Map<string, string>();

function groupNow(api: DockviewApi, id: string): string {
  // A group with that id exists (again, e.g. after a layout undo): it is the one.
  if (api.getGroup(id)) return id;
  let g = id;
  for (let i = 0; i < 8 && groupAs.has(g); i++) g = groupAs.get(g)!;
  return g;
}

/** The place of a panel now (null when it has no group). */
export function placeOf(api: DockviewApi, panel: IDockviewPanel): DockPlace | null {
  const group = panel.group;
  if (!group) return null;
  const place: DockPlace = { group: group.id, index: Math.max(0, group.panels.findIndex((p) => p.id === panel.id)) };
  if (group.panels.length === 1) {
    try {
      place.near = neighbourOf(api.toJSON().grid, group.id) ?? undefined;
    } catch {
      // Floating group: no neighbour in the grid.
    }
  }
  return place;
}

const SIDE_POSITION = { left: 'left', right: 'right', above: 'top', below: 'bottom' } as const;

/** Moves panel `id` to `place` (its group, or a new group beside the neighbour when it is gone). */
export function moveToPlace(api: DockviewApi, id: string, place: DockPlace): void {
  const panel = api.getPanel(currentId(id));
  if (!panel) throw new Error('panel gone');
  const group = api.getGroup(groupNow(api, place.group));
  if (group) {
    if (panel.group === group && group.panels.length === 1) return;
    panel.api.moveTo({ group: group as DockviewGroupPanel, position: 'center', index: place.index });
    return;
  }
  const near = place.near ? api.getGroup(groupNow(api, place.near.group)) : undefined;
  if (!near || !place.near) throw new Error('place gone');
  panel.api.moveTo({ group: near as DockviewGroupPanel, position: SIDE_POSITION[place.near.side] });
  if (panel.group && panel.group.id !== place.group) groupAs.set(place.group, panel.group.id);
}

registerUndoHandler<PanelRelocate>('panel.relocate', {
  undo: (p) => {
    const api = getDockApi();
    if (!api) throw new Error('no dock');
    moveToPlace(api, p.id, p.from);
  },
  redo: (p) => {
    const api = getDockApi();
    if (!api) throw new Error('no dock');
    moveToPlace(api, p.id, p.to);
  },
});

/** Records a tab drag inside the window (nothing when the panel ended where it was). */
export function recordRelocate(id: string, title: string, from: DockPlace, to: DockPlace): void {
  if (from.group === to.group && from.index === to.index) return;
  const move: PanelRelocate = { id, from, to };
  recordUi({ type: 'panel.relocate', labelKey: 'undo.panel.move', args: { title }, scope: 'session', undo: move, redo: move });
}

// --- Link group of a panel ----------------------------------------------------------------------

interface GroupChange {
  id: string;
  group: string | null;
}

function setGroup(p: GroupChange): void {
  const panel = getDockApi()?.getPanel(p.id);
  if (!panel) throw new Error('panel gone');
  panel.api.updateParameters({ ...(panel.params ?? {}), group: p.group });
}

registerUndoHandler<GroupChange>('panel.group', { undo: setGroup, redo: setGroup });

/** Records that the panel `id` moved from link group `from` to `to` (panel header chips). */
export function recordGroupChange(id: string, title: string, from: string | null, to: string | null): void {
  if (from === to) return;
  recordUi({
    type: 'panel.group',
    labelKey: to ? 'undo.panel.group' : 'undo.panel.ungroup',
    args: { title, group: to ?? '' },
    scope: 'session',
    undo: { id, group: from },
    redo: { id, group: to },
  });
}
