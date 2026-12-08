/**
 * App undo/redo (V030-PLAN §3, §4.2). One timeline in Rust (`src-tauri/src/user/undo.rs`), filtered
 * per window: user data is journaled in Rust; shell state (settings, layout, sessions) is recorded
 * here as command-pattern entries (`recordUi`) whose `undo`/`redo` payloads are applied by the
 * handler registered for their `type`.
 *
 * - `recordUi`, `recordSettingsChange`, `recordInfo` never throw; a failed recording only loses the
 *   undo entry, never the change itself.
 * - A UI step whose handler fails is reverted in the timeline (`undo_mark`).
 * - `registerLocalUndo`: a focused editor that owns ⌘Z (the key routing is U1's `keys.ts`).
 */
import { undoApi, type UndoArgs, type UndoStep, type UndoUiEntry } from '../../ipc/undo';
import { useSettings } from '../store';
import './texts';

export type UndoScope = 'settings' | 'session' | 'app';

export interface UiAction<P> {
  type: string;
  labelKey: string;
  args?: Record<string, string | number | null>;
  scope: UndoScope;
  undo: P;
  redo: P;
  coalesceKey?: string;
}

export interface UndoHandler<P> {
  undo(p: P): void | Promise<void>;
  redo(p: P): void | Promise<void>;
}

export interface LocalUndo {
  undo(): void;
  redo(): void;
}

// ---- session of this window ------------------------------------------------------------------

let session: string | null = null;

/** The session this window shows (set at session start); scopes `session` entries and the view. */
export function setUndoSession(id: string | null): void {
  session = id;
}

export function undoSession(): string | null {
  return session;
}

// ---- recording -------------------------------------------------------------------------------

/** Records a UI entry in the timeline. Never throws. */
export function recordUi<P>(a: UiAction<P>): void {
  try {
    const entry: UndoUiEntry = {
      type: a.type,
      labelKey: a.labelKey,
      args: a.args ?? {},
      scope: a.scope === 'session' ? `session:${session ?? 'local'}` : a.scope,
      undo: a.undo,
      redo: a.redo,
      coalesceKey: a.coalesceKey ?? null,
    };
    void undoApi.recordUi(entry).catch(() => undefined);
  } catch {
    // Recording is best effort: the change itself has happened.
  }
}

const handlers = new Map<string, UndoHandler<unknown>>();

/** Registers how entries of `type` are undone/redone; returns the unregister function. */
export function registerUndoHandler<P>(type: string, h: UndoHandler<P>): () => void {
  const handler = h as UndoHandler<unknown>;
  handlers.set(type, handler);
  return () => {
    if (handlers.get(type) === handler) handlers.delete(type);
  };
}

export function undoHandler(type: string): UndoHandler<unknown> | undefined {
  return handlers.get(type);
}

type SettingsData = Record<string, unknown>;

/** The persisted settings (data fields, no setters). */
function settingsData(): SettingsData {
  return Object.fromEntries(Object.entries(useSettings.getState()).filter(([, v]) => typeof v !== 'function'));
}

registerUndoHandler<SettingsData>('settings.patch', {
  undo: (p) => {
    useSettings.setState(p);
  },
  redo: (p) => {
    useSettings.setState(p);
  },
});

/** Runs `mutate` and records the settings it changed as one `settings.patch` entry. */
export function recordSettingsChange(labelKey: string, mutate: () => void, coalesceKey?: string): void {
  const before = settingsData();
  mutate();
  try {
    const after = settingsData();
    const undo: SettingsData = {};
    const redo: SettingsData = {};
    for (const k of new Set([...Object.keys(before), ...Object.keys(after)])) {
      if (JSON.stringify(before[k]) === JSON.stringify(after[k])) continue;
      undo[k] = before[k];
      redo[k] = after[k];
    }
    if (Object.keys(redo).length === 0) return;
    recordUi({ type: 'settings.patch', labelKey, scope: 'settings', undo, redo, coalesceKey });
  } catch {
    // best effort, as recordUi
  }
}

/** Records an entry that is shown in History but cannot be undone (files written). Never throws. */
export function recordInfo(labelKey: string, args?: Record<string, string | number>): void {
  try {
    void undoApi.recordInfo(labelKey, (args ?? null) as UndoArgs | null).catch(() => undefined);
  } catch {
    // best effort
  }
}

// ---- local undo (editors) --------------------------------------------------------------------

const locals = new Map<HTMLElement, LocalUndo>();

/** An editor that owns ⌘Z/⇧⌘Z while focus is inside `el`; returns the unregister function. */
export function registerLocalUndo(el: HTMLElement, h: LocalUndo): () => void {
  locals.set(el, h);
  return () => {
    if (locals.get(el) === h) locals.delete(el);
  };
}

/** The registered editor containing `node`, if any. */
export function localUndoFor(node: Node | null): LocalUndo | undefined {
  for (let n = node; n; n = n.parentNode) {
    const h = locals.get(n as HTMLElement);
    if (h) return h;
  }
  return undefined;
}

// ---- stepping --------------------------------------------------------------------------------

/** Applies the UI part of a step; reverts the step in the timeline when the handler fails. */
async function apply(step: UndoStep): Promise<boolean> {
  if (!step.ui) return true;
  try {
    const h = handlers.get(step.ui.type);
    if (!h) throw new Error(`no undo handler for ${step.ui.type}`);
    await (step.direction === 'undo' ? h.undo(step.ui.payload) : h.redo(step.ui.payload));
    return true;
  } catch {
    await undoApi.mark(step.entry.id, step.direction === 'undo' ? 'done' : 'undone').catch(() => undefined);
    return false;
  }
}

export async function undo(): Promise<void> {
  try {
    const step = await undoApi.undo(session);
    if (step) await apply(step);
  } catch {
    // nothing to undo or user data unavailable
  }
}

export async function redo(): Promise<void> {
  try {
    const step = await undoApi.redo(session);
    if (step) await apply(step);
  } catch {
    // nothing to redo or user data unavailable
  }
}

/** Returns to the point right after entry `id` (History panel). */
export async function jumpTo(id: number): Promise<void> {
  try {
    for (const step of await undoApi.jump(session, id)) if (!(await apply(step))) break;
  } catch {
    // best effort
  }
}

/** Undoes entry `id` if ⌘Z would undo it now (toasts); false otherwise. */
export async function undoEntry(id: number): Promise<boolean> {
  try {
    const state = await undoApi.state(session);
    if (state.undo?.id !== id) return false;
    const step = await undoApi.undo(session);
    return step != null && step.entry.id === id && (await apply(step));
  } catch {
    return false;
  }
}

export interface UndoView {
  canUndo: boolean;
  canRedo: boolean;
  undoLabel: string | null;
  redoLabel: string | null;
}

const NOTHING: UndoView = Object.freeze({ canUndo: false, canRedo: false, undoLabel: null, redoLabel: null });

/** Undo/redo availability and labels of this window (U1: live from `undo_state`). */
export function useUndo(): UndoView {
  return NOTHING;
}
