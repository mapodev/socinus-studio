/** Shortcuts overview (PLAN-1.0.0 §4.3 no. 3): conflict check, printable keys, the PDF data. */
import { beforeAll, describe, expect, it } from 'vitest';
import { listActions, registerAction } from '../../app/actions';
import { menuEntries } from '../../app/palette/menuItems';
import { installMenuActions } from '../../app/menu/menuActions';
import '../../app/appearance/focusMode';
import { canonicalKeys, findConflicts, shortcutsOutsideMenu, printableKeys, shortcutsPdfData } from './overview';
import './texts';

beforeAll(() => installMenuActions());

describe('conflict check', () => {
  it('reads mod and ctrl as one key off macOS, as two on macOS', () => {
    expect(canonicalKeys('mod+shift+N', 'mac')).toBe('meta+shift+n');
    expect(canonicalKeys('shift+mod+n', 'mac')).toBe('meta+shift+n');
    expect(canonicalKeys('ctrl+tab', 'other')).toBe(canonicalKeys('mod+tab', 'other'));
    expect(canonicalKeys('ctrl+tab', 'mac')).not.toBe(canonicalKeys('mod+tab', 'mac'));
    expect(canonicalKeys('mod+=', 'other')).toBe('ctrl+=');
    expect(canonicalKeys('mod+alt+', 'mac')).toBe('meta+alt++');
  });

  it.each(['mac', 'other'] as const)('finds no conflict in the shipped model on %s', (plat) => {
    expect(findConflicts(plat, 'de')).toEqual([]);
  });

  it('flags a shortcut that two commands claim, with both labels', () => {
    registerAction('test-clash', { labelKey: 'action.palette', keys: 'mod+shift+e', run: () => undefined });
    try {
      const clash = findConflicts('mac', 'en').find((c) => c.combo === 'meta+shift+e');
      expect(clash?.entries.map((e) => e.action).sort()).toEqual(['compare', 'test-clash']);
      expect(clash?.entries.find((e) => e.action === 'compare')?.label).toBe('Bible › Compare Editions');
    } finally {
      // No unregistering: take the keys away again, so later tests see the shipped model.
      registerAction('test-clash', { labelKey: 'action.palette', run: () => undefined });
    }
  });

  it('lists the shortcuts that have no menu entry', () => {
    for (const plat of ['mac', 'other'] as const) {
      const rows = shortcutsOutsideMenu(plat, 'en');
      expect(rows.length).toBeGreaterThan(0);
      expect(rows.every((r) => r.keys && r.label)).toBe(true);
      // None of them is a menu command, and every action with keys but no menu entry is listed.
      const inMenu = new Set(menuEntries(plat).map((e) => e.action));
      expect(rows.filter((r) => inMenu.has(r.id.slice(2)))).toEqual([]);
      expect(rows.map((r) => r.id)).toContain('a-reading-ruler');
      const keyed = listActions().filter(([id, d]) => d.keys && !inMenu.has(id) && id !== 'test-clash');
      expect(rows.map((r) => r.id).filter((id) => id !== 'a-test-clash').sort()).toEqual(keyed.map(([id]) => `a-${id}`).sort());
    }
  });
});

describe('print', () => {
  it('spells out the modifiers the PDF fonts lack', () => {
    expect(printableKeys('⇧⌘N')).toBe('Shift+Cmd+N');
    expect(printableKeys('⌃⇧⇥')).toBe('Ctrl+Shift+Tab');
    expect(printableKeys('⌥↩')).toBe('Option+Return');
    expect(printableKeys('↩ · ⇧↩')).toBe('Return · Shift+Return');
    expect(printableKeys('← →')).toBe('← →');
    expect(printableKeys('Ctrl+Shift+N')).toBe('Ctrl+Shift+N');
    expect(printableKeys('⌘')).toBe('Cmd');
  });

  it('makes a document with a heading per menu and a line per shortcut, without ⌘ ⌥ ⌃', () => {
    const data = shortcutsPdfData([{ title: 'Datei', rows: [{ label: 'Neue Notiz', keys: '⌘N' }, { label: 'Fokusmodus', keys: '⌥⌘F' }] }], 'de', 'mac');
    expect(data.title).toBe('Tastenkürzel – Socinus Studio');
    expect(data.subtitle).toBe('macOS');
    expect(data.blocks).toEqual([
      { kind: 'heading', level: 2, text: 'Datei' },
      { kind: 'bullet', level: 1, text: 'Cmd+N — Neue Notiz' },
      { kind: 'bullet', level: 1, text: 'Option+Cmd+F — Fokusmodus' },
    ]);
    expect(JSON.stringify(data)).not.toMatch(/[⌘⌥⌃]/);
  });
});
