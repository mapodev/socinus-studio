/**
 * Menu ↔ one-box parity (PLAN-1.0.0 §4.2 PT1, acceptance §4.3 no. 1): every menu command and every
 * registered action is reachable in ⌘K, except the explicit deny-list of `menuItems.ts`, and the
 * box finds each menu command by its label in German, English and Polish.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { listActions } from '../actions';
import type { UiLang } from '../i18n';
import { installMenuActions } from '../menu/menuActions';
import { MENUS, labelText, type MenuNode, type Plat } from '../menu/model';
import { EMPTY_CONTEXT, type MenuContext, type MenuEnv } from '../menu/state';
import { useSettings } from '../store';
import { PANELS } from '../../panels/registry';
import '../appearance/focusMode';
import { staticItems } from './builtins';
import { PALETTE_DENY, PALETTE_DYNAMIC, menuEntries } from './menuItems';
import { rankItems } from './rank';
import type { PaletteItem } from './sources';

const LANGS: UiLang[] = ['de', 'en', 'pl'];
const PLATS: Plat[] = ['mac', 'other'];

beforeAll(() => installMenuActions());

/** A menu state in which every entry of the given context is enabled. */
function env(ctx: Partial<MenuContext>): MenuEnv {
  return {
    ctx: { ...EMPTY_CONTEXT, panelCount: 3, canBack: true, canForward: true, canUndo: true, canRedo: true, ...ctx },
    checked: new Set(),
    hasWord: true,
    isPanel: (id) => PANELS.some((p) => p.id === id),
    hasAction: (id) => listActions().some(([a]) => a === id),
    dynamic: (source) => (source === 'windows' ? [{ id: 'window:a', label: 'a' }, { id: 'window:b', label: 'b' }] : []),
  };
}

/** Contexts that together enable every entry: a reader with a selection, an open document, slides. */
const CONTEXTS: Partial<MenuContext>[] = [
  { activeKind: 'reader', readerMode: 'read', readerSelection: true },
  { activeKind: 'notes', docOpen: true },
  { activeKind: 'slides' },
];

/** Ids of every item the box offers in any of the contexts (both themes and languages tried). */
function reachable(plat: Plat, lang: UiLang = 'de'): Map<string, PaletteItem> {
  const out = new Map<string, PaletteItem>();
  for (const [themeMode, uiLang] of [['light', 'de'], ['dark', 'en']] as const) {
    useSettings.setState({ themeMode, uiLang });
    for (const ctx of CONTEXTS) for (const item of staticItems(lang, env(ctx), plat)) if (!out.has(item.id)) out.set(item.id, item);
  }
  useSettings.setState({ themeMode: 'light', uiLang: 'de' });
  return out;
}

/** How the box reaches an action, or null. */
function route(items: Map<string, PaletteItem>, action: string): string | null {
  for (const id of [`action-${action}`, `menu-${action}`]) if (items.has(id)) return id;
  if (action.startsWith('panel-') && items.has(`open-${action.slice('panel-'.length)}`)) return `open-${action.slice('panel-'.length)}`;
  return null;
}

