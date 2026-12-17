/** Workspace layout of a task start (FEATURES L05): the task's panels, linked panels on group A. */
import type { AddPanelOptions, DockviewApi } from 'dockview-react';
import { panelDef } from '../../panels/registry';
import { translate, type UiLang } from '../i18n';
import type { TaskDef } from './model';

/** The panels of a task's layout as dockview `addPanel` options (in order). */
export function layoutPanels(def: TaskDef, input: string, lang: UiLang, stamp: number): AddPanelOptions[] {
  const ids = def.layout.map((s, i) => `${s.panel}-task${i}-${stamp}`);
  return def.layout.map((slot, i) => {
    const p = panelDef(slot.panel);
    if (!p) throw new Error(`task ${def.id}: unknown panel ${slot.panel}`);
    const options: AddPanelOptions = {
      id: ids[i]!,
      component: slot.panel,
      title: translate(lang, p.titleKey),
      params: { group: p.linkable ? 'A' : null, ...(slot.params?.(input) ?? {}) },
    };
    if (slot.position) options.position = { referencePanel: ids[slot.position.ref]!, direction: slot.position.direction };
    return options;
  });
}

/** Replaces the window's panels with the task's layout and activates its focus panel. */
export function buildTaskLayout(api: DockviewApi, def: TaskDef, input: string, lang: UiLang, stamp = Date.now()): void {
  const panels = layoutPanels(def, input, lang, stamp);
  api.clear();
  for (const p of panels) api.addPanel(p);
  api.getPanel(panels[def.focus]!.id)?.api.setActive();
}
