/**
 * Menu state: what the menus need to know about the running app (active panel, reader state,
 * runtime lists) and the resolver that turns the model into the menu tree for one platform and
 * language — checkmarks, enabled state, hidden entries and dynamic entries filled in. The in-app
 * menu bar renders this tree; on macOS it is condensed into a `NativeMenuState` for Rust.
 */
import { create } from 'zustand';
import type { UiLang } from '../i18n';
import {
  MENUS,
  actionOf,
  keysFor,
  labelText,
  mnemonic,
  shownOn,
  walk,
  type DynamicSource,
  type EnableKey,
  type MenuNode,
  type Plat,
  type Role,
} from './model';

export type ReaderMode = 'read' | 'parallel' | 'interlinear';

/** Context published by the shell and the active reader. */
export interface MenuContext {
  /** Component kind of the active dock panel (`reader`, `notes` …), null without panels. */
  activeKind: string | null;
  panelCount: number;
  /** State of the active reader (only meaningful while `activeKind === 'reader'`). */
  readerMode: ReaderMode | null;
  readerVersion: string | null;
  readerSelection: boolean;
  /** The active reader marks differences against a base edition (CW1b). */
  readerDiff: boolean;
  canBack: boolean;
  canForward: boolean;
  /** The active document panel shows a document (not its list). */
  docOpen: boolean;
  /** App undo/redo of this window (`src/app/undo/store.ts`). */
  canUndo: boolean;
  canRedo: boolean;
  /** A text field or editor has focus: Undo/Redo act on its typing (`src/app/undo/keys.ts`). */
  editing: boolean;
}

export const EMPTY_CONTEXT: MenuContext = {
  activeKind: null,
  panelCount: 0,
  readerMode: null,
  readerVersion: null,
  readerSelection: false,
  readerDiff: false,
  canBack: false,
  canForward: false,
  docOpen: false,
  canUndo: false,
  canRedo: false,
  editing: false,
};

export const useMenuContext = create<MenuContext & { patch: (p: Partial<MenuContext>) => void }>()((set) => ({
  ...EMPTY_CONTEXT,
  patch: (p) =>
    set((s) => {
      for (const k of Object.keys(p) as (keyof MenuContext)[]) if (s[k] !== p[k]) return p;
      return s;
    }),
}));

/** A runtime entry; `id` is "<kind>:<key>" and runs through `runDynamic`. */
export interface DynEntry {
  id: string;
  label: string;
  checked?: boolean;
  radio?: boolean;
  /** A group (submenu) of entries instead of a runnable entry. */
  items?: DynEntry[];
}

/** Everything the resolver reads besides the model. */
export interface MenuEnv {
  ctx: MenuContext;
  /** `check` keys that are on (theme:dark, set:versePerLine, mode:read, rail …). */
  checked: ReadonlySet<string>;
  /** Whether the group-A word focus is set (word study entries). */
  hasWord: boolean;
  isPanel: (id: string) => boolean;
  hasAction: (id: string) => boolean;
  dynamic: (source: DynamicSource) => DynEntry[];
  /** Labels replacing the model's, by item id ("Undo Delete Highlight"). */
  labels?: Readonly<Record<string, string>>;
}

export interface RItem {
  kind: 'item';
  id: string;
  label: string;
  action: string;
  keys?: string;
  enabled: boolean;
  checked?: boolean;
  radio?: boolean;
  role?: Role;
  /** Shortcut handled by the web view itself (shown only). */
  native?: boolean;
  /** Runtime entry (run through `runDynamic`). */
  dynamic?: boolean;
}

export interface RSub {
  kind: 'submenu';
  id: string;
  label: string;
  enabled: boolean;
  items: RNode[];
}

export interface RSep {
  kind: 'sep';
}

export type RNode = RItem | RSub | RSep;

export interface RMenu {
  id: string;
  label: string;
  mnemonic: string | null;
  items: RNode[];
}

const DOC_KINDS = new Set(['notes', 'study', 'sermon']);

export function isEnabled(key: EnableKey | undefined, env: MenuEnv): boolean {
  const c = env.ctx;
  const reader = c.activeKind === 'reader';
  switch (key) {
    case undefined:
      return true;
    case 'reader':
      return reader;
    case 'selection':
      return reader && c.readerSelection;
    case 'doc':
      return c.activeKind != null && DOC_KINDS.has(c.activeKind) && c.docOpen;
    case 'slides':
      return c.activeKind === 'slides';
    case 'word':
      return env.hasWord;
    case 'back':
      return reader && c.canBack;
    case 'forward':
      return reader && c.canForward;
    case 'panel':
      return c.activeKind != null;
    case 'panels':
      return c.panelCount > 0;
    case 'windows':
      return env.dynamic('windows').length > 1;
    case 'undo':
      return c.editing || c.canUndo;
    case 'redo':
      return c.editing || c.canRedo;
  }
}

