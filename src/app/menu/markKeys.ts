/**
 * Highlight shortcuts (Accordance "hotkeys per highlight style"): Alt+1–5 (macOS ⌃⌥1–5) highlight
 * the selected verses in the five colours, Alt+6 underlines them in the last colour, Alt+0 removes
 * their highlights. Plain data, shared by the menu model (Edit › Highlight), the reader and the
 * toolbar tooltips. On macOS ⌥digit types characters ([ ] ≠ on German keyboards) and a native menu
 * accelerator would take them from text fields, hence ⌃⌥ there.
 */
import type { MarkColor } from '../../ipc/api';

/** Keys of the five fill colours, in `MARK_COLORS` order. */
const keys = (d: number) => ({ mac: `ctrl+alt+${d}`, other: `alt+${d}` }) as const;
export const MARK_KEYS = [keys(1), keys(2), keys(3), keys(4), keys(5)] as const;
export const UNDERLINE_KEYS = keys(6);
export const CLEAR_MARK_KEYS = keys(0);

/** The keys of the current platform. */
export function platformKeys(k: { mac: string; other: string }, mac: boolean): string {
  return mac ? k.mac : k.other;
}

/** Menu ids of the fill colours, in `MARK_COLORS` order. */
export const MARK_COLOR_IDS = ['mark-yellow', 'mark-green', 'mark-teal', 'mark-blue', 'mark-violet'] as const;
export const MARK_UNDERLINE_ID = 'mark-underline';
export const MARK_CLEAR_ID = 'mark-clear';

export type MarkAction = { kind: 'fill'; color: MarkColor } | { kind: 'underline' } | { kind: 'clear' };

/** What a menu id of Edit › Highlight does; null for other ids. */
export function markActionOf(id: string): MarkAction | null {
  if (id === MARK_UNDERLINE_ID) return { kind: 'underline' };
  if (id === MARK_CLEAR_ID) return { kind: 'clear' };
  const i = (MARK_COLOR_IDS as readonly string[]).indexOf(id);
  return i >= 0 ? { kind: 'fill', color: MARK_COLOR_IDS[i]!.slice(5) as MarkColor } : null;
}
