/**
 * Which docks of a Live Studio are on screen (package P, `StudioLayout.tsx`): a dock body stays
 * mounted when its dock is closed or behind another tab, so a dock that polls (the stats dock) asks
 * here whether anyone sees it. One state per studio store; a body rendered without the layout
 * (tests, a lone panel) counts as shown.
 */
import { useStore } from 'zustand';
import { createStore, type StoreApi } from 'zustand/vanilla';
import type { DockId } from '../layout';
import { useLiveStore, type LiveStore } from '../store';

export interface DockState {
  /** True once a layout reports its docks; until then every dock counts as shown. */
  tracked: boolean;
  shown: Partial<Record<DockId, boolean>>;
}

const states = new WeakMap<LiveStore, StoreApi<DockState>>();

export function dockStateOf(store: LiveStore): StoreApi<DockState> {
  let s = states.get(store);
  if (!s) {
    s = createStore<DockState>()(() => ({ tracked: false, shown: {} }));
    states.set(store, s);
  }
  return s;
}

/** Reports whether dock `id` is on screen (an open dock in front of its group, not minimised away). */
export function setDockShown(store: LiveStore, id: DockId, shown: boolean): void {
  const s = dockStateOf(store);
  const now = s.getState();
  if (now.tracked && now.shown[id] === shown) return;
  s.setState({ tracked: true, shown: { ...now.shown, [id]: shown } });
}

/** Whether dock `id` is on screen (true while no layout tracks the docks). */
export function useDockShown(id: DockId): boolean {
  return useStore(dockStateOf(useLiveStore()), (s) => !s.tracked || s.shown[id] === true);
}
