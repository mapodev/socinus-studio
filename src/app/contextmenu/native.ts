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

type NativeItem = MenuItem | CheckMenuItem | Submenu | PredefinedMenuItem;

/**
 * The resources of the last popup. Every `*.new` call holds its own Rust resource (and the item
 * its action channel); closing only the menu would keep all items, their channels and the JS
 * callbacks alive for the rest of the session. They are released together.
 */
let previous: { menu: Menu; items: NativeItem[] } | null = null;

/** One entry of a popup as it was handed to Tauri: its text, state and the action its click runs. */
export type NativeEntry = 'separator' | { text: string; enabled: boolean; checked?: boolean; action?: () => void; items?: NativeEntry[] };

/**
 * Release tests (QA builds, `src/app/qa/bridge.ts`): with `capture` set, a popup is built with all its
 * Tauri resources as usual but not shown (a native menu would block the window); `capture` gets the
 * entries with the very actions handed to Tauri, so a flow can click them.
 */
export const nativeMenuQa: { capture: ((entries: NativeEntry[]) => void) | null } = { capture: null };

/** Builds the native items of `nodes`; every item made, nested ones too, is pushed to `made`. */
async function build(nodes: readonly MenuNode[], onRun: (node: Extract<MenuNode, { type: 'item' }>) => void, made: NativeItem[], entries: NativeEntry[]): Promise<NativeItem[]> {
  const one = async (n: MenuNode, i: number): Promise<NativeItem> => {
    if (n.type === 'separator') {
      entries[i] = 'separator';
      return PredefinedMenuItem.new({ item: 'Separator' });
    }
    seq += 1;
    const id = `${NATIVE_ID_PREFIX}${seq}`;
    const text = nativeText(n.label);
    if (n.children) {
      const items: NativeEntry[] = [];
      entries[i] = { text, enabled: n.enabled, items };
      return Submenu.new({ id, text, enabled: n.enabled, items: await build(n.children, onRun, made, items) });
    }
    // Every entry reports its click, as the HTML menu does: menus built from ready-made nodes (split
    // view, differences) handle their entries in `onRun` and give them no `run` of their own.
    const action = () => onRun(n);
    const accelerator = nativeAccelerator(n.accel);
    entries[i] = { text, enabled: n.enabled, ...(n.checked != null ? { checked: n.checked } : {}), action };
    if (n.checked != null) return CheckMenuItem.new({ id, text, enabled: n.enabled, checked: n.checked, accelerator, action });
    return MenuItem.new({ id, text, enabled: n.enabled, accelerator, action });
  };
  return Promise.all(
    nodes.map(async (n, i) => {
      const item = await one(n, i);
      made.push(item);
      return item;
    }),
  );
}

function release(popup: { menu: Menu; items: NativeItem[] }): void {
  for (const r of [popup.menu, ...popup.items]) void r.close().catch(() => undefined);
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
  const items: NativeItem[] = [];
  const entries: NativeEntry[] = [];
  let menu: Menu;
  try {
    menu = await Menu.new({ items: await build(nodes, onRun, items, entries) });
  } catch (e) {
    for (const it of items) void it.close().catch(() => undefined);
    throw e;
  }
  // The previous popup is released now, not right after `popup` resolves: on some platforms the
  // click arrives after the promise.
  const old = previous;
  previous = { menu, items };
  if (old) release(old);
  if (nativeMenuQa.capture) {
    nativeMenuQa.capture(entries);
    return;
  }
  const zoom = useSettings.getState().zoom || 1;
  await menu.popup(at ? new LogicalPosition(at.x * zoom, at.y * zoom) : undefined);
}
