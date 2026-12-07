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

export interface WindowStart {
  label: string;
  /** Saved dock layout of this window (dockview JSON), if any. */
  layout: unknown;
  /** Panels moved into a window that was opened for them. */
  panels: PanelTransfer[];
}

export interface WindowInfo {
  label: string;
  title: string;
  focused: boolean;
}

export type DropTarget = { kind: 'inside' } | { kind: 'window'; label: string } | { kind: 'outside' };

export const WINDOWS_CHANGED = 'windows:changed';
export const RECEIVE_PANELS = 'windows:receive-panels';
export const MERGE_INTO = 'windows:merge-into';
export const PANEL_ADOPTED = 'windows:panel-adopted';
export const STATE_SYNC = 'windows:state-sync';

/** The label of this window (`main`, `win-2` …); `main` outside Tauri. */
export function currentLabel(): string {
  const internals = (window as unknown as { __TAURI_INTERNALS__?: { metadata?: { currentWindow?: { label?: string } } } }).__TAURI_INTERNALS__;
  return internals?.metadata?.currentWindow?.label ?? 'main';
}

export const windowsApi = {
  start: () => invoke<WindowStart>('window_start'),
  saveLayout: (layout: unknown) => invoke<void>('window_save_layout', { layout }),
  /** A new window: empty next to this one, or with panels (at the cursor after a tab drag). */
  open: (panels?: PanelTransfer[], atCursor = false) => invoke<string>('window_new', { panels: panels ?? null, atCursor }),
  sendPanels: (target: string, panels: PanelTransfer[]) => invoke<void>('window_send_panels', { target, panels }),
  dropTarget: () => invoke<DropTarget>('window_drop_target'),
  mergeAll: () => invoke<number>('window_merge_all'),
  list: () => invoke<WindowInfo[]>('window_list'),
  focus: (label: string) => invoke<void>('window_focus', { label }),
  setTitle: (title: string) => invoke<void>('window_set_title', { title }),
  quit: () => invoke<void>('app_quit'),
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
