/**
 * The reader's mark tools remember the last colour (`sozzini.markColor`) and the mark style
 * (`sozzini.markStyle`: the colour buttons highlight or underline), both synced preferences
 * (`shared.markColor`, `shared.markStyle`, sync spec §7.4). Writers go through `rememberMarkColor`
 * and `rememberMarkStyle`, so the preference bridge of this window hears the change (other windows
 * get the `storage` event).
 */
import type { MarkColor, MarkStyle } from '../../ipc/api';

export const MARK_COLOR_KEY = 'sozzini.markColor';
export const MARK_STYLE_KEY = 'sozzini.markStyle';
/** Fired in this window when the mark colour or style changes here. */
export const MARK_COLOR_EVENT = 'sozzini-mark-color';

const STYLES: readonly MarkStyle[] = ['fill', 'underline'];

export function rememberMarkColor(color: MarkColor): void {
  remember(MARK_COLOR_KEY, color);
}

export function rememberMarkStyle(style: MarkStyle): void {
  if (STYLES.includes(style)) remember(MARK_STYLE_KEY, style);
}

/** The mark style the colour buttons use (`fill` unless the user chose underline). */
export function markStyleNow(): MarkStyle {
  try {
    const s = localStorage.getItem(MARK_STYLE_KEY) as MarkStyle | null;
    return s && STYLES.includes(s) ? s : 'fill';
  } catch {
    return 'fill';
  }
}

function remember(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    return;
  }
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(MARK_COLOR_EVENT));
}
