/**
 * Entry points of "Echoes in the library": a paragraph of the work reader (context menu, margin
 * button) or a passage of a note. An open echoes panel is reused and keeps its order and scope.
 */
import { openPanel } from '../../app/workspaceApi';
import { selectionText } from './model';
import './texts';

export function openBlockEchoes(workId: number, blockId: number): void {
  openPanel('echoes', { workId, blockId, text: null, lang: null, nav: Date.now() }, { reuse: true });
}

/** `text` is cut to the bound of the backend here, so the panel never asks with more. */
export function openTextEchoes(text: string, lang: string): void {
  const t = selectionText(text);
  if (!t) return;
  openPanel('echoes', { workId: null, blockId: null, text: t, lang, cut: Array.from(text.trim()).length > Array.from(t).length, nav: Date.now() }, { reuse: true });
}
