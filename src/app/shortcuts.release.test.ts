/**
 * Release check of every registered keyboard shortcut: no two actions share an accelerator on a
 * platform, the menus agree with the actions they trigger, and the four "F" shortcuts stay apart
 * (⌘F find on page, ⇧⌘F find everywhere, ⇧⌘S search panel, ⌃⌘F full screen, ⌥⌘F focus mode).
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { beforeAll, describe, expect, it } from 'vitest';
import { actionDef, formatKeys, GLOBAL_IN_INPUTS, listActions, matchesKeys } from './actions';
import { installMenuActions, syncModelKeys } from './menu/menuActions';
import { actionOf, allEntries, keysFor, type Plat } from './menu/model';
// Modules that register actions on their own (App imports them before the menus).
import './appearance/focusMode';
import '../panels/modules/ModuleDrop';

type Ev = Parameters<typeof matchesKeys>[1];
const PLATS: Plat[] = ['mac', 'other'];

beforeAll(() => installMenuActions());

/** Synthetic key event; `code` defaults to the physical key of a letter. */
function ev(key: string, mods: { meta?: boolean; ctrl?: boolean; shift?: boolean; alt?: boolean } = {}, code?: string): Ev {
  return {
    key,
    code: code ?? (/^[a-z]$/i.test(key) ? `Key${key.toUpperCase()}` : ''),
    metaKey: !!mods.meta,
    ctrlKey: !!mods.ctrl,
    shiftKey: !!mods.shift,
    altKey: !!mods.alt,
  };
}

/** Accelerator in a platform-independent canonical form: sorted physical modifiers + key. */
function canonical(keys: string, plat: Plat): string {
  const parts = keys.toLowerCase().split('+');
  const key = keys.endsWith('+') ? '+' : parts.pop()!;
  const mods = new Set<string>();
  for (const m of parts.filter(Boolean)) {
    if (m === 'mod') mods.add(plat === 'mac' ? 'meta' : 'ctrl');
    else mods.add(m);
  }
  return [...[...mods].sort(), key].join('+');
}

/** Ids of all actions whose keys match the event on `plat`. */
function matching(plat: Plat, e: Ev): string[] {
  return listActions().filter(([, d]) => d.keys && matchesKeys(d.keys, e, plat === 'mac')).map(([id]) => id);
}

function keysOfActions(plat: Plat): [string, string][] {
  syncModelKeys(plat);
  return listActions().flatMap(([id, d]) => (d.keys ? [[id, d.keys] as [string, string]] : []));
}

