/** Zugriff auf den Arbeitsbereich von überall (Befehlspalette, Panels): Panels öffnen, Layouts. */
import type { DockviewApi, DockviewGroupPanel } from 'dockview-react';
import { panelDef, type PanelParams } from '../panels/registry';
import { translate, type UiLang } from './i18n';
import { useLinks, useSettings, type LinkGroup, type WordFocus } from './store';
import { recordWork } from './recent';

let dock: DockviewApi | null = null;

export function setDockApi(api: DockviewApi | null): void {
  dock = api;
}

export function getDockApi(): DockviewApi | null {
  return dock;
}

let counter = 0;

/** Re-renders the tab titles after a UI language change; titles that are not the standard one stay. */
export function retitlePanels(api: Pick<DockviewApi, 'panels'>, from: UiLang, to: UiLang): void {
  for (const p of api.panels) {
    const def = panelDef(p.api.component);
    if (def && p.title === translate(from, def.titleKey)) p.api.setTitle(translate(to, def.titleKey));
  }
}

/**
 * Öffnet ein Panel; mit `reuse` wird ein vorhandenes gleicher Art aktiviert und aktualisiert.
 * `group`: as a new tab of that group (the tab strip's "New Tab"), not next to the active panel.
 */
export function openPanel(kind: string, params: PanelParams = {}, opts: { reuse?: boolean; position?: 'right' | 'below' | 'within'; group?: DockviewGroupPanel } = {}): void {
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
    position: opts.group
      ? { referenceGroup: opts.group, direction: 'within' }
      : active
        ? { referencePanel: active.id, direction: opts.position === 'below' ? 'below' : opts.position === 'within' ? 'within' : 'right' }
        : undefined,
  });
}

/**
 * Shows a word in the lexicon or word study: sets it as the word of link group `group` and opens the
 * panel in that group, as an open one that is reused may follow another group.
 */
export function openWord(kind: 'lexicon' | 'wordstudy', word: WordFocus, group: LinkGroup = 'A'): void {
  useLinks.getState().setWord(group, word);
  openPanel(kind, { group }, { reuse: true });
}

/** Opens a work (panel `work`, an existing one is reused), optionally at a block. */
export function openWork(workId: number, blockId?: number): void {
  recordWork(workId, blockId ?? null);
  openPanel('work', { workId, blockId: blockId ?? null, sectionId: null, nav: Date.now() }, { reuse: true });
}

/**
 * Opens a work at a block in a work panel of its own, next to the one being read: the panel
 * `panelId` when it is still an open work panel (it follows), otherwise a new one below the active
 * panel in link group `group`. Returns the id of the panel used (keep it for the next call).
 */
export function openWorkBeside(panelId: string | null, workId: number, blockId: number, group: LinkGroup | null = null): string | null {
  if (!dock) return null;
  recordWork(workId, blockId);
  const params = { workId, blockId, sectionId: null, nav: Date.now() };
  const existing = panelId ? dock.panels.find((p) => p.id === panelId && p.api.component === 'work') : undefined;
  if (existing) {
    existing.api.updateParameters({ ...(existing.params ?? {}), ...params });
    existing.api.setActive();
    return existing.id;
  }
  const before = new Set(dock.panels.map((p) => p.id));
  openPanel('work', { ...params, ...(group ? { group } : {}) }, { position: 'below' });
  return dock.panels.find((p) => !before.has(p.id))?.id ?? null;
}

/** Opens a note document in its editor: notes, Bible study builder or sermon editor. */
export function openDocument(documentId: number, kind: 'note' | 'study' | 'sermon' = 'note'): void {
  const panel = kind === 'study' ? 'study' : kind === 'sermon' ? 'sermon' : 'notes';
  openPanel(panel, { documentId }, { reuse: true });
}

/** Kinds of entity pages (FEATURES L48): word `G3056`/`H430`, author name, work id, Bible book 1–66. */
export type EntityKind = 'word' | 'author' | 'work' | 'book';

/** Opens an entity page (panel `entity`, an existing one is reused and keeps its back history). */
export function openEntity(kind: EntityKind, id: string | number): void {
  openPanel('entity', { kind, id: String(id), nav: Date.now() }, { reuse: true });
}

/** Opens a dispute dossier page (panel `dossier`, reused); `socinusstudio://dossier/<id>` lands here. */
export function openDossier(id: string): void {
  openPanel('dossier', { id, nav: Date.now() }, { reuse: true });
}
