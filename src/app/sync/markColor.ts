/**
 * The last fill colour of the reader's mark tools (`sozzini.markColor`), a synced preference
 * (`shared.markColor`, sync spec §7.4). Writers go through `rememberMarkColor`, so the preference
 * bridge of this window hears the change (other windows get the `storage` event).
 */
import type { MarkColor } from '../../ipc/api';

export const MARK_COLOR_KEY = 'sozzini.markColor';
/** Fired in this window when the mark colour changes here. */
export const MARK_COLOR_EVENT = 'sozzini-mark-color';

export function rememberMarkColor(color: MarkColor): void {
  try {
    localStorage.setItem(MARK_COLOR_KEY, color);
  } catch {
    return;
  }
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(MARK_COLOR_EVENT));
}
