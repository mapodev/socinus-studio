/**
 * Typed calls of the workspace windows (`commands/windows.rs`) and the window events. Part of the
 * IPC layer; `api.ts` re-exports it.
 *
 * Tauri delivers an event to every listener registered for "any target", also when it was sent to
 * one window only; `listenHere` listens only to events meant for this window (or for all).
 */
import { invoke } from '@tauri-apps/api/core';
import { emit, emitTo, listen, type EventCallback } from '@tauri-apps/api/event';

/** A panel moved between windows: what is needed to rebuild it there. */
export interface PanelTransfer {
  id: string;
  component: string;
  title?: string;
  params: Record<string, unknown>;
  /** Scroll offsets of the panel's scrollable areas (document order). */
  scroll?: number[];
}

/** The session a window shows (`src-tauri/src/sessions.rs`), as it starts. */
export interface SessionStart {
  id: string;
  name: string;
  /** The user named it (the automatic title no longer changes it). */
  renamed: boolean;
  created: number;
  lastUsed: number;
  /** Link groups A/B/C (`{ passage, word }`), if saved. */
  links: unknown;
  /** Link channel joined (another session's id); null = independent. */
  linkedTo: string | null;
  meta: unknown;
}

export interface WindowStart {
  label: string;
  /** Saved dock layout of this window's session (dockview JSON), if any. */
  layout: unknown;
  /** Panels moved into a window that was opened for them. */
  panels: PanelTransfer[];
  session: SessionStart;
}

export interface WindowInfo {
  label: string;
  title: string;
  focused: boolean;
  /** Id of the session the window shows. */
  session?: string | null;
}

/** What a new session starts with (duplicate, "open in new session"); all optional. */
export interface SessionSeed {
  name?: string;
  renamed?: boolean;
  layout?: unknown;
  links?: unknown;
  meta?: unknown;
}

/** A change of this window's session; `linkedTo: ''` makes it independent again. */
export interface SessionPatch {
  links?: unknown;
  name?: string;
  meta?: unknown;
  linkedTo?: string;
}

/** An entry of "Recent sessions". */
export interface SessionSummary {
  id: string;
  name: string;
  renamed: boolean;
  created: number;
  lastUsed: number;
  links: unknown;
  linkedTo: string | null;
  panels: number;
  /** Label of the window showing it, if open. */
  window: string | null;
}

export type DropTarget = { kind: 'inside' } | { kind: 'window'; label: string } | { kind: 'outside' };

export const WINDOWS_CHANGED = 'windows:changed';
export const RECEIVE_PANELS = 'windows:receive-panels';
export const MERGE_INTO = 'windows:merge-into';
export const PANEL_ADOPTED = 'windows:panel-adopted';
/** Answer to `RECEIVE_PANELS`: `{ by, placed: [sent id, id given][] }` (undo of moves). */
export const PANELS_PLACED = 'windows:panels-placed';
export const STATE_SYNC = 'windows:state-sync';
export const SESSIONS_CHANGED = 'sessions:changed';

/** The label of this window (`main`, `win-2` …); `main` outside Tauri. */
export function currentLabel(): string {
  const internals = (window as unknown as { __TAURI_INTERNALS__?: { metadata?: { currentWindow?: { label?: string } } } }).__TAURI_INTERNALS__;
  return internals?.metadata?.currentWindow?.label ?? 'main';
}

export const windowsApi = {
  start: () => invoke<WindowStart>('window_start'),
  saveLayout: (layout: unknown) => invoke<void>('window_save_layout', { layout }),
  /**
   * A new window with a new session: clean next to this one, or with panels (at the cursor after
   * a tab drag); `seed` fills the new session.
   */
  open: (panels?: PanelTransfer[], atCursor = false, seed?: SessionSeed) => invoke<string>('window_new', { panels: panels ?? null, atCursor, seed: seed ?? null }),
  sendPanels: (target: string, panels: PanelTransfer[]) => invoke<void>('window_send_panels', { target, panels }),
  dropTarget: () => invoke<DropTarget>('window_drop_target'),
  mergeAll: () => invoke<number>('window_merge_all'),
  list: () => invoke<WindowInfo[]>('window_list'),
  focus: (label: string) => invoke<void>('window_focus', { label }),
  setTitle: (title: string) => invoke<void>('window_set_title', { title }),
  quit: () => invoke<void>('app_quit'),
  /** Closes this window because its panels moved elsewhere (not an undoable window close). */
  closeQuiet: () => invoke<void>('window_close_quiet'),
};

/** Sessions (`commands/windows.rs`): this window's session and the list of all of them. */
export const sessionsApi = {
  update: (patch: SessionPatch) => invoke<void>('session_update', { patch }),
  list: () => invoke<SessionSummary[]>('session_list'),
  /** Opens a saved session in a new window (or focuses its window); returns the label. */
  open: (id: string) => invoke<string>('session_open', { id }),
  rename: (id: string, name: string) => invoke<void>('session_rename', { id, name }),
  remove: (id: string) => invoke<void>('session_delete', { id }),
};

/** Listens to an event sent to this window (or to all windows). */
export function listenHere<T>(event: string, cb: EventCallback<T>): Promise<() => void> {
  return listen<T>(event, cb, { target: { kind: 'WebviewWindow', label: currentLabel() } });
}

/** Listens to an event sent to all windows. */
export function listenAll<T>(event: string, cb: EventCallback<T>): Promise<() => void> {
  return listen<T>(event, cb);
}

/** Sends an event to all windows. */
export function emitAll(event: string, payload?: unknown): Promise<void> {
  return emit(event, payload);
}

/** Sends an event to one window. */
export function emitToWindow(label: string, event: string, payload?: unknown): Promise<void> {
  return emitTo(label, event, payload);
}