describe('registered shortcuts', () => {
  it('has the shortcut set QA counted (more than 55 actions carry keys)', () => {
    expect(keysOfActions('mac').length).toBeGreaterThan(55);
    expect(keysOfActions('other').length).toBeGreaterThan(55);
  });

  it.each(PLATS)('gives no accelerator to two actions on %s, whatever the modifier order or case', (plat) => {
    const seen = new Map<string, string>();
    const clashes: string[] = [];
    for (const [id, keys] of keysOfActions(plat)) {
      const c = canonical(keys, plat);
      const other = seen.get(c);
      if (other) clashes.push(`${other} and ${id} share ${c}`);
      else seen.set(c, id);
    }
    expect(clashes).toEqual([]);
  });

  it.each(PLATS)('never lets one key event trigger two actions on %s', (plat) => {
    const all = keysOfActions(plat);
    const clashes: string[] = [];
    for (const [id, keys] of all) {
      const parts = keys.split('+');
      const key = keys.endsWith('+') ? '+' : parts.pop()!;
      const mods = new Set(parts);
      const e = ev(key.length === 1 ? key : key.replace(/^arrow/, 'Arrow').replace(/^./, (c) => c.toUpperCase()), {
        meta: plat === 'mac' && mods.has('mod'),
        ctrl: plat === 'mac' ? mods.has('ctrl') : mods.has('mod'),
        shift: mods.has('shift'),
        alt: mods.has('alt'),
      });
      const hits = matching(plat, e);
      if (hits.length !== 1 || hits[0] !== id) clashes.push(`${id} (${keys}) -> ${hits.join(',') || 'nothing'}`);
    }
    expect(clashes).toEqual([]);
  });

  it('treats "shift+mod+f" and "mod+shift+f" as the same accelerator', () => {
    expect(canonical('shift+mod+f', 'mac')).toBe(canonical('mod+shift+f', 'mac'));
    expect(canonical('SHIFT+MOD+F', 'other')).toBe(canonical('mod+shift+f', 'other'));
    for (const plat of PLATS) {
      const e = plat === 'mac' ? ev('f', { meta: true, shift: true }) : ev('f', { ctrl: true, shift: true });
      expect(matchesKeys('shift+mod+f', e, plat === 'mac')).toBe(true);
      expect(matchesKeys('mod+shift+f', e, plat === 'mac')).toBe(true);
    }
    expect(formatKeys('shift+mod+f', true)).toBe(formatKeys('mod+shift+f', true));
    expect(formatKeys('shift+mod+f', false)).toBe(formatKeys('mod+shift+f', false));
  });

  it('writes ctrl only as a real modifier on macOS: no non-mac accelerator uses the ctrl modifier, which matchesKeys ignores there', () => {
    const bad = keysOfActions('other').filter(([, k]) => k.split('+').slice(0, -1).includes('ctrl'));
    expect(bad).toEqual([]);
  });

  it('lets function keys act while a field or a picker has the focus: they type nothing', () => {
    // F6 / Shift+F6 cycle the panes of the split view, also right after an edition was picked (Windows, Linux).
    const silent = PLATS.flatMap((plat) => keysOfActions(plat).filter(([id, k]) => /^(shift\+)?f\d+$/.test(k) && !GLOBAL_IN_INPUTS.has(id)).map(([id, k]) => `${plat}: ${id} (${k})`));
    expect(silent).toEqual([]);
    expect(GLOBAL_IN_INPUTS.has('split-next-pane') && GLOBAL_IN_INPUTS.has('split-prev-pane')).toBe(true);
  });

  it('keeps the panel-local paste shortcut of My Books clear of every global action', () => {
    const src = readFileSync(fileURLToPath(new URL('../panels/mybooks/MyBooksPanel.tsx', import.meta.url)), 'utf8');
    const local = /const PASTE_KEYS = '([^']+)'/.exec(src)?.[1];
    expect(local).toBe('mod+shift+v');
    for (const plat of PLATS) {
      const taken = new Set(keysOfActions(plat).map(([, k]) => canonical(k, plat)));
      expect(taken.has(canonical(local!, plat)), plat).toBe(false);
    }
  });

  it('keeps the highlight keys (Alt+1…6 / ⌃⌥1…6) apart from the layout presets (⌘1…9 / Ctrl+1…9)', () => {
    for (const plat of PLATS) {
      const keys = keysOfActions(plat);
      const layouts = keys.filter(([id]) => id.startsWith('layout-')).map(([, k]) => canonical(k, plat));
      const marks = keys.filter(([id]) => id.startsWith('mark-')).map(([, k]) => canonical(k, plat));
      expect(marks.length).toBe(7);
      expect(layouts.length).toBeGreaterThan(0);
      for (const m of marks) expect(layouts).not.toContain(m);
    }
  });
});

describe('menu and actions agree on shortcuts', () => {
  it.each(PLATS)('gives every menu entry\'s action the entry\'s own keys on %s', (plat) => {
    syncModelKeys(plat);
    const wrong: string[] = [];
    for (const { node } of allEntries(plat)) {
      if (node.kind === 'role' && node.native) continue;
      const keys = keysFor(node.keys, plat);
      if (!keys) continue;
      const action = actionOf(node);
      const def = actionDef(action);
      if (!def) continue; // hidden until its panel exists: covered by menuIds.release.test.ts
      if (def.keys !== keys) wrong.push(`${node.id} -> ${action}: menu ${keys}, action ${def.keys ?? 'none'}`);
    }
    expect(wrong).toEqual([]);
  });

  it.each(PLATS)('does not put one action behind two different menu shortcuts on %s', (plat) => {
    const byAction = new Map<string, Set<string>>();
    for (const { node } of allEntries(plat)) {
      if (node.kind === 'role' && node.native) continue; // handled by the OS, only shown
      const keys = keysFor(node.keys, plat);
      if (!keys) continue;
      const set = byAction.get(actionOf(node)) ?? new Set<string>();
      set.add(canonical(keys, plat));
      byAction.set(actionOf(node), set);
    }
    expect([...byAction].filter(([, s]) => s.size > 1).map(([a]) => a)).toEqual([]);
  });

  it('shows every menu shortcut as a symbol on macOS and as words elsewhere', () => {
    for (const { node } of allEntries('mac')) {
      const k = keysFor(node.keys, 'mac');
      if (k) expect(formatKeys(k, true), node.id).not.toMatch(/Ctrl|Alt|Shift|\+[A-Z]/);
    }
    for (const { node } of allEntries('other')) {
      const k = keysFor(node.keys, 'other');
      if (k) expect(formatKeys(k, false), node.id).not.toMatch(/[⌘⇧⌥⌃]/);
    }
  });
});

