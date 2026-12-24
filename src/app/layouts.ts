/**
 * The workspace layout of a window: saving and restoring it, and the named layouts the user saved
 * (also listed as "My templates" in the template gallery). The built-in arrangements are workspace
 * templates (`src/app/templates/`); a template builds the empty workspace, saved layouts are dockview
 * JSON in local storage.
 */
import type { DockviewApi, SerializedDockview } from 'dockview-react';
import { sanitizeLayout } from './session';
import { builtinTemplate } from './templates/builtins';

const KEY = 'sozzini.layout.current';
const SAVED = 'sozzini.layouts';

export function saveCurrent(api: DockviewApi): void {
  localStorage.setItem(KEY, JSON.stringify(api.toJSON()));
}

/**
 * Restores the saved workspace; panels of unknown kinds (`known` = registered panel ids) are
 * dropped. Returns false when nothing could be restored (caller applies a preset).
 */
export function restoreCurrent(api: DockviewApi, known: ReadonlySet<string>): boolean {
  const raw = localStorage.getItem(KEY);
  if (!raw) return false;
  try {
    return restoreLayout(api, JSON.parse(raw), known);
  } catch {
    return false;
  }
}

/** Restores a dockview layout (e.g. a window's layout from the session); false if nothing usable. */
export function restoreLayout(api: DockviewApi, raw: unknown, known: ReadonlySet<string>): boolean {
  let layout: ReturnType<typeof sanitizeLayout>;
  try {
    layout = sanitizeLayout(raw, known);
  } catch {
    return false;
  }
  if (!layout) return false;
  let previous: SerializedDockview | null = null;
  try {
    previous = api.panels.length > 0 ? api.toJSON() : null;
    api.fromJSON(layout);
    return api.panels.length > 0;
  } catch {
    // Keep what was there (undo of a layout must not empty the window).
    try {
      if (previous) api.fromJSON(previous);
      else api.clear();
    } catch {
      api.clear();
    }
    return false;
  }
}

/** Forgets the saved workspace and rebuilds the study layout. */
export function resetLayout(api: DockviewApi): void {
  localStorage.removeItem(KEY);
  applyPreset(api, 'study');
}

/** Replaces the panels of the dock with the built-in template `id` (unknown ids change nothing). */
export function applyPreset(api: DockviewApi, id: string): void {
  const template = builtinTemplate(id);
  if (!template) return;
  api.clear();
  template.build(api);
}

export interface SavedLayout {
  name: string;
  json: SerializedDockview;
}

/** The saved layouts in their order; entries that are not a named layout are left out. */
export function listSaved(): SavedLayout[] {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(SAVED) ?? '[]');
    if (!Array.isArray(raw)) return [];
    return raw.filter((l): l is SavedLayout => {
      const o = l as Partial<SavedLayout> | null;
      return typeof o === 'object' && o !== null && typeof o.name === 'string' && o.name.length > 0 && typeof o.json === 'object' && o.json !== null;
    });
  } catch {
    return [];
  }
}

export function saveNamed(api: DockviewApi, name: string): void {
  const rest = listSaved().filter((l) => l.name !== name);
  localStorage.setItem(SAVED, JSON.stringify([...rest, { name, json: api.toJSON() }]));
}
