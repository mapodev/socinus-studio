/** Shortcut hints of the highlight buttons (keys: `app/menu/markKeys.ts`). */
import { formatKeys, IS_MAC } from '../../app/actions';

export { MARK_KEYS, UNDERLINE_KEYS, CLEAR_MARK_KEYS } from '../../app/menu/markKeys';

type Keys = { mac: string; other: string } | undefined;

/** "Gelb markieren (⌃⌥1)" on macOS, "… (Alt+1)" elsewhere. */
export function withKeys(label: string, keys: Keys): string {
  return keys ? `${label} (${formatKeys(IS_MAC ? keys.mac : keys.other)})` : label;
}

/** `aria-keyshortcuts` value: "Control+Alt+1" / "Alt+1". */
export function ariaKeys(keys: Keys): string | undefined {
  if (!keys) return undefined;
  const names: Record<string, string> = { alt: 'Alt', ctrl: 'Control', mod: IS_MAC ? 'Meta' : 'Control', shift: 'Shift' };
  return (IS_MAC ? keys.mac : keys.other)
    .split('+')
    .map((k) => names[k] ?? k)
    .join('+');
}
