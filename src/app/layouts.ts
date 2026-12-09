/**
 * Mitgelieferte Layouts („Studienplätze“) und Speichern eigener Layouts.
 * Ein Layout ist eine Funktion, die den leeren Arbeitsbereich aufbaut; eigene Layouts sind
 * dockview-JSON im lokalen Speicher.
 */
import type { DockviewApi, SerializedDockview } from 'dockview-react';
import { translate } from './i18n';
import { useSettings } from './store';
import { sanitizeLayout } from './session';

export interface LayoutPreset {
  id: string;
  titleKey: string;
  build: (api: DockviewApi) => void;
}

function title(key: string): string {
  return translate(useSettings.getState().uiLang, key);
}

export const PRESETS: LayoutPreset[] = [
  {
    id: 'study',
    titleKey: 'layout.study',
    build: (api) => {
      api.addPanel({ id: 'home-main', component: 'home', title: title('panel.home'), params: {} });
      api.addPanel({
        id: 'reader-main',
        component: 'reader',
        title: title('panel.reader'),
        params: { group: 'A' },
        position: { referencePanel: 'home-main', direction: 'within' },
      });
      api.addPanel({
        id: 'lexicon-main',
        component: 'lexicon',
        title: title('panel.lexicon'),
        params: { group: 'A' },
        position: { referencePanel: 'reader-main', direction: 'right' },
      });
    },
  },
  {
    id: 'parallel',
    titleKey: 'layout.parallel',
    build: (api) => {
      api.addPanel({ id: 'reader-1', component: 'reader', title: title('panel.reader'), params: { group: 'A', version: 'LUT1912' } });
      api.addPanel({ id: 'reader-2', component: 'reader', title: title('panel.reader'), params: { group: 'A', version: 'RNT1630' }, position: { referencePanel: 'reader-1', direction: 'right' } });
      api.addPanel({ id: 'reader-3', component: 'reader', title: title('panel.reader'), params: { group: 'A', version: 'KJV' }, position: { referencePanel: 'reader-2', direction: 'right' } });
    },
  },
];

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

export function applyPreset(api: DockviewApi, id: string): void {
  const preset = PRESETS.find((p) => p.id === id);
  if (!preset) return;
  api.clear();
  preset.build(api);
}

export interface SavedLayout {
  name: string;
  json: SerializedDockview;
}

export function listSaved(): SavedLayout[] {
  try {
    return JSON.parse(localStorage.getItem(SAVED) ?? '[]') as SavedLayout[];
  } catch {
    return [];
  }
}

export function saveNamed(api: DockviewApi, name: string): void {
  const rest = listSaved().filter((l) => l.name !== name);
  localStorage.setItem(SAVED, JSON.stringify([...rest, { name, json: api.toJSON() }]));
}