/** Drops leading, trailing and doubled separators. */
export function tidySeparators(nodes: RNode[]): RNode[] {
  const out: RNode[] = [];
  for (const n of nodes) {
    if (n.kind === 'sep' && (out.length === 0 || out[out.length - 1]!.kind === 'sep')) continue;
    out.push(n);
  }
  while (out.length > 0 && out[out.length - 1]!.kind === 'sep') out.pop();
  return out;
}

function dynNodes(entries: DynEntry[]): RNode[] {
  return entries.map((e): RNode =>
    e.items
      ? { kind: 'submenu', id: e.id, label: e.label, enabled: e.items.length > 0, items: dynNodes(e.items) }
      : { kind: 'item', id: e.id, label: e.label, action: e.id, enabled: true, checked: e.checked, radio: e.radio, dynamic: true },
  );
}

function resolveNodes(nodes: readonly MenuNode[], plat: Plat, lang: UiLang, env: MenuEnv): RNode[] {
  const out: RNode[] = [];
  for (const n of nodes) {
    if (!shownOn(n, plat)) continue;
    switch (n.kind) {
      case 'sep':
        out.push({ kind: 'sep' });
        break;
      case 'dynamic': {
        const entries = env.dynamic(n.source);
        if (entries.length === 0) out.push({ kind: 'item', id: n.id, label: labelText(n.empty, lang), action: '', enabled: false });
        else out.push(...dynNodes(entries));
        break;
      }
      case 'submenu': {
        const items = tidySeparators(resolveNodes(n.items, plat, lang, env));
        if (items.length === 0) break;
        out.push({ kind: 'submenu', id: n.id, label: labelText(n.label, lang), enabled: isEnabled(n.enabled, env), items });
        break;
      }
      case 'role':
        out.push({
          kind: 'item',
          id: n.id,
          label: labelText(n.label, lang),
          action: n.action,
          keys: keysFor(n.keys, plat),
          enabled: true,
          role: n.role,
          native: n.native,
        });
        break;
      case 'item': {
        if (n.requires && !n.requires.some((p) => env.isPanel(p))) break;
        const action = actionOf(n);
        if (!env.hasAction(action)) break;
        out.push({
          kind: 'item',
          id: n.id,
          label: env.labels?.[n.id] ?? labelText(n.label, lang),
          action,
          keys: keysFor(n.keys, plat),
          enabled: isEnabled(n.enabled, env),
          ...(n.check ? { checked: env.checked.has(n.check), radio: n.radio } : {}),
        });
        break;
      }
    }
  }
  return out;
}

/** The menu bar for a platform and language. */
export function resolveMenus(plat: Plat, lang: UiLang, env: MenuEnv): RMenu[] {
  return MENUS.filter((m) => shownOn(m, plat))
    .map((m) => ({ id: m.id, label: labelText(m.label, lang), mnemonic: mnemonic(m.label, lang), items: tidySeparators(resolveNodes(m.items, plat, lang, env)) }))
    .filter((m) => m.items.length > 0);
}

/** What Rust needs besides `menu.json` to build the macOS menu (see `src-tauri/src/menu.rs`). */
export interface NativeMenuState {
  lang: UiLang;
  hidden: string[];
  disabled: string[];
  checked: string[];
  dynamic: Record<string, DynEntry[]>;
  /** Labels replacing the model's (`MenuEnv.labels`). */
  labels: Record<string, string>;
}

/** Condenses the resolved state of the macOS model for Rust. */
export function nativeState(lang: UiLang, env: MenuEnv): NativeMenuState {
  const hidden: string[] = [];
  const disabled: string[] = [];
  const checked: string[] = [];
  const dynamic: Record<string, DynEntry[]> = {};
  for (const menu of MENUS) {
    if (!shownOn(menu, 'mac')) continue;
    for (const n of walk(menu.items)) {
      if (!shownOn(n, 'mac')) continue;
      if (n.kind === 'dynamic') dynamic[n.id] = env.dynamic(n.source);
      else if (n.kind === 'item') {
        if ((n.requires && !n.requires.some((p) => env.isPanel(p))) || !env.hasAction(actionOf(n))) hidden.push(n.id);
        else {
          if (!isEnabled(n.enabled, env)) disabled.push(n.id);
          if (n.check && env.checked.has(n.check)) checked.push(n.id);
        }
      } else if (n.kind === 'submenu' && !isEnabled(n.enabled, env)) disabled.push(n.id);
    }
  }
  return { lang, hidden, disabled, checked, dynamic, labels: { ...env.labels } };
}
