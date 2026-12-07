/**
 * Keyboard and pointer navigation of the in-app menu bar (Windows/Linux), as a pure state machine
 * so it can be tested without a DOM. Conventions of Windows menus: Alt or F10 focuses the bar,
 * Alt+letter opens a menu by its mnemonic, arrows move (Right opens a submenu or the next menu),
 * Enter/Space run, Esc steps back one level, a letter jumps to the next entry starting with it.
 */
import type { RItem, RMenu, RNode, RSub } from './state';

export interface NavState {
  /** `bar`: a top-level title is highlighted, nothing open; `open`: a menu is open. */
  mode: 'closed' | 'bar' | 'open';
  /** Index of the highlighted or open top-level menu. */
  top: number;
  /** Highlighted entry per open level: [0] in the menu, [1] in its open submenu, … (-1 = none). */
  path: number[];
}

export const CLOSED: NavState = { mode: 'closed', top: 0, path: [] };

export interface NavResult {
  state: NavState;
  /** Entry to run (the caller closes the menu and restores focus first). */
  run?: RItem;
  /** The key was used by the menu bar. */
  handled: boolean;
}

/** Entries of a level: 0 = the open menu, n = the submenu highlighted at level n−1. */
export function levelItems(menus: readonly RMenu[], s: NavState, level: number): RNode[] {
  let items: RNode[] = menus[s.top]?.items ?? [];
  for (let i = 0; i < level; i++) {
    const n = items[s.path[i] ?? -1];
    if (!n || n.kind !== 'submenu') return [];
    items = n.items;
  }
  return items;
}

const selectable = (n: RNode | undefined): n is RItem | RSub => !!n && n.kind !== 'sep' && n.enabled;

function step(items: RNode[], from: number, dir: 1 | -1): number {
  const n = items.length;
  for (let k = 1; k <= n; k++) {
    const i = (((from + dir * k) % n) + n) % n;
    if (selectable(items[i])) return i;
  }
  return -1;
}

const first = (items: RNode[]) => step(items, -1, 1);
const last = (items: RNode[]) => step(items, items.length, -1);

/** Opens top-level menu `top` with its first entry highlighted (or none, for the pointer). */
export function openMenu(menus: readonly RMenu[], top: number, highlight = true): NavState {
  const s: NavState = { mode: 'open', top, path: [-1] };
  return highlight ? { ...s, path: [first(levelItems(menus, s, 0))] } : s;
}

function setDeepest(s: NavState, index: number): NavState {
  return { ...s, path: [...s.path.slice(0, -1), index] };
}

function label(n: RNode): string {
  return n.kind === 'sep' ? '' : n.label.toLowerCase();
}

/** Handles a key in the current state. `key` is `KeyboardEvent.key`. */
export function navKey(menus: readonly RMenu[], s: NavState, key: string): NavResult {
  const count = menus.length;
  if (count === 0) return { state: CLOSED, handled: false };
  const k = key.length === 1 ? key.toLowerCase() : key;

  if (s.mode === 'bar') {
    switch (k) {
      case 'ArrowLeft':
        return { state: { ...s, top: (s.top - 1 + count) % count }, handled: true };
      case 'ArrowRight':
        return { state: { ...s, top: (s.top + 1) % count }, handled: true };
      case 'ArrowDown':
      case 'ArrowUp':
      case 'Enter':
      case ' ':
        return { state: openMenu(menus, s.top), handled: true };
      case 'Escape':
      case 'Tab':
        return { state: CLOSED, handled: true };
      default: {
        if (k.length !== 1) return { state: s, handled: false };
        const i = menus.findIndex((m) => m.mnemonic === k);
        return i >= 0 ? { state: openMenu(menus, i), handled: true } : { state: s, handled: true };
      }
    }
  }

  if (s.mode !== 'open') return { state: s, handled: false };
  const depth = s.path.length - 1;
  const items = levelItems(menus, s, depth);
  const cur = s.path[depth] ?? -1;
  const node = items[cur];

  switch (k) {
    case 'ArrowDown':
      return { state: setDeepest(s, step(items, cur, 1)), handled: true };
    case 'ArrowUp':
      return { state: setDeepest(s, cur < 0 ? last(items) : step(items, cur, -1)), handled: true };
    case 'Home':
      return { state: setDeepest(s, first(items)), handled: true };
    case 'End':
      return { state: setDeepest(s, last(items)), handled: true };
    case 'ArrowRight':
      if (node && node.kind === 'submenu' && node.enabled) return { state: { ...s, path: [...s.path, first(node.items)] }, handled: true };
      return { state: openMenu(menus, (s.top + 1) % count), handled: true };
    case 'ArrowLeft':
      if (depth > 0) return { state: { ...s, path: s.path.slice(0, -1) }, handled: true };
      return { state: openMenu(menus, (s.top - 1 + count) % count), handled: true };
    case 'Escape':
      if (depth > 0) return { state: { ...s, path: s.path.slice(0, -1) }, handled: true };
      return { state: { mode: 'bar', top: s.top, path: [] }, handled: true };
    case 'Tab':
      return { state: CLOSED, handled: true };
    case 'Enter':
    case ' ':
      return activate(s, node);
    default: {
      if (k.length !== 1) return { state: s, handled: false };
      // Type-ahead: the next entry starting with the letter; a single match runs at once.
      const matches = items.map((n, i) => (selectable(n) && label(n).startsWith(k) ? i : -1)).filter((i) => i >= 0);
      if (matches.length === 0) return { state: s, handled: true };
      if (matches.length === 1) return activate(setDeepest(s, matches[0]!), items[matches[0]!]);
      const next = matches.find((i) => i > cur) ?? matches[0]!;
      return { state: setDeepest(s, next), handled: true };
    }
  }
}

function activate(s: NavState, node: RNode | undefined): NavResult {
  if (!selectable(node)) return { state: s, handled: true };
  if (node.kind === 'submenu') return { state: { ...s, path: [...s.path, first(node.items)] }, handled: true };
  return { state: CLOSED, run: node, handled: true };
}

/** Pointer over entry `index` at `level`: highlights it and opens it when it is a submenu. */
export function hoverEntry(menus: readonly RMenu[], s: NavState, level: number, index: number): NavState {
  if (s.mode !== 'open') return s;
  const path = [...s.path.slice(0, level), index];
  const n = levelItems(menus, { ...s, path }, level)[index];
  return { ...s, path: n && n.kind === 'submenu' && n.enabled ? [...path, -1] : path };
}

/** Alt+letter anywhere: the menu with that mnemonic, or null. */
export function mnemonicMenu(menus: readonly RMenu[], letter: string): number | null {
  const i = menus.findIndex((m) => m.mnemonic === letter.toLowerCase());
  return i >= 0 ? i : null;
}
