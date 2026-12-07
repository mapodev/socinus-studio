import { describe, expect, it } from 'vitest';
import { CLOSED, hoverEntry, levelItems, mnemonicMenu, navKey, openMenu, type NavState } from './menubarNav';
import type { RItem, RMenu, RNode } from './state';

const item = (id: string, label: string, enabled = true): RItem => ({ kind: 'item', id, label, action: id, enabled });
const SEP: RNode = { kind: 'sep' };

const MENUS: RMenu[] = [
  {
    id: 'file',
    label: 'File',
    mnemonic: 'f',
    items: [
      item('new-note', 'New Note'),
      item('new-deck', 'New Slide Deck'),
      SEP,
      { kind: 'submenu', id: 'export', label: 'Export', enabled: true, items: [item('pdf', 'PDF'), item('md', 'Markdown', false), item('slides', 'Slides')] },
      item('print', 'Print', false),
      item('close', 'Close Panel'),
    ],
  },
  { id: 'edit', label: 'Edit', mnemonic: 'e', items: [item('undo', 'Undo'), item('redo', 'Redo')] },
  { id: 'help', label: 'Help', mnemonic: 'h', items: [item('about', 'About')] },
];

function keys(s: NavState, ...ks: string[]) {
  let state = s;
  let run: RItem | undefined;
  for (const k of ks) {
    const r = navKey(MENUS, state, k);
    state = r.state;
    run = r.run ?? run;
  }
  return { state, run };
}

describe('menu bar navigation', () => {
  it('moves along the bar and opens a menu with the arrow keys', () => {
    const bar: NavState = { mode: 'bar', top: 0, path: [] };
    expect(keys(bar, 'ArrowRight', 'ArrowRight').state.top).toBe(2);
    expect(keys(bar, 'ArrowLeft').state.top).toBe(2);
    expect(keys(bar, 'ArrowDown').state).toEqual({ mode: 'open', top: 0, path: [0] });
  });

  it('opens a menu by its mnemonic letter', () => {
    expect(keys({ mode: 'bar', top: 0, path: [] }, 'e').state).toEqual({ mode: 'open', top: 1, path: [0] });
    expect(mnemonicMenu(MENUS, 'H')).toBe(2);
    expect(mnemonicMenu(MENUS, 'x')).toBeNull();
  });

  it('skips separators and disabled entries and wraps around', () => {
    const open = openMenu(MENUS, 0);
    expect(keys(open, 'ArrowDown', 'ArrowDown').state.path).toEqual([3]); // over the separator
    expect(keys(open, 'ArrowDown', 'ArrowDown', 'ArrowDown').state.path).toEqual([5]); // over disabled Print
    expect(keys(open, 'ArrowUp').state.path).toEqual([5]);
    expect(keys(open, 'End', 'ArrowDown').state.path).toEqual([0]);
  });

  it('enters and leaves submenus', () => {
    const onExport: NavState = { mode: 'open', top: 0, path: [3] };
    const inside = keys(onExport, 'ArrowRight').state;
    expect(inside.path).toEqual([3, 0]);
    expect(levelItems(MENUS, inside, 1).map((n) => (n.kind === 'sep' ? '-' : n.id))).toEqual(['pdf', 'md', 'slides']);
    expect(keys(inside, 'ArrowDown').state.path).toEqual([3, 2]);
    expect(keys(inside, 'ArrowLeft').state.path).toEqual([3]);
    expect(keys(inside, 'Escape').state.path).toEqual([3]);
    expect(keys(onExport, 'Enter').state.path).toEqual([3, 0]);
  });

  it('switches to the neighbouring menu with left/right at the top level', () => {
    const open = openMenu(MENUS, 0);
    expect(keys(open, 'ArrowRight').state).toEqual({ mode: 'open', top: 1, path: [0] });
    expect(keys(open, 'ArrowLeft').state).toEqual({ mode: 'open', top: 2, path: [0] });
  });

  it('runs the highlighted entry with Enter or Space and closes', () => {
    const r = keys(openMenu(MENUS, 0), 'ArrowDown', 'Enter');
    expect(r.run?.id).toBe('new-deck');
    expect(r.state).toEqual(CLOSED);
    expect(keys({ mode: 'open', top: 0, path: [3, 2] }, ' ').run?.id).toBe('slides');
    expect(keys({ mode: 'open', top: 0, path: [4] }, 'Enter').run).toBeUndefined();
  });

  it('jumps by first letter and runs a unique match', () => {
    const open = openMenu(MENUS, 0);
    expect(keys(open, 'n').state.path).toEqual([1]); // two entries start with N: highlight the next
    expect(keys(open, 'c').run?.id).toBe('close');
    expect(keys(open, 'e').state.path).toEqual([3, 0]); // Export is a submenu: it opens
  });

  it('steps back with Escape: submenu, menu, bar', () => {
    const deep: NavState = { mode: 'open', top: 0, path: [3, 0] };
    const one = keys(deep, 'Escape').state;
    const two = keys(one, 'Escape').state;
    expect(two).toEqual({ mode: 'bar', top: 0, path: [] });
    expect(keys(two, 'Escape').state).toEqual(CLOSED);
  });

  it('follows the pointer and opens submenus on hover', () => {
    const open = openMenu(MENUS, 0, false);
    expect(open.path).toEqual([-1]);
    expect(hoverEntry(MENUS, open, 0, 1).path).toEqual([1]);
    expect(hoverEntry(MENUS, open, 0, 3).path).toEqual([3, -1]);
    expect(hoverEntry(MENUS, { mode: 'open', top: 0, path: [3, -1] }, 1, 2).path).toEqual([3, 2]);
  });
});
