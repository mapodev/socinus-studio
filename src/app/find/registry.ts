/**
 * Which panels offer "find on page" (⌘F / Ctrl+F): a panel registers an opener under its dock
 * panel id while it is mounted; the `find-in-panel` action opens the bar of the active panel and
 * falls back to the search panel everywhere else.
 */
import { getDockApi } from '../workspaceApi';

const openers = new Map<string, () => void>();

export function registerFind(panelId: string, open: () => void): () => void {
  openers.set(panelId, open);
  return () => {
    if (openers.get(panelId) === open) openers.delete(panelId);
  };
}

/** Opens the find bar of the active panel; false if that panel has none. */
export function openFindInActivePanel(activeId: string | null | undefined = getDockApi()?.activePanel?.id): boolean {
  const open = activeId ? openers.get(activeId) : undefined;
  if (!open) return false;
  open();
  return true;
}
