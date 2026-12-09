/**
 * Undo state of this window (`undo_state` for its session), refreshed on `undo-changed` (sent to
 * every window after each change of the timeline). The menus read `canUndo`/`canRedo` through the
 * menu context and the labels through `undoMenuLabels`.
 */
import { create } from 'zustand';
import { inTauri } from '../../ipc/api';
import { listenUndoChanged, undoApi, type UndoState } from '../../ipc/undo';
import { useMenuContext } from '../menu/state';

export const useUndoStore = create<{ state: UndoState | null }>()(() => ({ state: null }));

let session: string | null = null;
let seq = 0;

/** Reads the state again (for `id`, or the session of the last call). */
export async function refreshUndoState(id: string | null = session): Promise<void> {
  session = id;
  if (!inTauri()) return;
  const n = ++seq;
  try {
    const state = await undoApi.state(session);
    if (n !== seq) return; // a newer refresh is under way
    useUndoStore.setState({ state });
    useMenuContext.getState().patch({ canUndo: state.canUndo, canRedo: state.canRedo });
  } catch {
    // user data unavailable: leave the buttons disabled
  }
}

/** Follows the timeline; returns the cleanup. */
export function startUndoState(): () => void {
  let alive = true;
  let unlisten: (() => void) | null = null;
  if (inTauri()) {
    void listenUndoChanged(() => void refreshUndoState()).then((u) => {
      if (alive) unlisten = u;
      else u();
    });
  }
  void refreshUndoState();
  return () => {
    alive = false;
    unlisten?.();
  };
}
