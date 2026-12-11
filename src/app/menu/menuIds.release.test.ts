/**
 * Release check of the menu model's ids: every entry that triggers an action resolves to a
 * registered action, ids are unique (menu entries, top-level menus, actions), and every entry
 * has a real label in German, English and Polish.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { translate, type UiLang } from '../i18n';
import { PANELS } from '../../panels/registry';

// Records every registerAction call made through the module export (menu actions, feature modules).
const registered = vi.hoisted(() => [] as string[]);
/** Ids registered over an existing action with a different handler (key sync re-registers with the same handler). */
const overridden = vi.hoisted(() => [] as string[]);
vi.mock('../actions', async (importOriginal) => {
  const real = await importOriginal<typeof import('../actions')>();
  return {
    ...real,
    registerAction: (id: string, def: Parameters<typeof real.registerAction>[1]) => {
      registered.push(id);
      const before = real.actionDef(id);
      if (before && before.run !== def.run) overridden.push(id);
      real.registerAction(id, def);
    },
  };
});

import { actionDef, listActions } from '../actions';
import { installMenuActions } from './menuActions';
import { actionOf, allEntries, labelText, MENUS, walk } from './model';
import '../appearance/focusMode';

const LANGS: UiLang[] = ['de', 'en', 'pl'];
const SRC = fileURLToPath(new URL('../../', import.meta.url));

beforeAll(() => installMenuActions());

/** Ids of every node of the model (items, roles, submenus, dynamic entries), without separators. */
function nodeIds(): string[] {
  return MENUS.flatMap((m) => [...walk(m.items)].flatMap((n) => (n.kind === 'sep' ? [] : [n.id])));
}

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = `${dir}${e.name}`;
    if (e.isDirectory()) return sourceFiles(`${p}/`);
    return /\.tsx?$/.test(e.name) && !/\.test\.tsx?$/.test(e.name) ? [p] : [];
  });
}

describe('menu ids', () => {
  it('keeps top-level menu ids apart from entry ids (both become "menu.<id>" texts)', () => {
    const all = [...MENUS.map((m) => m.id), ...nodeIds()];
    expect(all.filter((id, i) => all.indexOf(id) !== i)).toEqual([]);
  });

  it('keeps every id usable as a text key and a native event payload (no ":" which marks runtime entries)', () => {
    for (const id of [...MENUS.map((m) => m.id), ...nodeIds()]) expect(id, id).toMatch(/^[a-zA-Z][a-zA-Z0-9-]*$/);
  });

  it('lets entries share an action only when the entry names it explicitly', () => {
    const byAction = new Map<string, string[]>();
    for (const { node } of allEntries()) byAction.set(actionOf(node), [...(byAction.get(actionOf(node)) ?? []), node.id]);
    for (const [action, ids] of byAction) {
      if (ids.length < 2) continue;
      const implicit = ids.filter((id) => id === action);
      // At most one entry owns the action by id; the others point at it with `action`.
      expect(implicit.length, `${action}: ${ids.join(', ')}`).toBeLessThanOrEqual(1);
    }
  });
});

