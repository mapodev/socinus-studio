/**
 * App actions of the split view (plan 1.0.0 PC3): View › Split View, the one box and the keys
 * (⌥⌘\ / Ctrl+Alt+\ split right, ⇧⌥⌘\ / Ctrl+Alt+Shift+\ split down, ⌥⌘] ⌥⌘[ / F6 ⇧F6 cycle the
 * panes, ⌥⌘L / Ctrl+Alt+L couple or decouple the active pane; set in the menu model). Registered as menu actions without a handler
 * of their own (`menuActions.ts`); the active reader panel runs them on its split view
 * (`useSplitHost`), on the pane that has the focus or was touched last (the active pane).
 */
import { PRESETS, type PresetName } from '../../../core/split/layoutTree';
import type { SplitAction } from './menus';
import { MAIN, type SplitState } from './state';

export const SPLIT_ACTION_IDS = [
  'split-right',
  'split-down',
  ...PRESETS.map((p) => `split-preset-${p}` as const),
  'split-next-pane',
  'split-prev-pane',
  'split-toggle-coupling',
  'split-sync-all',
  'split-maximise',
  'split-rotate',
  'split-close-pane',
  'split-close-all',
] as const;

export type SplitActionId = (typeof SPLIT_ACTION_IDS)[number];

export const isSplitAction = (id: string): id is SplitActionId => (SPLIT_ACTION_IDS as readonly string[]).includes(id);

/** What an action does: a change of the saved state, or a command of the open split view. */
export type SplitCommand =
  | { kind: 'state'; action: SplitAction }
  | { kind: 'toggleCoupled'; pane: string }
  | { kind: 'cycle'; delta: 1 | -1 }
  | { kind: 'maximise'; pane: string };

/**
 * The command of an action for the active pane (`MAIN` when the split view is closed or the main
 * pane is active); null when it does not apply (e.g. "Close pane" on the main pane).
 */
export function splitCommand(id: SplitActionId, state: SplitState | null, active: string | null): SplitCommand | null {
  const pane = state && active && (active === MAIN || state.panes[active]) ? active : MAIN;
  if (id.startsWith('split-preset-')) return { kind: 'state', action: { kind: 'preset', name: id.slice('split-preset-'.length) as PresetName } };
  switch (id) {
    case 'split-right':
      return { kind: 'state', action: { kind: 'split', pane, dir: 'row' } };
    case 'split-down':
      return { kind: 'state', action: { kind: 'split', pane, dir: 'column' } };
    default:
      if (!state) return null;
  }
  switch (id) {
    case 'split-next-pane':
      return { kind: 'cycle', delta: 1 };
    case 'split-prev-pane':
      return { kind: 'cycle', delta: -1 };
    case 'split-toggle-coupling':
      return pane === MAIN ? null : { kind: 'toggleCoupled', pane };
    case 'split-sync-all':
      return { kind: 'state', action: { kind: 'syncAll' } };
    case 'split-maximise':
      return { kind: 'maximise', pane };
    case 'split-rotate':
      return { kind: 'state', action: { kind: 'rotate', pane } };
    case 'split-close-pane':
      return pane === MAIN ? null : { kind: 'state', action: { kind: 'close', pane } };
    case 'split-close-all':
      return { kind: 'state', action: { kind: 'closeAll' } };
    default:
      return null;
  }
}

/** The pane `delta` steps from `current` in reading order (the layout tree's order), wrapping around. */
export function cyclePane(order: readonly string[], current: string | null, delta: 1 | -1): string | null {
  if (order.length === 0) return null;
  const i = current ? order.indexOf(current) : -1;
  if (i < 0) return delta > 0 ? order[0]! : order[order.length - 1]!;
  return order[(i + delta + order.length) % order.length]!;
}
