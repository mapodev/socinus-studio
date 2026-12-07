/**
 * Hotkeys of the quick lookup in the global-shortcut format of the Rust side
 * ("Alt+Space", "Control+Shift+KeyL"): recording from a key press and display (⌥Space / Ctrl+Alt+Space).
 * Whether a hotkey may be used (reserved by the system, needs a modifier) is decided in Rust
 * (`quick::check_hotkey`); this module only builds and shows the strings.
 */
type KeyLike = Pick<KeyboardEvent, 'code' | 'metaKey' | 'ctrlKey' | 'altKey' | 'shiftKey'>;

const MODIFIER_CODES = new Set(['MetaLeft', 'MetaRight', 'ControlLeft', 'ControlRight', 'AltLeft', 'AltRight', 'ShiftLeft', 'ShiftRight', 'CapsLock', 'Fn', 'OSLeft', 'OSRight']);

/** Key codes the shortcut library knows (letters, digits, F-keys, space, punctuation, arrows …). */
function supportedCode(code: string): boolean {
  return (
    /^Key[A-Z]$/.test(code) ||
    /^Digit\d$/.test(code) ||
    /^F([1-9]|1\d|20)$/.test(code) ||
    /^(Space|Enter|Tab|Backspace|Delete|Escape|Home|End|PageUp|PageDown|Insert|ArrowUp|ArrowDown|ArrowLeft|ArrowRight)$/.test(code) ||
    /^(Backquote|Backslash|BracketLeft|BracketRight|Comma|Equal|Minus|Period|Quote|Semicolon|Slash)$/.test(code) ||
    /^Numpad\d$/.test(code)
  );
}

/**
 * The accelerator for a key press, or null while only modifiers are held or for keys the
 * shortcut library cannot register. Escape alone is never a hotkey (it cancels the recording).
 */
export function shortcutFromEvent(e: KeyLike): string | null {
  if (MODIFIER_CODES.has(e.code) || !supportedCode(e.code)) return null;
  const mods: string[] = [];
  if (e.metaKey) mods.push('Super');
  if (e.ctrlKey) mods.push('Control');
  if (e.altKey) mods.push('Alt');
  if (e.shiftKey) mods.push('Shift');
  if (e.code === 'Escape' && mods.length === 0) return null;
  return [...mods, e.code].join('+');
}

const MAC_SYMBOLS: Record<string, string> = { Control: '⌃', Alt: '⌥', Shift: '⇧', Super: '⌘' };
const MAC_ORDER = ['Control', 'Alt', 'Shift', 'Super'];
const PC_NAMES: Record<string, string> = { Control: 'Ctrl', Alt: 'Alt', Shift: 'Shift', Super: 'Win' };
const PC_ORDER = ['Control', 'Alt', 'Shift', 'Super'];
const KEY_NAMES: Record<string, string> = {
  Space: 'Space', Enter: '↩', Tab: '⇥', Backspace: '⌫', Delete: '⌦', Escape: 'Esc',
  ArrowUp: '↑', ArrowDown: '↓', ArrowLeft: '←', ArrowRight: '→', PageUp: 'PgUp', PageDown: 'PgDn',
  Backquote: '`', Backslash: '\\', BracketLeft: '[', BracketRight: ']', Comma: ',', Equal: '=', Minus: '-',
  Period: '.', Quote: "'", Semicolon: ';', Slash: '/',
};

function keyName(code: string): string {
  if (/^Key[A-Z]$/.test(code)) return code.slice(3);
  if (/^Digit\d$/.test(code)) return code.slice(5);
  if (/^Numpad\d$/.test(code)) return `Num${code.slice(6)}`;
  return KEY_NAMES[code] ?? code;
}

/** Human form of an accelerator: "⌥Space" on macOS, "Ctrl+Alt+Space" elsewhere. */
export function formatShortcut(accel: string, mac: boolean): string {
  const parts = accel.split('+').map((p) => p.trim()).filter(Boolean);
  if (parts.length === 0) return '';
  const key = parts[parts.length - 1]!;
  const mods = new Set<string>(
    parts.slice(0, -1).map((m) => {
      const u = m.toLowerCase();
      if (u === 'ctrl' || u === 'control') return 'Control';
      if (u === 'option' || u === 'alt') return 'Alt';
      if (u === 'cmd' || u === 'command' || u === 'super' || u === 'meta') return 'Super';
      if (u === 'commandorcontrol' || u === 'cmdorctrl') return mac ? 'Super' : 'Control';
      return 'Shift';
    }),
  );
  if (mac) return MAC_ORDER.filter((m) => mods.has(m)).map((m) => MAC_SYMBOLS[m]).join('') + keyName(key);
  return [...PC_ORDER.filter((m) => mods.has(m)).map((m) => PC_NAMES[m]!), keyName(key)].join('+');
}