describe('menu entries and actions', () => {
  it('resolves the action of every entry that is not waiting for a panel', () => {
    const missing = allEntries()
      .filter(({ node }) => !(node.kind === 'item' && node.requires))
      .filter(({ node }) => actionDef(actionOf(node)) == null)
      .map(({ node }) => `${node.id} -> ${actionOf(node)}`);
    expect(missing).toEqual([]);
  });

  it('points every entry that waits for a panel at the "panel-<id>" action of one of its required panels', () => {
    const waiting = allEntries().filter(({ node }) => node.kind === 'item' && node.requires);
    expect(waiting.length).toBeGreaterThan(20);
    for (const { node } of waiting) {
      if (node.kind !== 'item') continue;
      const action = actionOf(node);
      expect(action, node.id).toMatch(/^panel-/);
      expect(node.requires, node.id).toContain(action.slice('panel-'.length));
    }
  });

  it('has a registered panel for every panel an entry requires, so no entry stays hidden for good', () => {
    const panelIds = new Set(PANELS.map((p) => p.id));
    const dead = allEntries().flatMap(({ node }) => (node.kind === 'item' ? (node.requires ?? []).filter((p) => !panelIds.has(p)).map((p) => `${node.id} requires ${p}`) : []));
    expect(dead).toEqual([]);
  });

  it('registers a "panel-<id>" action for every panel, so required entries resolve once the panel exists', () => {
    for (const p of PANELS) expect(actionDef(`panel-${p.id}`), p.id).toBeDefined();
    const waiting = allEntries().flatMap(({ node }) => (node.kind === 'item' && node.requires ? [actionOf(node)] : []));
    for (const a of waiting) expect(actionDef(a), a).toBeDefined();
  });

  it('has no panel registered twice (that would hide one of them)', () => {
    const ids = PANELS.map((p) => p.id);
    expect(ids.filter((id, i) => ids.indexOf(id) !== i)).toEqual([]);
  });

  it('labels every action the one box offers in German, English and Polish through its label key', () => {
    const raw: string[] = [];
    for (const [id, def] of listActions()) {
      if (def.hidden) continue;
      for (const lang of LANGS) {
        const text = translate(lang, def.labelKey);
        if (text === def.labelKey || text.trim() === '') raw.push(`${id} (${lang}): ${def.labelKey}`);
      }
    }
    expect(raw).toEqual([]);
  });
});

describe('action ids', () => {
  it('registers each id once, apart from the one deliberate override of "shortcuts"', () => {
    // menuActions.ts re-registers `shortcuts` to open the shortcuts panel instead of the settings tab.
    expect(overridden).toEqual(['shortcuts']);
    expect(registered.length).toBeGreaterThan(100);
  });

  it('writes each literal action id once across the source, apart from the deliberate "shortcuts" override', () => {
    const seen = new Map<string, string[]>();
    for (const file of sourceFiles(SRC)) {
      const text = readFileSync(file, 'utf8');
      for (const m of text.matchAll(/\b(?:registerAction|menuAction)\(\s*'([^']+)'/g)) seen.set(m[1]!, [...(seen.get(m[1]!) ?? []), file.slice(SRC.length)]);
    }
    const dupes = [...seen].filter(([, files]) => files.length > 1).map(([id]) => id);
    expect(dupes).toEqual(['shortcuts']);
    expect(seen.size).toBeGreaterThan(50);
  });
});

describe('menu labels', () => {
  it('gives every entry a real text in German, English and Polish, not its id or a key', () => {
    const bad: string[] = [];
    for (const m of MENUS) {
      for (const n of walk(m.items)) {
        if (n.kind === 'sep') continue;
        const label = n.kind === 'dynamic' ? n.empty : n.label;
        label.forEach((text, i) => {
          const shown = (n.kind === 'dynamic' ? text : labelText(n.label, LANGS[i]!)).trim();
          if (shown === '' || shown === n.id || /^[a-z0-9]+([.:-][a-z0-9]+)+$/.test(shown) || /^menu\./.test(shown)) bad.push(`${n.id} [${LANGS[i]}]: "${text}"`);
        });
      }
    }
    expect(bad).toEqual([]);
  });

  it.each(LANGS)('serves the model label of every entry as its "menu.<id>" text in %s (the one box and shortcuts list use it)', (lang) => {
    const wrong: string[] = [];
    for (const m of MENUS) {
      if (translate(lang, `menu.${m.id}`) !== labelText(m.label, lang)) wrong.push(m.id);
      for (const n of walk(m.items)) {
        if (n.kind === 'sep' || n.kind === 'dynamic') continue;
        if (translate(lang, `menu.${n.id}`) !== labelText(n.label, lang).replace(/\s*…$/, '')) wrong.push(n.id);
      }
    }
    expect(wrong).toEqual([]);
  });

  it('keeps a literal "&" in the label of an entry (only top-level labels use "&" as the Alt mnemonic marker)', () => {
    const lost: string[] = [];
    for (const m of MENUS) {
      for (const n of walk(m.items)) {
        if (n.kind === 'sep' || n.kind === 'dynamic') continue;
        n.label.forEach((text, i) => {
          if (labelText(n.label, LANGS[i]!) !== text) lost.push(`${n.id} [${LANGS[i]}]: "${text}" -> "${labelText(n.label, LANGS[i]!)}"`);
        });
      }
    }
    expect(lost).toEqual([]);
  });
});
