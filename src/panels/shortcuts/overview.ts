/**
 * Shortcuts overview, pure part (PLAN-1.0.0 §4.2 PT1): the conflict check (one key combination
 * bound to two different commands on a platform: the menu model plus actions with keys of their
 * own) and the printable PDF of the overview (template `document`). The PDF fonts have no ⌘ ⌥ ⌃
 * glyphs, so the printed keys spell the modifiers out ("Shift+Cmd+N").
 */
import { listActions } from '../../app/actions';
import { translate, type UiLang } from '../../app/i18n';
import { keysFor, labelText, type Plat } from '../../app/menu/model';
import { menuEntries, menuPath } from '../../app/palette/menuItems';
import type { PdfData, PdfDocBlock } from '../../ipc/pdf';

/** One key combination with the commands bound to it. */
export interface Conflict {
  /** Canonical form ("meta+shift+n"). */
  combo: string;
  /** Keys as written in the model ("mod+shift+n"). */
  keys: string;
  entries: { id: string; action: string; label: string }[];
}

/** "mod+shift+N" → "meta+shift+n" on macOS, "ctrl+shift+n" elsewhere (mod and ctrl are one key there). */
export function canonicalKeys(keys: string, plat: Plat): string {
  const parts = keys.toLowerCase().split('+');
  const key = keys.endsWith('+') ? '+' : parts.pop()!;
  const mods = new Set<string>();
  for (const m of parts.filter(Boolean)) {
    if (m === 'mod') mods.add(plat === 'mac' ? 'meta' : 'ctrl');
    else mods.add(m);
  }
  return [...['ctrl', 'meta', 'alt', 'shift'].filter((m) => mods.has(m)), key].join('+');
}

/** Actions with a shortcut of their own but no menu entry (reading ruler, …), as model keys. */
export function shortcutsOutsideMenu(plat: Plat, lang: UiLang): { id: string; label: string; keys: string }[] {
  const inMenu = new Set(menuEntries(plat).map((e) => e.action));
  return listActions().flatMap(([id, def]) => (def.keys && !inMenu.has(id) ? [{ id: `a-${id}`, label: translate(lang, def.labelKey), keys: def.keys }] : []));
}

/** Key combinations bound to more than one command on `plat` (none in the shipped model). */
export function findConflicts(plat: Plat, lang: UiLang): Conflict[] {
  const byCombo = new Map<string, Conflict>();
  const add = (keys: string, id: string, action: string, label: string) => {
    const combo = canonicalKeys(keys, plat);
    const c = byCombo.get(combo) ?? { combo, keys, entries: [] };
    if (!c.entries.some((e) => e.action === action)) c.entries.push({ id, action, label });
    byCombo.set(combo, c);
  };
  for (const e of menuEntries(plat)) {
    const keys = keysFor(e.node.keys, plat);
    if (keys) add(keys, e.node.id, e.action, `${menuPath(e, lang)} › ${labelText(e.node.label, lang).replace(/\s*…$/, '')}`);
  }
  // Actions with a shortcut but no menu entry (reading ruler, …) take keys too.
  for (const r of shortcutsOutsideMenu(plat, lang)) add(r.keys, r.id, r.id.slice(2), r.label);
  return [...byCombo.values()].filter((c) => c.entries.length > 1);
}

const MAC_MODS: Record<string, string> = { '⌃': 'Ctrl', '⌥': 'Option', '⇧': 'Shift', '⌘': 'Cmd' };
const MAC_KEYS: Record<string, string> = { '⇥': 'Tab', '↩': 'Return' };

/** A shortcut as shown on screen ("⇧⌘N", "⌥↩ · ⇧↩") in letters the PDF fonts have ("Shift+Cmd+N"). */
export function printableKeys(shown: string): string {
  return shown
    .split(/( · | )/)
    .map((token) => {
      if (token === ' · ' || token === ' ') return token;
      const mods: string[] = [];
      let rest = token;
      while (rest.length > 1 && MAC_MODS[rest.charAt(0)]) {
        mods.push(MAC_MODS[rest.charAt(0)]!);
        rest = rest.slice(1);
      }
      if (MAC_MODS[rest]) rest = MAC_MODS[rest]!;
      return [...mods, MAC_KEYS[rest] ?? rest].join('+');
    })
    .join('');
}

export interface PrintGroup {
  title: string;
  rows: { label: string; keys: string }[];
}

/** The overview as a `document` PDF: a heading per menu, one line per shortcut. */
export function shortcutsPdfData(groups: readonly PrintGroup[], lang: UiLang, plat: Plat): PdfData {
  const blocks: PdfDocBlock[] = [];
  for (const g of groups) {
    blocks.push({ kind: 'heading', level: 2, text: g.title });
    for (const r of g.rows) blocks.push({ kind: 'bullet', level: 1, text: `${printableKeys(r.keys)} — ${r.label}` });
  }
  return {
    title: translate(lang, 'shortcuts.pdf.title'),
    subtitle: translate(lang, plat === 'mac' ? 'shortcuts.pdf.mac' : 'shortcuts.pdf.other'),
    passages: [],
    versions: [],
    blocks,
  };
}
