import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { beforeAll, describe, expect, it } from 'vitest';
import { actionDef, formatKeys } from '../actions';
import { installMenuActions, syncModelKeys } from './menuActions';
import { MENUS, actionOf, allEntries, keysFor, labelText, mnemonic, nativeMenuJson, shownOn, tauriAccelerator, walk, type Plat } from './model';
import { EMPTY_CONTEXT, nativeState, resolveMenus, type MenuEnv, type RNode } from './state';
// Feature modules register their menu actions themselves (App imports them before the menus).
import '../appearance/focusMode';

const JSON_PATH = fileURLToPath(new URL('../../../src-tauri/menu.json', import.meta.url));
const PLATS: Plat[] = ['mac', 'other'];
const LANGS = ['de', 'en', 'pl'] as const;

beforeAll(() => installMenuActions());

function env(overrides: Partial<MenuEnv> = {}): MenuEnv {
  return {
    ctx: EMPTY_CONTEXT,
    checked: new Set(),
    hasWord: false,
    isPanel: () => false,
    hasAction: (id) => actionDef(id) != null,
    dynamic: () => [],
    ...overrides,
  };
}

function flat(nodes: RNode[]): RNode[] {
  return nodes.flatMap((n) => (n.kind === 'submenu' ? [n, ...flat(n.items)] : [n]));
}

describe('menu model', () => {
  it('has the menus of a full desktop application', () => {
    expect(MENUS.map((m) => m.id)).toEqual(['app', 'file', 'edit', 'view', 'go', 'bible', 'study', 'tools', 'library', 'playback', 'window', 'help']);
    expect(allEntries().length).toBeGreaterThan(120);
  });

  it('uses every id once', () => {
    const ids = MENUS.flatMap((m) => [...walk(m.items)].flatMap((n) => (n.kind === 'sep' ? [] : [n.id])));
    expect(new Set(ids).size).toBe(ids.length);
  });

  it.each(PLATS)('has unique shortcuts on %s', (plat) => {
    const keys = allEntries(plat).flatMap(({ node }) => keysFor(node.keys, plat) ?? []);
    const dupes = keys.filter((k, i) => keys.indexOf(k) !== i);
    expect(dupes).toEqual([]);
    expect(keys.length).toBeGreaterThan(40);
  });

  it('labels every entry in German, English and Polish', () => {
    for (const m of MENUS) {
      expect(m.label.every((l) => l.trim().length > 0)).toBe(true);
      for (const n of walk(m.items)) {
        if (n.kind === 'sep') continue;
        const label = n.kind === 'dynamic' ? n.empty : n.label;
        expect(label, n.id).toHaveLength(3);
        expect(label.every((l) => l.trim().length > 0), n.id).toBe(true);
      }
    }
  });

  it.each(LANGS)('gives the top-level menus distinct Alt mnemonics in %s', (lang) => {
    const menus = MENUS.filter((m) => shownOn(m, 'other'));
    const letters = menus.map((m) => mnemonic(m.label, lang));
    expect(letters.every((l) => l != null && /^[a-z]$/.test(l))).toBe(true);
    expect(new Set(letters).size).toBe(letters.length);
    for (const m of menus) expect(labelText(m.label, lang)).not.toContain('&');
  });

  it('maps every entry to a registered action or hides it until its panel exists', () => {
    for (const { node } of allEntries()) {
      const action = actionOf(node);
      if (node.kind === 'item' && node.requires) {
        expect(action, node.id).toMatch(/^panel-/);
        expect(node.requires, node.id).toContain(action.slice('panel-'.length));
        continue;
      }
      expect(actionDef(action), `${node.id} → ${action}`).toBeDefined();
    }
  });

  it('gives actions the shortcuts of their menu entries', () => {
    syncModelKeys('other');
    expect(actionDef('find-everywhere')?.keys).toBe('mod+shift+f');
    expect(actionDef('go-back')?.keys).toBe('alt+arrowleft');
    syncModelKeys('mac');
    expect(actionDef('go-back')?.keys).toBe('mod+[');
    // Copy and paste stay with the web view.
    expect(actionDef('edit-copy')?.keys).toBeUndefined();
  });

  it('writes platform shortcuts the usual way', () => {
    expect(formatKeys('ctrl+mod+f', true)).toBe('⌃⌘F');
    expect(formatKeys('alt+arrowleft', false)).toBe('Alt+Left');
    expect(formatKeys('mod+shift+arrowright', true)).toBe('⇧⌘→');
    expect(formatKeys('f11', false)).toBe('F11');
    expect(formatKeys('mod+shift+z', false)).toBe('Ctrl+Shift+Z');
  });

  it('converts shortcuts to Tauri accelerators', () => {
    expect(tauriAccelerator('mod+shift+n')).toBe('CmdOrCtrl+Shift+N');
    expect(tauriAccelerator('ctrl+mod+f')).toBe('Ctrl+CmdOrCtrl+F');
    expect(tauriAccelerator('mod+=')).toBe('CmdOrCtrl+=');
    expect(tauriAccelerator('mod+\\')).toBe('CmdOrCtrl+\\');
    expect(tauriAccelerator('mod+shift+arrowleft')).toBe('CmdOrCtrl+Shift+Left');
    for (const { node } of allEntries('mac')) {
      const k = keysFor(node.keys, 'mac');
      if (k) expect(tauriAccelerator(k), node.id).toMatch(/^((Ctrl|CmdOrCtrl|Alt|Shift)\+)+([A-Z0-9]|F\d+|Left|Right|Up|Down|Tab|[=\-,./\\[\]])$/);
    }
  });

  it('offers the Socinus forum in the Help menu, next to the websites, in every language', () => {
    const help = MENUS.find((m) => m.id === 'help')!;
    const ids = [...walk(help.items)].flatMap((n) => (n.kind === 'sep' ? [] : [n.id]));
    expect(ids.indexOf('forum')).toBe(ids.indexOf('website-pl') + 1);
    const forum = [...walk(help.items)].find((n) => n.kind !== 'sep' && n.id === 'forum');
    expect(forum?.kind === 'item' ? forum.label : null).toEqual(['Socinus-Forum …', 'Forum…', 'Forum…']);
    expect(actionDef(actionOf(forum as never))).toBeDefined();
    const native = JSON.stringify(nativeMenuJson());
    expect(native).toContain('"forum"');
  });

  it('is exported to src-tauri/menu.json (npm run menu:json)', () => {
    const json = `${JSON.stringify(nativeMenuJson(), null, 1)}\n`;
    if (process.env.UPDATE_MENU_JSON) writeFileSync(JSON_PATH, json);
    expect(readFileSync(JSON_PATH, 'utf8')).toBe(json);
  });
});

