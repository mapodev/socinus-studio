/**
 * Menu ↔ one-box parity (PLAN-1.0.0 §4.2 PT1): every menu entry is reachable in ⌘K, as its action
 * (`action-<id>`), its panel (`open-<panel>` for `panel-<panel>` actions) or, for actions the box
 * does not list itself (`hidden`: reader navigation, reader modes, exports of the active panel …),
 * as a menu item (`menu-<action>`). An item shows only while its menu entry is enabled, carries
 * the menu path as hint, and is found by the entry's label in German, English and Polish.
 * `parity.test.ts` checks the model against this list and the deny-list below.
 */
import { formatKeys, listActions, runAction } from '../actions';
import { translate, UI_LANGS, type UiLang } from '../i18n';
import { MARK_CLEAR_ID, MARK_COLOR_IDS, MARK_UNDERLINE_ID } from '../menu/markKeys';
import { MENUS, actionOf, keysFor, labelText, shownOn, type DynamicSource, type ItemNode, type Label, type MenuNode, type Plat, type RoleNode } from '../menu/model';
import { isEnabled, type MenuEnv } from '../menu/state';
import type { PaletteItem } from './sources';

/** Menu entries (node ids) that stay out of the one box, each with its reason. */
export const PALETTE_DENY: Readonly<Record<string, string>> = {
  palette: 'opens the one box itself',
  cut: 'edits the focused field, and the box’s own input holds the focus',
  copy: 'edits the focused field, and the box’s own input holds the focus',
  paste: 'edits the focused field, and the box’s own input holds the focus',
  'select-all': 'edits the focused field, and the box’s own input holds the focus',
  'copy-cited': 'acts on the reader’s text selection, which the box’s input replaces',
  'copy-footnote': 'acts on the reader’s text selection, which the box’s input replaces',
  ...Object.fromEntries([...MARK_COLOR_IDS, MARK_UNDERLINE_ID, MARK_CLEAR_ID].map((id) => [id, 'acts on the reader’s text selection, which the box’s input replaces'])),
  services: 'macOS application role',
  hide: 'macOS application role',
  'hide-others': 'macOS application role',
  'show-all': 'macOS application role',
  front: 'macOS application role',
  quit: 'quitting stays with the menu and its shortcut',
  exit: 'quitting stays with the menu and its shortcut',
};

/**
 * Runtime lists of the menus (`dynamic` nodes, `menu/dynamic.ts`) and how the one box covers them:
 * by its own items, or not at all, with the reason.
 */
export const PALETTE_DYNAMIC: Readonly<Record<DynamicSource, string>> = {
  savedLayouts: 'covered: one item per saved layout (layout-saved-<name>)',
  dossiers: 'covered: dossiers by title and question (panels/dossier/palette.ts)',
  authors: 'covered: works by their author (panels/library/palette.ts)',
  workLangs: 'covered: works match in every language; the library filters by language',
  recentWorks: 'covered: works by title (panels/library/palette.ts)',
  openPanels: 'covered: open-<panel> items (an open panel is reused or shown)',
  allPanels: 'covered: open-<panel> items',
  history: 'covered: passages typed as references; the history list stays in the Go menu',
  editions: 'excluded: sets the active reader’s edition, which the box’s focus replaces',
  recentDocs: 'excluded: recent documents open from their panels (notes, sermons, decks)',
  deleteLayouts: 'excluded: deleting a layout stays a deliberate menu action',
  bookmarks: 'excluded: the bookmarks panel lists and searches them',
  windows: 'excluded: switching windows stays with the Window menu and the system',
  moveTargets: 'excluded: moves the active panel, which the box’s focus replaces',
  sessions: 'excluded: recent sessions open from the File menu',
  linkTargets: 'excluded: links the active panel, which the box’s focus replaces',
};

export interface MenuEntry {
  node: ItemNode | RoleNode;
  action: string;
  /** Labels of the top-level menu and the submenus above the entry. */
  path: readonly Label[];
}

