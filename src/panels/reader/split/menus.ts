/**
 * Menus of the split view: the reader toolbar's split button and each pane's ⋯ menu. They are shown
 * natively (or as the HTML fallback) through `popupMenu`, like the reader's other menus, so they work
 * with the keyboard and screen readers.
 */
import type { MenuNode } from '../../../app/contextmenu/types';
import type { DiffChange } from '../diffMarks';
import { MAX_PANES, PRESETS, countPanes, parentPath, type PresetName } from '../../../core/split/layoutTree';
import { outsideCoupler } from './work';
import { MAIN, type SplitState } from './state';

export type SplitAction =
  | { kind: 'split'; pane: string; dir: 'row' | 'column' }
  | { kind: 'preset'; name: PresetName }
  | { kind: 'syncAll' }
  | { kind: 'syncThis'; pane: string }
  | { kind: 'rotate'; pane: string }
  | { kind: 'equal'; pane: string }
  | { kind: 'maximise'; pane: string | null }
  | { kind: 'mode'; pane: string; mode: 'read' | 'interlinear' }
  | { kind: 'close'; pane: string }
  | { kind: 'closeAll' }
  /** "Mark differences against …" (CW1b): runs on the reader's parameters, not the split state. */
  | { kind: 'diff'; change: DiffChange };

type T = (key: string, vars?: Record<string, string | number>) => string;

const item = (id: string, label: string, enabled = true, checked?: boolean): MenuNode => ({ type: 'item', id, label, enabled, ...(checked === undefined ? {} : { checked }) });
const sep: MenuNode = { type: 'separator' };

/** Entries of the reader toolbar's split button. */
export function splitButtonMenu(state: SplitState | null, t: T): { nodes: MenuNode[]; actions: Map<string, SplitAction> } {
  const actions = new Map<string, SplitAction>();
  const full = state != null && countPanes(state.tree) >= MAX_PANES;
  const nodes: MenuNode[] = [];
  const add = (id: string, label: string, a: SplitAction, enabled = true) => {
    actions.set(id, a);
    nodes.push(item(id, label, enabled));
  };
  add('split-right', t('split.splitRight'), { kind: 'split', pane: MAIN, dir: 'row' }, !full);
  add('split-down', t('split.splitDown'), { kind: 'split', pane: MAIN, dir: 'column' }, !full);
  nodes.push(sep);
  for (const p of PRESETS) add(`preset-${p}`, t(`split.preset.${p}`), { kind: 'preset', name: p });
  if (state) {
    nodes.push(sep);
    add('sync-all', t('split.syncAll'), { kind: 'syncAll' });
    add('close-all', t('split.closeAll'), { kind: 'closeAll' });
  }
  return { nodes, actions };
}

/** Entries of a pane's ⋯ menu (`diff`: the pane's "Mark differences" entries, `diffMenu`). */
export function paneMenu(state: SplitState, pane: string, maxed: string | null, t: T, diff?: { nodes: MenuNode[]; changes: Map<string, DiffChange> }): { nodes: MenuNode[]; actions: Map<string, SplitAction> } {
  const actions = new Map<string, SplitAction>();
  const nodes: MenuNode[] = [];
  const add = (id: string, label: string, a: SplitAction, enabled = true, checked?: boolean) => {
    actions.set(id, a);
    nodes.push(item(id, label, enabled, checked));
  };
  const full = countPanes(state.tree) >= MAX_PANES;
  const inSplit = parentPath(state.tree, pane) != null;
  const cfg = state.panes[pane];
  add('sync-all', t('split.syncAll'), { kind: 'syncAll' });
  if (cfg) add('sync-this', t('split.syncThis'), { kind: 'syncThis', pane });
  nodes.push(sep);
  add('split-right', t('split.splitRight'), { kind: 'split', pane, dir: 'row' }, !full && maxed == null);
  add('split-down', t('split.splitDown'), { kind: 'split', pane, dir: 'column' }, !full && maxed == null);
  add('rotate', t('split.rotate'), { kind: 'rotate', pane }, inSplit && maxed == null);
  add('equal', t('split.equal'), { kind: 'equal', pane }, inSplit && maxed == null);
  add('maximise', maxed === pane ? t('split.restore') : t('split.maximise'), { kind: 'maximise', pane: maxed === pane ? null : pane });
  // Commentary and work panes have no reading modes.
  if (cfg && !outsideCoupler(cfg.source)) {
    nodes.push(sep);
    add('mode-read', t('split.mode.read'), { kind: 'mode', pane, mode: 'read' }, true, cfg.mode === 'read');
    add('mode-interlinear', t('split.mode.interlinear'), { kind: 'mode', pane, mode: 'interlinear' }, true, cfg.mode === 'interlinear');
  }
  if (diff) {
    nodes.push(sep, ...diff.nodes);
    for (const [id, change] of diff.changes) actions.set(id, { kind: 'diff', change });
  }
  nodes.push(sep);
  if (cfg) add('close', t('split.closePane'), { kind: 'close', pane });
  add('close-all', t('split.closeAll'), { kind: 'closeAll' });
  return { nodes, actions };
}
