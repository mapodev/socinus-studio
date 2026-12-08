/**
 * Undo/redo timeline (src-tauri/src/commands/undo.rs, V030-PLAN §4). Part of the IPC layer; the
 * app talks to it through `src/app/undo`. `session` is this window's session id.
 */
import { invoke } from '@tauri-apps/api/core';

/** Wire form of a scope (Rust `user::undo::Scope`). */
export type UndoScopeWire = 'data' | 'settings' | 'app' | `session:${string}`;
export type UndoKind = 'db' | 'ui' | 'custom' | 'info';
export type UndoEntryState = 'done' | 'undone';
export type UndoDirection = 'undo' | 'redo';
export type UndoArgs = Record<string, string | number | null>;

export interface UndoEntry {
  id: number;
  scope: UndoScopeWire;
  kind: UndoKind;
  labelKey: string;
  /** Anchors (as JSON objects), the user's own titles/names and counts. */
  labelArgs: Record<string, unknown>;
  state: UndoEntryState;
  changes: number;
  createdAt: number;
  updatedAt: number;
}

export interface UndoState {
  canUndo: boolean;
  canRedo: boolean;
  undo: UndoEntry | null;
  redo: UndoEntry | null;
}

/** A performed step; `ui` is set for UI entries, which this window applies. */
export interface UndoStep {
  entry: UndoEntry;
  direction: UndoDirection;
  ui: { type: string; payload: unknown } | null;
}

/** A UI entry as recorded (`recordUi`); the scope is never `data`. */
export interface UndoUiEntry {
  type: string;
  labelKey: string;
  args: UndoArgs;
  scope: Exclude<UndoScopeWire, 'data'>;
  undo: unknown;
  redo: unknown;
  coalesceKey: string | null;
}

/** Event after every change of the timeline (all windows). */
export const UNDO_CHANGED = 'undo-changed';

export const undoApi = {
  state: (session: string | null) => invoke<UndoState>('undo_state', { session }),
  undo: (session: string | null) => invoke<UndoStep | null>('undo_step', { session }),
  redo: (session: string | null) => invoke<UndoStep | null>('redo_step', { session }),
  /** Newest first, older than `before`; at most 200. */
  list: (session: string | null, before: number | null, limit: number) => invoke<UndoEntry[]>('undo_list', { session, before, limit }),
  jump: (session: string | null, targetId: number) => invoke<UndoStep[]>('undo_jump', { session, targetId }),
  recordUi: (entry: UndoUiEntry) => invoke<number>('undo_record_ui', { entry }),
  mark: (id: number, state: UndoEntryState) => invoke<void>('undo_mark', { id, state }),
  recordInfo: (labelKey: string, args: UndoArgs | null) => invoke<number>('undo_record_info', { labelKey, args }),
  clear: () => invoke<void>('undo_clear'),
};

/** Subscribes to `undo-changed`; resolves to the unsubscribe function. */
export async function listenUndoChanged(cb: () => void): Promise<() => void> {
  const { listen } = await import('@tauri-apps/api/event');
  return listen('undo-changed', () => cb());
}
