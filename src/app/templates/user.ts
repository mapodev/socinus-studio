/**
 * The user's own workspace templates: the named layouts of View › Layouts, listed as "My templates"
 * in the gallery. Save the current workspace, rename, delete, export to a file and import one; every
 * change is an undoable step (`undo/handlers/layout.ts`). Files hold an arrangement only
 * (`file.ts`): an exported template leaves documents, searches and places behind, and an imported
 * one is checked strictly and rebuilt from its tree.
 */
import { api } from '../../ipc/api';
import { translate } from '../i18n';
import { listSaved, type SavedLayout } from '../layouts';
import { useSettings } from '../store';
import { knownPanels } from '../undo/handlers/known';
import { changeSaved, renameSaved } from '../undo/handlers/layout';
import { getDockApi } from '../workspaceApi';
import { cleanName, parseTemplateFile, templateFileText, TemplateFileProblem, uniqueName } from './file';
import { fromSerialized, toSerialized } from './model';

/** The file last exported or imported: where the next import dialog opens (kept while the app runs). */
let lastFile: string | null = null;

export function userTemplates(): SavedLayout[] {
  return listSaved();
}

/** A name for a new template that no template has yet ("My workspace 3"). */
export function suggestedName(): string {
  const lang = useSettings.getState().uiLang;
  const taken = new Set(listSaved().map((l) => l.name));
  for (let n = taken.size + 1; ; n += 1) {
    const name = translate(lang, 'templates.defaultName', { n });
    if (!taken.has(name)) return name;
  }
}

/** Saves the current workspace as template `name` (replacing one of that name); the name saved, or null. */
export function saveCurrentAsTemplate(name: string): string | null {
  const dock = getDockApi();
  const clean = cleanName(name);
  if (!dock || !clean || dock.panels.length === 0) return null;
  changeSaved(clean, { name: clean, json: dock.toJSON() });
  return clean;
}

/** Renames template `from`; the new name, or null when the name is unusable or taken. */
export function renameTemplate(from: string, to: string): string | null {
  const clean = cleanName(to);
  if (!clean) return null;
  return renameSaved(from, clean) ? clean : null;
}

/** Deletes template `name`; resolves to the undo entry of the deletion, or null when none was recorded. */
export function deleteTemplate(name: string): Promise<number | null> {
  return listSaved().some((l) => l.name === name) ? changeSaved(name, null) : Promise.resolve(null);
}

/** Exports template `name` to a file the user chooses; the path written, or null when cancelled. */
export async function exportTemplate(name: string): Promise<string | null> {
  const saved = listSaved().find((l) => l.name === name);
  if (!saved) return null;
  const tree = fromSerialized(saved.json);
  if (!tree) throw new TemplateFileProblem('layout');
  const text = templateFileText(saved.name, tree, knownPanels());
  const target = await api.pickSaveTarget('json', saved.name);
  if (!target) return null;
  const path = await api.saveTextFile(target.ticket, 'json', text);
  lastFile = path;
  return path;
}

/**
 * Imports a template file the user chooses: checked (`parseTemplateFile`, throws its problem), built
 * into a layout and saved under its name, numbered when that is taken. The name saved, or null when
 * cancelled.
 */
export async function importTemplate(): Promise<string | null> {
  const picked = await api.pickTemplateFile(lastFile);
  if (!picked) return null;
  lastFile = picked.path;
  return importTemplateText(picked.text);
}

/** The checking and saving half of `importTemplate` (also for tests). */
export function importTemplateText(text: string): string {
  const file = parseTemplateFile(text, knownPanels());
  const name = uniqueName(file.name, listSaved().map((l) => l.name));
  const lang = useSettings.getState().uiLang;
  const json = toSerialized(file.tree, { width: 1200, height: 800, stamp: Date.now(), title: (c) => translate(lang, `panel.${c}`) });
  changeSaved(name, { name, json }, 'undo.layout.import');
  return name;
}
