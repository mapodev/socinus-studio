/**
 * Dragging tabs like in a browser (Chrome): a tab dropped on another tab bar joins it at the gap
 * the tabs open for it, on a group's area it splits the group, outside the window it becomes a new
 * window at the cursor, over another Studio window it joins that one (`workspace.ts`).
 *
 * - Drag strategy: HTML5 drag and drop on macOS and Linux (the system drag image follows the
 *   cursor across windows; another window shows its drop targets live). macOS needs
 *   `src-tauri/src/dragroute.rs` for that: without it the file-drop handler swallowed every drag.
 *   Windows uses pointer events: there the file-drop handler replaces the web view's own drop
 *   target, so HTML5 drops never reach the page.
 * - Undo: a tab moved inside the window is one step (`panel.relocate`), a moved group one layout
 *   step; moves to other windows are recorded by `workspace.ts`.
 */
import type { DockviewApi, DockviewDndStrategy, DockviewTheme, IDockviewPanel, SerializedDockview } from 'dockview-react';
import type { Platform } from '../platform';
import { placeOf, recordRelocate, type DockPlace } from '../undo/handlers/panels';
import { recordLayoutSince } from '../undo/handlers/layout';

/** Theme of the dock: Chrome-like sliding tabs, a thin insertion line between tabs. */
export const DOCK_THEME: DockviewTheme = {
  name: 'socinus',
  className: 'dockview-theme-light',
  tabAnimation: 'smooth',
  dndTabIndicator: 'line',
};

/** Pointer events on Windows (no HTML5 drops in the web view there), HTML5 for the mouse elsewhere. */
export function dndStrategyFor(platform: Platform): DockviewDndStrategy {
  return platform === 'windows' ? 'pointer' : 'auto';
}

/** Is the point (client coordinates) outside a viewport of `width` × `height`? */
export function outsideViewport(x: number, y: number, width: number, height: number): boolean {
  return x < 0 || y < 0 || x >= width || y >= height;
}

/** Was a tab released outside the window (to become a new window, or to join another one)? */
export function releasedOutside(end: Event, view: { innerWidth: number; innerHeight: number }): boolean {
  if (end.type === 'drop') return false;
  if (end.type === 'dragend') {
    // HTML5: nothing in this window took the drop (another window that took it says so itself).
    const dt = (end as DragEvent).dataTransfer;
    return !dt || dt.dropEffect === 'none';
  }
  if (end.type === 'pointercancel') return false;
  const p = end as PointerEvent;
  return outsideViewport(p.clientX, p.clientY, view.innerWidth, view.innerHeight);
}

/** Longest drag followed; a drag whose end was lost stops counting then. */
const DRAG_LIFETIME_MS = 120_000;

function samePlace(a: DockPlace, b: DockPlace): boolean {
  return a.group === b.group && a.index === b.index;
}

export interface TabDragHooks {
  /** A tab drag starts (HTML5: put the cross-window payload on `dataTransfer`). */
  onStart?: (panel: IDockviewPanel, native: DragEvent | PointerEvent) => void;
  /** A tab was released outside the window. */
  onOutside?: (panelId: string) => void;
}

/**
 * Follows tab and group drags of `api`: records moves inside the window for undo and reports
 * tabs released outside. Returns the cleanup.
 */
export function connectTabDrag(api: DockviewApi, hooks: TabDragHooks = {}, root: Window = window): () => void {
  let stopEnd: (() => void) | null = null;

  /**
   * Calls `done` once when the drag that `start` began ends: HTML5 `drop` in this window (the
   * moved tab's element may leave the document, so its `dragend` would not reach it) or
   * `dragend`; pointer `pointerup` / `pointercancel`.
   */
  const onDragEnd = (start: Event, done: (end: Event) => void) => {
    stopEnd?.();
    const html5 = typeof DragEvent !== 'undefined' && start instanceof DragEvent;
    const types = html5 ? ['drop', 'dragend'] : ['pointerup', 'pointercancel'];
    // A drag whose end never reaches this document (the tab went to another window and its
    // element with it) must not end the next one: a new drag stops the old listener, and so
    // does time.
    const next = html5 ? 'dragstart' : 'pointerdown';
    const handler = (end: Event) => {
      if (end instanceof PointerEvent && start instanceof PointerEvent && end.pointerId !== start.pointerId) return;
      stop();
      // After dockview handled the drop (its listeners run in the same dispatch).
      root.setTimeout(() => done(end), 0);
    };
    const timer = root.setTimeout(() => stop(), DRAG_LIFETIME_MS);
    const stop = () => {
      root.clearTimeout(timer);
      for (const t of types) root.document.removeEventListener(t, handler, true);
      root.document.removeEventListener(next, stop, true);
      if (stopEnd === stop) stopEnd = null;
    };
    for (const t of types) root.document.addEventListener(t, handler, true);
    // Registered after this drag's own start event has gone by.
    root.setTimeout(() => stopEnd === stop && root.document.addEventListener(next, stop, true), 0);
    stopEnd = stop;
  };

  const subs = [
    api.onWillDragPanel((e) => {
      const panel = e.panel;
      const from: DockPlace | null = placeOf(api, panel);
      const title = panel.title ?? '';
      hooks.onStart?.(panel, e.nativeEvent);
      onDragEnd(e.nativeEvent, (end) => {
        const now = api.getPanel(panel.id);
        const to = now ? placeOf(api, now) : null;
        const moved = !!from && !!to && !samePlace(from, to);
        if (moved) recordRelocate(panel.id, title, from!, to!);
        // A tab the dock moved stays (the smooth tab strip may commit on `dragend`, whose drop
        // effect is then "none" as if nothing had taken it).
        else if (now && releasedOutside(end, root)) hooks.onOutside?.(panel.id);
      });
    }),
    api.onWillDragGroup((e) => {
      let before: SerializedDockview;
      try {
        before = api.toJSON();
      } catch {
        return;
      }
      onDragEnd(e.nativeEvent, () => recordLayoutSince('undo.panel.move-group', before));
    }),
  ];
  return () => {
    stopEnd?.();
    subs.forEach((s) => s.dispose());
  };
}