/** Every item and role shown on `plat`, with its menu path, in menu order. */
export function menuEntries(plat: Plat): MenuEntry[] {
  const out: MenuEntry[] = [];
  const visit = (nodes: readonly MenuNode[], path: readonly Label[]) => {
    for (const n of nodes) {
      if (!shownOn(n, plat)) continue;
      if (n.kind === 'submenu') visit(n.items, [...path, n.label]);
      else if (n.kind === 'item' || n.kind === 'role') out.push({ node: n, action: actionOf(n), path });
    }
  };
  for (const m of MENUS) if (shownOn(m, plat)) visit(m.items, [m.label]);
  return out;
}

const plain = (label: Label, lang: UiLang) => labelText(label, lang).replace(/\s*…$/, '');

/** "Bibel › Ausgabe" — where the entry lives in the menu bar. */
export function menuPath(entry: MenuEntry, lang: UiLang): string {
  return entry.path.map((l) => plain(l, lang)).join(' › ');
}

/** The entry's label, alone and with its path, in every UI language: one phrase per line (`rank.ts`). */
export function menuKeywords(entry: MenuEntry): string {
  return UI_LANGS.flatMap((l) => [plain(entry.node.label, l), `${menuPath(entry, l)} › ${plain(entry.node.label, l)}`]).join('\n');
}

/** Whether the entry is usable now (its `requires` panel exists, its action is registered, it is enabled). */
export function entryAvailable(entry: MenuEntry, env: MenuEnv): boolean {
  const n = entry.node;
  if (n.kind === 'item' && n.requires && !n.requires.some((p) => env.isPanel(p))) return false;
  if (!env.hasAction(entry.action)) return false;
  return n.kind === 'role' || isEnabled(n.enabled, env);
}

/**
 * The menu entries of every action (by action id), in menu order; the first one gives hint and
 * state. Denied entries are left out: their labels must not find another entry's action (the
 * macOS roles "Hide" or "Show All" would otherwise find "Minimize").
 */
export function entriesByAction(plat: Plat): Map<string, MenuEntry[]> {
  const map = new Map<string, MenuEntry[]>();
  for (const e of menuEntries(plat)) {
    if (PALETTE_DENY[e.node.id]) continue;
    map.set(e.action, [...(map.get(e.action) ?? []), e]);
  }
  return map;
}

/**
 * The menu entries whose action the box does not list on its own (hidden actions), one item per
 * action. They run after the box has closed and handed the focus back, so the active panel (a
 * reader, a document) receives them as it would from the menu.
 */
export function menuOnlyItems(lang: UiLang, plat: Plat, env: MenuEnv): PaletteItem[] {
  const hidden = new Set(listActions().flatMap(([id, def]) => (def.hidden ? [id] : [])));
  const all = entriesByAction(plat);
  const seen = new Set<string>();
  const items: PaletteItem[] = [];
  for (const e of menuEntries(plat)) {
    if (PALETTE_DENY[e.node.id] || !hidden.has(e.action) || e.action.startsWith('panel-') || seen.has(e.action)) continue;
    if (!entryAvailable(e, env)) continue;
    seen.add(e.action);
    const keys = keysFor(e.node.keys, plat);
    const checked = e.node.kind === 'item' && e.node.check ? env.checked.has(e.node.check) : false;
    items.push({
      id: `menu-${e.action}`,
      label: plain(e.node.label, lang),
      hint: checked ? `${menuPath(e, lang)} · ✓` : menuPath(e, lang),
      keywords: (all.get(e.action) ?? [e]).map(menuKeywords).join('\n'),
      shortcut: keys ? formatKeys(keys, plat === 'mac') : undefined,
      section: 'command',
      run: () => void setTimeout(() => runAction(e.action), 0),
    });
  }
  return items;
}

/** Phrases that find an action: its own keywords, its label in every language, its menu entries' labels and paths. */
export function actionKeywords(own: string | undefined, entries: readonly MenuEntry[], labelKey: string): string {
  const labels = UI_LANGS.map((l) => translate(l, labelKey));
  return [own ?? '', ...labels, ...entries.map(menuKeywords)].filter(Boolean).join('\n');
}
