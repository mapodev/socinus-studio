import { currentLabel } from '../../ipc/windows';

/**
 * MIME type of something dragged out of a panel that becomes a panel of its own where it is
 * dropped on the dock of the same window (the reader's context rail): JSON
 * `{ from, component, title, params }`
 * (`workspace.ts`, `dropNewPanel`).
 */
export const NEW_PANEL_MIME = 'application/x-socinus-new-panel';

export interface NewPanelDrag {
  component: string;
  title: string;
  params: Record<string, unknown>;
}

/** Starts an HTML5 drag that drops `panel` onto the dock. */
export function startNewPanelDrag(e: DragEvent, panel: NewPanelDrag): void {
  if (!e.dataTransfer) return;
  e.dataTransfer.effectAllowed = 'copyMove';
  // Link groups belong to a window: only this window's dock takes the panel (`from`).
  e.dataTransfer.setData(NEW_PANEL_MIME, JSON.stringify({ from: currentLabel(), ...panel }));
}