describe('menu ↔ one box parity', () => {
  it.each(PLATS)('reaches every menu entry on %s, apart from the deny-list', (plat) => {
    const items = reachable(plat);
    const missing = menuEntries(plat)
      .filter((e) => !PALETTE_DENY[e.node.id])
      .filter((e) => route(items, e.action) === null)
      .map((e) => `${e.node.id} -> ${e.action}`);
    expect(missing).toEqual([]);
  });

  it('gives every deny-list entry a reason and keeps the list to real menu entries', () => {
    const ids = new Set(PLATS.flatMap((p) => menuEntries(p).map((e) => e.node.id)));
    for (const [id, why] of Object.entries(PALETTE_DENY)) {
      expect(ids.has(id), id).toBe(true);
      expect(why.length, id).toBeGreaterThan(10);
    }
  });

  it('never runs another command for a denied entry’s label', () => {
    const wrong: string[] = [];
    for (const plat of PLATS) {
      const items = reachable(plat, 'de');
      const list = [...items.values()];
      for (const e of menuEntries(plat)) {
        if (!PALETTE_DENY[e.node.id]) continue;
        const target = route(items, e.action);
        if (!target) continue;
        for (const lang of LANGS) {
          const query = labelText(e.node.label, lang).replace(/\s*…$/, '');
          const top = rankItems(list, query, [], 1)[0];
          // The action may still be first if its own (allowed) label is the same words.
          if (top?.id === target && !top.label.toLowerCase().includes(query.toLowerCase())) wrong.push(`${plat} ${e.node.id} "${query}" -> ${target}`);
        }
      }
    }
    expect(wrong).toEqual([]);
  });

  it('accounts for every runtime list of the menus', () => {
    const sources = new Set<string>();
    const visit = (nodes: readonly MenuNode[]) => {
      for (const n of nodes) {
        if (n.kind === 'submenu') visit(n.items);
        else if (n.kind === 'dynamic') sources.add(n.source);
      }
    };
    for (const m of MENUS) visit(m.items);
    expect([...sources].filter((s) => !(s in PALETTE_DYNAMIC))).toEqual([]);
    for (const [source, why] of Object.entries(PALETTE_DYNAMIC)) {
      expect(sources.has(source), source).toBe(true);
      expect(why, source).toMatch(/^(covered|excluded): .{10,}/);
    }
  });

  it('offers Undo and Redo only when the app can undo, not because the box’s input has focus', () => {
    const typing = staticItems('de', env({ editing: true, canUndo: false, canRedo: false }), 'mac').map((i) => i.id);
    expect(typing.filter((id) => /undo|redo/.test(id))).toEqual([]);
    const canUndo = staticItems('de', env({ editing: true, canUndo: true, canRedo: false }), 'mac').map((i) => i.id);
    expect(canUndo.some((id) => /undo/.test(id))).toBe(true);
    expect(canUndo.some((id) => /redo/.test(id))).toBe(false);
  });

  it('reaches every registered action, as itself, its menu entry or its panel', () => {
    const items = new Map([...reachable('mac'), ...reachable('other')]);
    // Actions only behind denied menu entries (and the box's own shortcut).
    const deniedActions = new Set(PLATS.flatMap((p) => menuEntries(p).filter((e) => PALETTE_DENY[e.node.id]).map((e) => e.action)));
    const missing = listActions()
      .map(([id]) => id)
      .filter((id) => route(items, id) === null && !deniedActions.has(id));
    expect(missing).toEqual([]);
  });

  // About a million matches per language: seconds on a busy or slow runner.
  it.each(LANGS)('finds every menu command by its %s label, whatever the UI language', (typed) => {
    const lost: string[] = [];
    for (const plat of PLATS) {
      const items = reachable(plat, 'de');
      const list = [...items.values()];
      for (const e of menuEntries(plat)) {
        if (PALETTE_DENY[e.node.id]) continue;
        const target = route(items, e.action);
        if (!target) continue;
        const query = labelText(e.node.label, typed).replace(/\s*…$/, '');
        const top = rankItems(list, query, [], 12).map((i) => i.id);
        if (!top.includes(target)) lost.push(`${plat} ${e.node.id} "${query}" -> ${target} (top: ${top.slice(0, 3).join(', ')})`);
      }
    }
    expect(lost).toEqual([]);
  }, 60_000);

  it('hides a command while its menu entry is disabled, and shows it with the menu path', () => {
    useSettings.setState({ uiLang: 'de' });
    const idle = staticItems('de', env({}), 'mac').map((i) => i.id);
    expect(idle).not.toContain('menu-next-chapter');
    expect(idle).not.toContain('menu-export-pdf');
    const reader = staticItems('de', env({ activeKind: 'reader', readerMode: 'read' }), 'mac');
    const next = reader.find((i) => i.id === 'menu-next-chapter');
    expect(next).toMatchObject({ label: 'Nächstes Kapitel', hint: 'Gehe zu', shortcut: '⇧⌘→' });
    expect(reader.find((i) => i.id === 'menu-reader-mode-interlinear')?.hint).toBe('Bibel');
    expect(reader.find((i) => i.id === 'action-compare')?.hint).toBe('Bibel');
  });

  it('offers the settings pages and the panels under their menu names', () => {
    useSettings.setState({ uiLang: 'de' });
    const all = staticItems('de', env({}), 'mac');
    const top = (q: string) => rankItems(all, q)[0]?.id;
    expect(top('Einstellungen › Lesen')).toBe('settings-reader');
    expect(top('settings sync')).toBe('settings-sync');
    expect(top('Bibelleseplan')).toBe('open-plans');
    expect(top('Reading Plan')).toBe('open-plans');
  });
});
