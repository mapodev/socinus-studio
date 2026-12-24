/**
 * Native popups release every resource they made: the menu, each item, nested items and
 * separators (each holds a Rust resource and, with an action, a channel and a JS callback).
 */
import { describe, expect, it, vi } from 'vitest';
import type { MenuNode } from './types';

const made = vi.hoisted(() => [] as { kind: string; closed: number; opts?: { text?: string; action?: () => void } }[]);

vi.mock('@tauri-apps/api/menu', () => {
  class Res {
    closed = 0;
    constructor(
      public kind: string,
      public opts?: { text?: string; action?: () => void },
    ) {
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
      static async new(opts?: { text?: string; action?: () => void }) {
        return new this(kind, opts);
      }
    };
  return { Menu, MenuItem: item('item'), CheckMenuItem: item('check'), Submenu: item('submenu'), PredefinedMenuItem: item('separator') };
});
vi.mock('@tauri-apps/api/window', () => ({ getCurrentWindow: () => ({ setTheme: async () => undefined }) }));

const { popupNative, nativeMenuQa } = await import('./native');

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

describe('native context menu actions', () => {
  // Split view and difference menus are ready-made nodes without `run`: the caller handles the click.
  const plain: MenuNode[] = [
    { type: 'item', id: 'split-right', label: 'Split Right', enabled: true },
    { type: 'item', id: 'mode-read', label: 'Read', enabled: true, checked: true },
    { type: 'item', id: 'more', label: 'More', enabled: true, children: [{ type: 'item', id: 'deep', label: 'Deep', enabled: true }] },
  ];

  it('hands every entry an action that reports the click, with or without `run`', async () => {
    made.length = 0;
    const clicked: string[] = [];
    await popupNative(plain, (n) => clicked.push(n.id));
    const byText = (text: string) => made.find((r) => r.opts?.text === text)?.opts?.action;
    for (const text of ['Split Right', 'Read', 'Deep']) {
      expect(byText(text), text).toBeTypeOf('function');
      byText(text)!();
    }
    expect(clicked).toEqual(['split-right', 'mode-read', 'deep']);
  });

  it('QA capture: the entries carry the actions handed to Tauri and no popup is shown', async () => {
    made.length = 0;
    const got: unknown[] = [];
    nativeMenuQa.capture = (entries) => got.push(entries);
    try {
      const clicked: string[] = [];
      await popupNative(plain, (n) => clicked.push(n.id));
      const entries = got[0] as { text: string; action?: () => void; items?: { text: string; action?: () => void }[] }[];
      expect(entries.map((e) => e.text)).toEqual(['Split Right', 'Read', 'More']);
      entries[2]!.items![0]!.action!();
      entries[0]!.action!();
      expect(clicked).toEqual(['deep', 'split-right']);
      // The very same function objects went to MenuItem.new.
      expect(made.find((r) => r.opts?.text === 'Split Right')?.opts?.action).toBe(entries[0]!.action);
    } finally {
      nativeMenuQa.capture = null;
    }
  });
});
