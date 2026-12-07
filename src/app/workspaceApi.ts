/** Zugriff auf den Arbeitsbereich von überall (Befehlspalette, Panels): Panels öffnen, Layouts. */
import type { DockviewApi } from 'dockview-react';
import { panelDef, type PanelParams } from '../panels/registry';
import { translate } from './i18n';
import { useSettings } from './store';
import { recordWork } from './recent';

let dock: DockviewApi | null = null;

export function setDockApi(api: DockviewApi | null): void {
  dock = api;
}

export function getDockApi(): DockviewApi | null {
  return dock;
}

let counter = 0;

/** Öffnet ein Panel; mit `reuse` wird ein vorhandenes gleicher Art aktiviert und aktualisiert. */
export function openPanel(kind: string, params: PanelParams = {}, opts: { reuse?: boolean; position?: 'right' | 'below' | 'within' } = {}): void {
  if (!dock) return;
  const def = panelDef(kind);
  if (!def) return;
  if (opts.reuse) {
    const existing = dock.panels.find((p) => p.api.component === kind);
    if (existing) {
      existing.api.updateParameters({ ...(existing.params ?? {}), ...params });
      existing.api.setActive();
      return;
    }
  }
  const active = dock.activePanel;
  counter += 1;
  dock.addPanel({
    id: `${kind}-${Date.now()}-${counter}`,
    component: kind,
    title: translate(useSettings.getState().uiLang, def.titleKey),
    params: { group: def.linkable ? 'A' : null, ...params },
    position: active
      ? { referencePanel: active.id, direction: opts.position === 'below' ? 'below' : opts.position === 'within' ? 'within' : 'right' }
      : undefined,
  });
}

/** Opens a work (panel `work`, an existing one is reused), optionally at a block. */
export function openWork(workId: number, blockId?: number): void {
  recordWork(workId, blockId ?? null);
  openPanel('work', { workId, blockId: blockId ?? null, sectionId: null, nav: Date.now() }, { reuse: true });
}