describe('the F shortcuts stay apart', () => {
  const ID = { findOnPage: 'find-in-panel', findEverywhere: 'find-everywhere', search: 'search', fullscreen: 'fullscreen', focus: 'focus-mode' } as const;

  it('binds ⌘F, ⇧⌘F, ⇧⌘S, ⌃⌘F and ⌥⌘F to five different actions on macOS', () => {
    syncModelKeys('mac');
    expect(matching('mac', ev('f', { meta: true }))).toEqual([ID.findOnPage]);
    expect(matching('mac', ev('f', { meta: true, shift: true }))).toEqual([ID.findEverywhere]);
    expect(matching('mac', ev('s', { meta: true, shift: true }))).toEqual([ID.search]);
    expect(matching('mac', ev('f', { meta: true, ctrl: true }))).toEqual([ID.fullscreen]);
    expect(matching('mac', ev('ƒ', { meta: true, alt: true }, 'KeyF'))).toEqual([ID.focus]);
  });

  it('binds Ctrl+F, Ctrl+Shift+F, Ctrl+Shift+S, F11 and Ctrl+Alt+F to five different actions on Windows/Linux', () => {
    syncModelKeys('other');
    expect(matching('other', ev('f', { ctrl: true }))).toEqual([ID.findOnPage]);
    expect(matching('other', ev('f', { ctrl: true, shift: true }))).toEqual([ID.findEverywhere]);
    expect(matching('other', ev('s', { ctrl: true, shift: true }))).toEqual([ID.search]);
    expect(matching('other', ev('F11'))).toEqual([ID.fullscreen]);
    expect(matching('other', ev('f', { ctrl: true, alt: true }))).toEqual([ID.focus]);
  });

  it('does not let ⌘F match the full-screen or focus-mode binding, nor the reverse (macOS)', () => {
    syncModelKeys('mac');
    const fs = actionDef(ID.fullscreen)!.keys!;
    const focus = actionDef(ID.focus)!.keys!;
    const find = actionDef(ID.findOnPage)!.keys!;
    expect(matchesKeys(fs, ev('f', { meta: true }), true)).toBe(false);
    expect(matchesKeys(focus, ev('f', { meta: true }), true)).toBe(false);
    expect(matchesKeys(find, ev('f', { meta: true, ctrl: true }), true)).toBe(false);
    expect(matchesKeys(find, ev('ƒ', { meta: true, alt: true }, 'KeyF'), true)).toBe(false);
    expect(matchesKeys(fs, ev('ƒ', { meta: true, alt: true }, 'KeyF'), true)).toBe(false);
    expect(matchesKeys(focus, ev('f', { meta: true, ctrl: true }), true)).toBe(false);
  });

  it('does not let ⇧⌘S match find on page, nor ⌘F match the search panel', () => {
    syncModelKeys('mac');
    expect(matchesKeys(actionDef(ID.findOnPage)!.keys!, ev('s', { meta: true, shift: true }), true)).toBe(false);
    expect(matchesKeys(actionDef(ID.search)!.keys!, ev('f', { meta: true }), true)).toBe(false);
    expect(matchesKeys(actionDef(ID.search)!.keys!, ev('f', { meta: true, shift: true }), true)).toBe(false);
  });

  it('shows the five bindings with their usual symbols and names', () => {
    syncModelKeys('mac');
    const mac = (id: string) => formatKeys(actionDef(id)!.keys!, true);
    expect([ID.findOnPage, ID.findEverywhere, ID.search, ID.fullscreen, ID.focus].map(mac)).toEqual(['⌘F', '⇧⌘F', '⇧⌘S', '⌃⌘F', '⌥⌘F']);
    syncModelKeys('other');
    const other = (id: string) => formatKeys(actionDef(id)!.keys!, false);
    expect([ID.findOnPage, ID.findEverywhere, ID.search, ID.fullscreen, ID.focus].map(other)).toEqual(['Ctrl+F', 'Ctrl+Shift+F', 'Ctrl+Shift+S', 'F11', 'Ctrl+Alt+F']);
  });
});
