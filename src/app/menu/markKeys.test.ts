import { describe, expect, it } from 'vitest';
import { MARK_COLORS } from '../../ipc/api';
import { formatKeys, isAltGraph, matchesKeys } from '../actions';
import { CLEAR_MARK_KEYS, MARK_COLOR_IDS, MARK_KEYS, markActionOf, UNDERLINE_KEYS } from './markKeys';
import { MENUS, type MenuNode } from './model';

function find(nodes: readonly MenuNode[], id: string): MenuNode | undefined {
  for (const n of nodes) {
    if ('id' in n && n.id === id) return n;
    if (n.kind === 'submenu') {
      const f = find(n.items, id);
      if (f) return f;
    }
  }
  return undefined;
}

describe('highlight shortcuts', () => {
  it('maps the menu ids to colours in toolbar order, plus underline and remove', () => {
    expect(MARK_COLOR_IDS.map((id) => markActionOf(id))).toEqual(MARK_COLORS.map((color) => ({ kind: 'fill', color })));
    expect(markActionOf('mark-underline')).toEqual({ kind: 'underline' });
    expect(markActionOf('mark-clear')).toEqual({ kind: 'clear' });
    expect(markActionOf('copy-cited')).toBeNull();
  });

  it('puts every entry with its key under Edit › Highlight, enabled only with a selection', () => {
    const edit = MENUS.find((m) => m.id === 'edit')!;
    const sub = find(edit.items, 'mark');
    expect(sub?.kind).toBe('submenu');
    const keys = [...MARK_COLOR_IDS, 'mark-underline', 'mark-clear'].map((id) => {
      const n = find(edit.items, id);
      expect(n?.kind === 'item' && n.enabled).toBe('selection');
      return n?.kind === 'item' ? n.keys : undefined;
    });
    expect(keys).toEqual([...MARK_KEYS, UNDERLINE_KEYS, CLEAR_MARK_KEYS]);
    // No other menu entry uses these keys on either platform.
    for (const plat of ['mac', 'other'] as const) {
      const all: string[] = [];
      const walk = (nodes: readonly MenuNode[]) => {
        for (const n of nodes) {
          if ((n.kind === 'item' || n.kind === 'role') && n.keys) {
            const k = typeof n.keys === 'string' ? n.keys : n.keys[plat];
            if (k) all.push(k);
          }
          if (n.kind === 'submenu') walk(n.items);
        }
      };
      for (const m of MENUS) walk(m.items);
      for (const k of keys) expect(all.filter((x) => x === (k as { mac: string; other: string })[plat])).toHaveLength(1);
    }
    // ⌥digit types characters on macOS ([ ] ≠ …): the Mac keys add ⌃.
    expect(MARK_KEYS.every((k) => k.mac.startsWith('ctrl+alt+') && k.other.startsWith('alt+'))).toBe(true);
  });

  it('shows ⌃⌥1 on macOS, Alt+1 elsewhere, and matches the digit key whatever character ⌥ makes', () => {
    expect(formatKeys(MARK_KEYS[0].mac, true)).toBe('⌃⌥1');
    expect(formatKeys(MARK_KEYS[0].other, false)).toBe('Alt+1');
    expect(formatKeys('alt+0', false)).toBe('Alt+0');
    const ev = (key: string, code: string, altKey = true) => ({ key, code, altKey, metaKey: false, ctrlKey: false, shiftKey: false });
    expect(matchesKeys('alt+1', ev('¡', 'Digit1'), true)).toBe(true);
    expect(matchesKeys('ctrl+alt+1', { ...ev('¡', 'Digit1'), ctrlKey: true }, true)).toBe(true);
    expect(matchesKeys('ctrl+alt+1', ev('¡', 'Digit1'), true)).toBe(false);
    expect(matchesKeys('alt+6', ev('§', 'Digit6'), false)).toBe(true);
    expect(matchesKeys('alt+1', ev('1', 'Digit1', false), true)).toBe(false);
    expect(matchesKeys('alt+1', ev('™', 'Digit2'), true)).toBe(false);
  });

  it('AltGr (Ctrl+Alt on Windows) types a character and fires no shortcut; real Ctrl+Alt still does', () => {
    const altGr = (key: string, code: string, on: boolean) => ({ key, code, altKey: true, ctrlKey: true, metaKey: false, shiftKey: false, getModifierState: (k: string) => on && k === 'AltGraph' });
    // German layout: AltGr+ß types a backslash — not "Split right" (mod+alt+backslash).
    expect(matchesKeys('mod+alt+\\', altGr('\\', 'Minus', true), false)).toBe(false);
    // Polish layout: AltGr+L types "ł" — not "Couple or decouple pane" (mod+alt+l).
    expect(matchesKeys('mod+alt+l', altGr('ł', 'KeyL', true), false)).toBe(false);
    // German layout: AltGr+8 types "[" — not a digit shortcut.
    expect(matchesKeys('mod+alt+8', altGr('[', 'Digit8', true), false)).toBe(false);
    // Left Ctrl + left Alt is a shortcut as before.
    expect(matchesKeys('mod+alt+\\', altGr('\\', 'Backslash', false), false)).toBe(true);
    expect(matchesKeys('mod+alt+l', altGr('l', 'KeyL', false), false)).toBe(true);
    // Left Ctrl + left Alt reported as AltGraph (Windows, AltGr layouts) on a key that types nothing
    // there: its own letter, digit or punctuation, or a named key, is still the shortcut (QA2 #12).
    expect(matchesKeys('mod+alt+f', altGr('f', 'KeyF', true), false)).toBe(true);
    expect(matchesKeys('mod+alt+h', altGr('h', 'KeyH', true), false)).toBe(true);
    expect(matchesKeys('mod+alt+1', altGr('1', 'Digit1', true), false)).toBe(true);
    expect(matchesKeys('mod+alt+,', altGr(',', 'Comma', true), false)).toBe(true);
    expect(matchesKeys('mod+alt+arrowleft', altGr('ArrowLeft', 'ArrowLeft', true), false)).toBe(true);
    expect(isAltGraph(altGr('f', 'KeyF', true), false)).toBe(false);
    expect(isAltGraph(altGr('@', 'KeyQ', true), false)).toBe(true);
    // macOS has no AltGr: ⌥ keeps its shortcuts whatever the state reports.
    expect(matchesKeys('mod+alt+l', { ...altGr('¬', 'KeyL', true), ctrlKey: false, metaKey: true }, true)).toBe(true);
  });
});
