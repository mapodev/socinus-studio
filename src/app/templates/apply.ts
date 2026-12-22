/**
 * Applying a workspace template: built-in or the user's own, as one undoable step of the window
 * (`replaceLayout`: an editor with unsaved changes asks first; undo brings the previous workspace
 * back). A template with an extra action (Live: "Open Live Studio") offers it in the notice.
 */
import type { DockviewApi, SerializedDockview } from 'dockview-react';
import { actionDef, runAction } from '../actions';
import { translate } from '../i18n';
import { applyPreset, listSaved, restoreLayout } from '../layouts';
import { useSettings } from '../store';
import { useUi } from '../ui';
import { knownPanels } from '../undo/handlers/known';
import { replaceLayout } from '../undo/handlers/layout';
import { builtinTemplate } from './builtins';
import './texts';

const tr = (key: string, vars?: Record<string, string | number>) => translate(useSettings.getState().uiLang, key, vars);

/** Applies the built-in template `id` (unknown ids do nothing). */
export function applyTemplate(id: string): void {
  const t = builtinTemplate(id);
  if (!t) return;
  replaceLayout(
    'undo.layout.preset',
    (api) => {
      applyPreset(api, t.id);
      const extra = t.extra;
      if (extra && actionDef(extra.action)) {
        useUi.getState().showNotice({ text: tr(extra.noticeKey), action: { label: tr(extra.labelKey), run: () => runAction(extra.action) } });
      }
    },
    { name: tr(t.titleKey) },
  );
}

/** Lays a saved layout out in the dock, checked like a restored session; false when nothing was usable. */
export function applySavedLayout(api: DockviewApi, json: SerializedDockview): boolean {
  return restoreLayout(api, json, knownPanels());
}

/** Applies the user's template (saved layout) `name`; a notice when it could not be applied. */
export function applyUserTemplate(name: string): void {
  const saved = listSaved().find((l) => l.name === name);
  if (!saved) return;
  replaceLayout(
    'undo.layout.apply',
    (api) => {
      if (!applySavedLayout(api, saved.json)) useUi.getState().showNotice({ text: tr('templates.applyFailed', { name }), error: true });
    },
    { name },
  );
}
