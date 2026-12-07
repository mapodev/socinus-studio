/**
 * Mitgelieferte Layouts („Studienplätze“) und Speichern eigener Layouts.
 * Ein Layout ist eine Funktion, die den leeren Arbeitsbereich aufbaut; eigene Layouts sind
 * dockview-JSON im lokalen Speicher.
 */
import type { DockviewApi, SerializedDockview } from 'dockview-react';
import { translate } from './i18n';
import { useSettings } from './store';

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
      api.addPanel({ id: 'reader-main', component: 'reader', title: title('panel.reader'), params: { group: 'A' } });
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

export function restoreCurrent(api: DockviewApi): boolean {
  const raw = localStorage.getItem(KEY);
  if (!raw) return false;
  try {
    api.fromJSON(JSON.parse(raw) as SerializedDockview);
    return api.panels.length > 0;
  } catch {
    return false;
  }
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