describe('resolved menus', () => {
  it('show the App menu only on macOS and settings/exit in the menus of Windows and Linux', () => {
    const mac = resolveMenus('mac', 'en', env());
    const win = resolveMenus('other', 'de', env());
    expect(mac[0]!.id).toBe('app');
    expect(win.map((m) => m.label)).toEqual(['Datei', 'Bearbeiten', 'Ansicht', 'Gehe zu', 'Bibel', 'Studium', 'Werkzeuge', 'Bibliothek', 'Wiedergabe', 'Fenster', 'Hilfe']);
    const winIds = flat(win.flatMap((m) => m.items)).flatMap((n) => (n.kind === 'sep' ? [] : [n.id]));
    expect(winIds).toContain('exit');
    expect(winIds).toContain('tools-settings');
    expect(winIds).not.toContain('services');
  });

  it('hide entries of features whose panel is not registered, and show them once it is', () => {
    const ids = (e: MenuEnv) => flat(resolveMenus('other', 'en', e).flatMap((m) => m.items)).flatMap((n) => (n.kind === 'sep' ? [] : [n.id]));
    expect(ids(env())).not.toContain('module-manager');
    expect(ids(env())).not.toContain('reading-plan');
    const withModules = env({ isPanel: (p) => p === 'modules', hasAction: (id) => id === 'panel-modules' || actionDef(id) != null });
    expect(ids(withModules)).toContain('module-manager');
    expect(ids(withModules)).toContain('import-module');
  });

  it('disable reader entries without an active reader and check the current options', () => {
    const items = (e: MenuEnv) => flat(resolveMenus('other', 'en', e).flatMap((m) => m.items));
    const find = (e: MenuEnv, id: string) => items(e).find((n) => n.kind === 'item' && n.id === id) as Extract<RNode, { kind: 'item' }>;
    expect(find(env(), 'next-chapter').enabled).toBe(false);
    expect(find(env(), 'copy-cited').enabled).toBe(false);
    const reader = env({ ctx: { ...EMPTY_CONTEXT, activeKind: 'reader', readerMode: 'parallel', readerSelection: true }, checked: new Set(['mode:parallel', 'theme:dark']) });
    expect(find(reader, 'next-chapter').enabled).toBe(true);
    expect(find(reader, 'copy-cited').enabled).toBe(true);
    expect(find(reader, 'reader-mode-parallel')).toMatchObject({ checked: true, radio: true });
    expect(find(reader, 'reader-mode-read').checked).toBe(false);
    expect(find(reader, 'theme-dark').checked).toBe(true);
  });

  it('fill dynamic entries and fall back to a disabled placeholder', () => {
    const e = env({ dynamic: (s) => (s === 'recentDocs' ? [{ id: 'doc:note:3', label: 'Sermon notes' }] : []) });
    const file = resolveMenus('other', 'en', e).find((m) => m.id === 'file')!;
    const recent = file.items.find((n) => n.kind === 'submenu' && n.id === 'open-recent') as Extract<RNode, { kind: 'submenu' }>;
    expect(recent.items).toEqual([expect.objectContaining({ id: 'doc:note:3', label: 'Sermon notes', dynamic: true, enabled: true })]);
    const go = resolveMenus('other', 'en', env()).find((m) => m.id === 'go')!;
    const bookmarks = go.items.find((n) => n.kind === 'submenu' && n.id === 'bookmarks') as Extract<RNode, { kind: 'submenu' }>;
    expect(bookmarks.items).toEqual([expect.objectContaining({ label: '(none)', enabled: false })]);
  });

  it('never start or end a menu with a separator, nor repeat one', () => {
    for (const plat of PLATS) {
      for (const m of resolveMenus(plat, 'pl', env())) {
        const check = (items: RNode[]) => {
          expect(items[0]?.kind).not.toBe('sep');
          expect(items.at(-1)?.kind).not.toBe('sep');
          items.forEach((n, i) => i > 0 && n.kind === 'sep' && expect(items[i - 1]!.kind).not.toBe('sep'));
          items.forEach((n) => n.kind === 'submenu' && check(n.items));
        };
        check(m.items);
      }
    }
  });

  it('condense the state for the native macOS menu', () => {
    const s = nativeState('pl', env({ checked: new Set(['theme:light']), dynamic: (src) => (src === 'editions' ? [{ id: 'edition-group:pl', label: 'Polski', items: [] }] : []) }));
    expect(s.lang).toBe('pl');
    expect(s.hidden).toContain('module-manager');
    expect(s.checked).toContain('theme-light');
    expect(s.disabled).toContain('prev-chapter');
    expect(s.dynamic['edition-list']).toHaveLength(1);
    expect(s.hidden).not.toContain('exit');
  });
});
