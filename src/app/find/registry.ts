/**
 * Which panels offer "find on page" (⌘F / Ctrl+F): a panel registers an opener under its dock
 * panel id while it is mounted; the `find-in-panel` action opens the bar of the active panel and
 * falls back to the search panel everywhere else.
 *
 * Two kinds of openers: a panel with its own bar (`useFindBar`: reader, work) registers an explicit
 * one; every other panel gets the shared host (`PanelFindHost`, mounted beside each panel), which
 * opens only if the panel marks a text area with `data-find-root`. The explicit opener wins.
 */
import { getDockApi } from '../workspaceApi';

/** Spread on a panel's text area to make it searchable with ⌘F / Ctrl+F (`PanelFindHost`). */
export const FIND_ROOT = { 'data-find-root': '' } as const;

/** The first visible `[data-find-root]` inside the panel's container, else null. */
export function locateFindRoot(container: Element | null): HTMLElement | null {
  if (!container) return null;
  for (const el of container.querySelectorAll<HTMLElement>('[data-find-root]')) {
    const check = (el as HTMLElement & { checkVisibility?: () => boolean }).checkVisibility;
    if (typeof check === 'function' && !check.call(el)) continue;
    return el;
  }
  return null;
}

const openers = new Map<string, () => void>();
const autoOpeners = new Map<string, () => boolean>();

export function registerFind(panelId: string, open: () => void): () => void {
  openers.set(panelId, open);
  return () => {
    if (openers.get(panelId) === open) openers.delete(panelId);
  };
}

/** The shared host's opener: returns false when the panel shows no searchable text right now. */
export function registerAutoFind(panelId: string, open: () => boolean): () => void {
  autoOpeners.set(panelId, open);
  return () => {
    if (autoOpeners.get(panelId) === open) autoOpeners.delete(panelId);
  };
}

/**
 * Panes of a split reader (ADR 0012, plan 1.0.0 PC3): a panel with several panes registers which pane
 * ⌘F searches. Its opener opens the bar of the active companion pane and returns true, or returns
 * false for the primary pane, whose text is the panel's own find root (the panel's opener runs then).
 */
const paneOpeners = new Map<string, () => boolean>();

export function registerPaneFind(panelId: string, open: () => boolean): () => void {
  paneOpeners.set(panelId, open);
  return () => {
    if (paneOpeners.get(panelId) === open) paneOpeners.delete(panelId);
  };
}

/**
 * Dispatched on a find root just before the bar scrolls it to a match: a split reader makes that pane
 * the leader of its scroll coupling (a find match counts as a touch of the pane, ADR 0012 point 5).
 */
export const FIND_REVEAL_EVENT = 'sozzini:find-reveal';

/** Opens the find bar of the active panel; false if that panel has none. */
export function openFindInActivePanel(activeId: string | null | undefined = getDockApi()?.activePanel?.id): boolean {
  if (!activeId) return false;
  if (paneOpeners.get(activeId)?.()) return true;
  const open = openers.get(activeId);
  if (open) {
    open();
    return true;
  }
  return autoOpeners.get(activeId)?.() ?? false;
}
