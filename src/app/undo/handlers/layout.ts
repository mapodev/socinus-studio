/**
 * Undo of whole-layout steps of a window (V030-PLAN §6 U2): presets, saved layouts, Reset Layout,
 * Close All Panels and Merge All Windows keep a snapshot of the dock before and after (bounded),
 * scoped to the window's session. Saved layouts (shared by all windows) are app entries.
 */
import type { DockviewApi, SerializedDockview } from 'dockview-react';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { inTauri } from '../../../ipc/api';
import { currentLabel, emitToWindow, MERGE_INTO, windowsApi, type PanelTransfer } from '../../../ipc/windows';
import { listSaved, restoreLayout, type SavedLayout } from '../../layouts';
import { bumpMenuData } from '../../menu/dynamic';
import { afterDiscard, unsavedWork } from '../../unsaved';
import { getDockApi } from '../../workspaceApi';
import { recordUi, registerUndoHandler } from '../index';
import { knownPanels } from './known';
import { quietly } from './panels';

/** Largest snapshot pair kept in one entry (PLAN §6 U2: 256 KB). */
export const MAX_SNAPSHOT_BYTES = 256 * 1024;

interface Snapshot {
  layout: SerializedDockview | null;
}

/**
 * Puts a layout back. Quiet: an emptied secondary window closes without a new undo step. When
 * the layout cannot be restored, the current one stays (and the step fails).
 */
function applySnapshot(p: Snapshot): void {
  const api = getDockApi();
  if (!api) throw new Error('no dock');
  quietly(() => {
    if (!p.layout || Object.keys(p.layout.panels ?? {}).length === 0) {
      api.clear();
      return;
    }
    const previous = api.toJSON();
    if (restoreLayout(api, p.layout, knownPanels())) return;
    try {
      api.fromJSON(previous);
    } catch {
      // Nothing better to show than what restoreLayout left.
    }
    throw new Error('layout not restored');
  });
}

registerUndoHandler<Snapshot>('layout.snapshot', { undo: applySnapshot, redo: applySnapshot });

function fits(...values: unknown[]): boolean {
  try {
    return values.reduce<number>((n, v) => n + JSON.stringify(v).length, 0) <= MAX_SNAPSHOT_BYTES;
  } catch {
    return false;
  }
}

/**
 * Close All Panels as one step. A secondary window would close with its last panel anyway, so
 * it closes itself: that window close is the step, and undo reopens it with its layout.
 */
export async function closeAllRecorded(closeAll: () => void): Promise<void> {
  const api = getDockApi();
  if (!api) return;
  if (!inTauri() || currentLabel() === 'main') {
    replaceLayout('undo.panel.close-all', closeAll);
    return;
  }
  await windowsApi.saveLayout(api.toJSON()).catch(() => undefined);
  await getCurrentWindow().close();
}

/** Records the change of the dock since `before` (a group dragged elsewhere) as one step. */
export function recordLayoutSince(labelKey: string, before: SerializedDockview): void {
  const api = getDockApi();
  if (!api) return;
  const after = api.panels.length > 0 ? api.toJSON() : null;
  if (JSON.stringify(before) === JSON.stringify(after) || !fits(before, after)) return;
  recordUi({ type: 'layout.snapshot', labelKey, args: {}, scope: 'session', undo: { layout: before }, redo: { layout: after } });
}

/**
 * A step that replaces every panel of this window (Close All, Reset Layout, a preset, a saved
 * layout, a task): an editor holding unsaved changes (`unsaved.ts`) asks first, as closing its
 * panel alone does; on "keep" nothing changes. Undo would bring the panel back, not its edits.
 */
export function replaceLayout(labelKey: string, mutate: (api: DockviewApi) => void, args: Record<string, string | number> = {}): void {
  afterDiscard(unsavedWork(), 'closePanel', () => recordLayoutChange(labelKey, mutate, args));
}

/** Runs `mutate` on the dock and records the layout before/after as one step of this window. */
export function recordLayoutChange(labelKey: string, mutate: (api: DockviewApi) => void, args: Record<string, string | number> = {}): void {
  const api = getDockApi();
  if (!api) return;
  const before = api.toJSON();
  mutate(api);
  const after = api.panels.length > 0 ? api.toJSON() : null;
  if (JSON.stringify(before) === JSON.stringify(after) || !fits(before, after)) return;
  recordUi({ type: 'layout.snapshot', labelKey, args, scope: 'session', undo: { layout: before }, redo: { layout: after } });
}

// --- Saved layouts ---------------------------------------------------------------------------

const SAVED = 'sozzini.layouts';

interface SavedChange {
  name: string;
  layout: SavedLayout | null;
}

/** Sets (or removes) one saved layout, keeping the others and their order. */
export function putSaved(name: string, layout: SavedLayout | null): void {
  const list = listSaved();
  const i = list.findIndex((l) => l.name === name);
  if (layout && i >= 0) list[i] = layout;
  else if (layout) list.push(layout);
  else if (i >= 0) list.splice(i, 1);
  localStorage.setItem(SAVED, JSON.stringify(list));
  bumpMenuData();
}

