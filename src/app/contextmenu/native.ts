/**
 * Native context menu through Tauri (`@tauri-apps/api/menu`): looks and behaves like every other
 * menu of the system on macOS, Windows and Linux, including keyboard navigation and type-ahead.
 * Item ids start with `ctx.` so the app-menu event forwarding ignores them (`menu.rs::forward`).
 */
import { CheckMenuItem, Menu, MenuItem, PredefinedMenuItem, Submenu } from '@tauri-apps/api/menu';
import { LogicalPosition } from '@tauri-apps/api/dpi';
import { getCurrentWindow, type Theme } from '@tauri-apps/api/window';
import { isDarkScheme } from '../../theme/colors';
import { useSettings } from '../store';
import type { MenuNode } from './types';

export const NATIVE_ID_PREFIX = 'ctx.';

/** "mod+shift+c" → "CmdOrCtrl+Shift+C" (accelerator syntax of Tauri). */
export function nativeAccelerator(keys: string | undefined): string | undefined {
  if (!keys) return undefined;
  const parts = keys.split('+');
  const key = keys.endsWith('+') ? '+' : parts.pop()!;
  const mods = parts.filter(Boolean).map((m) => ({ mod: 'CmdOrCtrl', shift: 'Shift', alt: 'Alt', ctrl: 'Control' })[m] ?? m);
  const named: Record<string, string> = { arrowleft: 'Left', arrowright: 'Right', arrowup: 'Up', arrowdown: 'Down', enter: 'Enter', escape: 'Escape', delete: 'Delete', backspace: 'Backspace', ',': 'Comma', '.': 'Period', '/': 'Slash', '=': 'Equal', '-': 'Minus', '[': 'BracketLeft', ']': 'BracketRight' };
  return [...mods, named[key] ?? key.toUpperCase()].join('+');
}

/** Menu texts use "&" for mnemonics on Windows/Linux; a literal ampersand is doubled. */
export function nativeText(label: string): string {
  return label.replaceAll('&', '&&');
}

let seq = 0;
let previous: Menu | null = null;

type NativeItem = MenuItem | CheckMenuItem | Submenu | PredefinedMenuItem;

async function build(nodes: readonly MenuNode[], onRun: (node: Extract<MenuNode, { type: 'item' }>) => void): Promise<NativeItem[]> {
  return Promise.all(
    nodes.map(async (n): Promise<NativeItem> => {
      if (n.type === 'separator') return PredefinedMenuItem.new({ item: 'Separator' });
      seq += 1;
      const id = `${NATIVE_ID_PREFIX}${seq}`;
      if (n.children) return Submenu.new({ id, text: nativeText(n.label), enabled: n.enabled, items: await build(n.children, onRun) });
      const action = n.run ? () => onRun(n) : undefined;
      const accelerator = nativeAccelerator(n.accel);
      if (n.checked != null) return CheckMenuItem.new({ id, text: nativeText(n.label), enabled: n.enabled, checked: n.checked, accelerator, action });
      return MenuItem.new({ id, text: nativeText(n.label), enabled: n.enabled, accelerator, action });
    }),
  );
}

let windowTheme: Theme | null | undefined;

/** Native menus follow the window appearance: keep it in step with the app theme. */
async function syncWindowTheme(): Promise<void> {
  const { themeMode, scheme } = useSettings.getState();
  const want: Theme | null = themeMode === 'system' ? null : isDarkScheme(scheme) ? 'dark' : 'light';
  if (want === windowTheme) return;
  windowTheme = want;
  await getCurrentWindow()
    .setTheme(want)
    .catch(() => undefined);
}

/**
 * Shows the menu. `at` (client coordinates) is used for keyboard-opened menus; a mouse-opened menu
 * appears at the pointer. Resolves once the menu is shown (or closed, depending on the platform).
 */
export async function popupNative(nodes: readonly MenuNode[], onRun: (node: Extract<MenuNode, { type: 'item' }>) => void, at?: { x: number; y: number }): Promise<void> {
  await syncWindowTheme();
  const menu = await Menu.new({ items: await build(nodes, onRun) });
  // The menu of the previous popup is released now, not right after `popup` resolves: on some
  // platforms the click arrives after the promise.
  const old = previous;
  previous = menu;
  void old?.close().catch(() => undefined);
  const zoom = useSettings.getState().zoom || 1;
  await menu.popup(at ? new LogicalPosition(at.x * zoom, at.y * zoom) : undefined);
}
