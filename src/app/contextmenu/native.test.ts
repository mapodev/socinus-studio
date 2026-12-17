/**
 * Native popups release every resource they made: the menu, each item, nested items and
 * separators (each holds a Rust resource and, with an action, a channel and a JS callback).
 */
import { describe, expect, it, vi } from 'vitest';
import type { MenuNode } from './types';

const made = vi.hoisted(() => [] as { kind: string; closed: number }[]);

vi.mock('@tauri-apps/api/menu', () => {
  class Res {
    closed = 0;
    constructor(public kind: string) {
      made.push(this);
    }
    async close() {
      this.closed++;
    }
  }
  class Menu extends Res {
    static async new() {
      return new Menu('menu');
    }
    async popup() {}
  }
  const item = (kind: string) =>
    class extends Res {
      static async new() {
        return new this(kind);
      }
    };
  return { Menu, MenuItem: item('item'), CheckMenuItem: item('check'), Submenu: item('submenu'), PredefinedMenuItem: item('separator') };
});
vi.mock('@tauri-apps/api/window', () => ({ getCurrentWindow: () => ({ setTheme: async () => undefined }) }));

const { popupNative } = await import('./native');

const nodes: MenuNode[] = [
  { type: 'item', id: 'a', label: 'Copy', enabled: true, run: () => undefined },
  { type: 'separator' },
  { type: 'item', id: 'b', label: 'Mark', enabled: true, checked: false, run: () => undefined },
  {
    type: 'item',
    id: 'c',
    label: 'More',
    enabled: true,
    children: [
      { type: 'item', id: 'd', label: 'One', enabled: true, run: () => undefined },
      { type: 'item', id: 'e', label: 'Two', enabled: true, children: [{ type: 'item', id: 'f', label: 'Deep', enabled: true, run: () => undefined }] },
    ],
  },
];

describe('native context menu resources', () => {
  it('closes the menu and every item of the previous popup when the next one opens', async () => {
    await popupNative(nodes, () => undefined);
    const first = [...made];
    // menu + Copy, separator, Mark, More, One, Two, Deep
    expect(first).toHaveLength(8);
    expect(first.every((r) => r.closed === 0)).toBe(true);

    await popupNative(nodes, () => undefined);
    expect(first.map((r) => [r.kind, r.closed])).toEqual(first.map((r) => [r.kind, 1]));
    expect(made.slice(first.length).every((r) => r.closed === 0)).toBe(true);
  });
});