const applySaved = (p: SavedChange) => putSaved(p.name, p.layout);
registerUndoHandler<SavedChange>('layout.saved', { undo: applySaved, redo: applySaved });

/**
 * Saves or deletes a named layout (`layout` null) as an undoable step (`labelKey`: e.g. an import).
 * Resolves to the id of that undo entry, or null when none was recorded (too large, or failed).
 */
export function changeSaved(name: string, layout: SavedLayout | null, labelKey?: string): Promise<number | null> {
  const before = listSaved().find((l) => l.name === name) ?? null;
  putSaved(name, layout);
  if (!fits(before, layout)) return Promise.resolve(null);
  return recordUi({
    type: 'layout.saved',
    labelKey: labelKey ?? (layout ? 'undo.layout.save' : 'undo.layout.delete'),
    args: { name },
    scope: 'app',
    undo: { name, layout: before },
    redo: { name, layout },
  });
}

interface SavedRename {
  from: string;
  to: string;
}

/** Renames a saved layout in place (its order kept); false when `from` is missing or `to` is taken. */
function renameIn(from: string, to: string): boolean {
  const list = listSaved();
  const i = list.findIndex((l) => l.name === from);
  if (i < 0 || (from !== to && list.some((l) => l.name === to))) return false;
  list[i] = { ...list[i]!, name: to };
  localStorage.setItem(SAVED, JSON.stringify(list));
  bumpMenuData();
  return true;
}

registerUndoHandler<SavedRename>('layout.renamed', {
  undo: (p) => {
    if (!renameIn(p.from, p.to)) throw new Error('layout not renamed');
  },
  redo: (p) => {
    if (!renameIn(p.from, p.to)) throw new Error('layout not renamed');
  },
});

/** Renames a saved layout (a template of the gallery) as an undoable step; false when not possible. */
export function renameSaved(from: string, to: string): boolean {
  if (from === to) return true;
  if (!renameIn(from, to)) return false;
  recordUi({ type: 'layout.renamed', labelKey: 'undo.layout.rename', args: { name: to }, scope: 'app', undo: { from: to, to: from }, redo: { from, to } });
  return true;
}

// --- Merge All Windows -----------------------------------------------------------------------

interface MergeUndo {
  layout: SerializedDockview;
  /** Panels per window they came from; undo gives each group a window again. */
  windows: PanelTransfer[][];
}

let merge: { before: SerializedDockview; expected: number; from: Map<string, PanelTransfer[]>; timer: number } | null = null;
/** Set while undo/redo merges or splits, so that step is not recorded again. */
let replaying = false;
/** The windows the last undo of a merge opened again (redo merges exactly these). */
let splitWindows: string[] = [];

function finishMerge(): void {
  if (!merge) return;
  const m = merge;
  merge = null;
  window.clearTimeout(m.timer);
  const windows = [...m.from.values()].filter((p) => p.length > 0);
  if (windows.length === 0 || replaying || !fits(m.before, windows)) {
    replaying = false;
    return;
  }
  const n = windows.reduce((s, w) => s + w.length, 0);
  recordUi({ type: 'window.merge', labelKey: 'undo.window.merge', args: { n }, scope: 'session', undo: { layout: m.before, windows }, redo: {} });
}

/** Merge All Windows started: `expected` windows will send their panels. */
export function trackMerge(before: SerializedDockview, expected: number): void {
  if (expected <= 0) {
    replaying = false;
    return;
  }
  merge = { before, expected, from: new Map(), timer: window.setTimeout(finishMerge, 4000) };
}

/** Panels arrived from window `from` (call for every receive). */
export function noteReceived(from: string, panels: PanelTransfer[]): void {
  if (!merge) return;
  merge.from.set(from, [...(merge.from.get(from) ?? []), ...panels]);
  if (merge.from.size >= merge.expected) finishMerge();
}

registerUndoHandler<MergeUndo>('window.merge', {
  undo: async (p) => {
    applySnapshot({ layout: p.layout });
    splitWindows = [];
    if (!inTauri()) return;
    for (const panels of p.windows) {
      const label = await windowsApi.open(panels).catch(() => null);
      if (label) splitWindows.push(label);
    }
  },
  redo: async () => {
    const api = getDockApi();
    if (!api || !inTauri()) return;
    // Only the windows the undo opened again; windows opened since stay as they are.
    const open = new Set((await windowsApi.list().catch(() => [])).map((w) => w.label));
    const windows = splitWindows.filter((l) => open.has(l));
    if (windows.length === 0) throw new Error('the merged windows are gone');
    splitWindows = [];
    replaying = true;
    try {
      trackMerge(api.toJSON(), windows.length);
      for (const w of windows) await emitToWindow(w, MERGE_INTO, currentLabel());
    } catch (e) {
      if (merge) window.clearTimeout(merge.timer);
      merge = null;
      replaying = false;
      throw e;
    }
  },
});
