/**
 * Focus mode (FEATURES N40): the active Bible, work or compare panel is maximised (dockview
 * `maximizeGroup`); the shell hides the top bar and tabs (`.app.focus-mode`, appearance.css).
 * Optionally the window goes full screen. Esc or the same shortcut leaves it and restores the
 * previous active panel, maximised group and full-screen state. Focus mode is view state: it is
 * not an undo entry and is never saved (its maximisation is left out of the serialised layout).
 */
import { create } from 'zustand';
import type { DockviewApi, IDockviewPanel } from 'dockview-react';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { inTauri } from '../../ipc/api';
import { registerAction } from '../actions';
import { useSettings } from '../store';
import { useUi } from '../ui';
import { translate } from '../i18n';
import './texts';
// Reading aids of focus mode (continuous scroll, reading ruler, typography presets).
import { RULER_KEYS, toggleContinuous, toggleRuler } from './focusReading';

/** Panels that focus mode can show. */
export const FOCUS_KINDS: ReadonlySet<string> = new Set(['reader', 'work', 'compare']);

export interface FocusState {
  active: boolean;
  /** The panel shown in focus mode. */
  panelId: string | null;
}

export const useFocusMode = create<FocusState>(() => ({ active: false, panelId: null }));

/** What focus mode uses of dockview (a subset, so tests can pass a fake). */
export type FocusDock = Pick<DockviewApi, 'activePanel' | 'panels' | 'getPanel' | 'hasMaximizedGroup' | 'maximizeGroup' | 'exitMaximizedGroup'>;

export interface FocusWindow {
  isFullscreen(): Promise<boolean>;
  setFullscreen(on: boolean): Promise<void>;
}

/** What `exitFocus` restores. */
interface Saved {
  activeId: string | null;
  maximizedId: string | null;
  enteredFullscreen: boolean;
}

let saved: Saved | null = null;
let dock: FocusDock | null = null;
let win: FocusWindow | null = null;

/** The panel focus mode shows: the active one if it can, else the first Bible/work/compare panel. */
export function focusTarget(d: FocusDock): IDockviewPanel | undefined {
  const a = d.activePanel;
  if (a && FOCUS_KINDS.has(a.api.component)) return a;
  return d.panels.find((p) => FOCUS_KINDS.has(p.api.component));
}

/** Enters focus mode; false when there is nothing to focus or it is already on. */
export async function enterFocus(d: FocusDock | null = dock, w: FocusWindow | null = win, fullscreen = useSettings.getState().focusFullscreen): Promise<boolean> {
  if (!d || useFocusMode.getState().active) return false;
  const target = focusTarget(d);
  if (!target) return false;
  const maximized = d.hasMaximizedGroup() ? d.panels.find((p) => p.api.isMaximized()) : undefined;
  const s: Saved = { activeId: d.activePanel?.id ?? null, maximizedId: maximized?.id ?? null, enteredFullscreen: false };
  saved = s;
  // Un-maximise first, then set the state: the maximise listener must only see our own maximise.
  if (maximized) d.exitMaximizedGroup();
  useFocusMode.setState({ active: true, panelId: target.id });
  target.api.setActive();
  d.maximizeGroup(target);
  if (fullscreen && w) {
    try {
      if (!(await w.isFullscreen())) {
        await w.setFullscreen(true);
        s.enteredFullscreen = true;
      }
    } catch (err) {
      // Full screen is a nicety; focus mode works without it.
      console.warn('focus mode: full screen failed', err);
    }
  }
  return true;
}

/** Leaves focus mode and restores the active panel, a group maximised before, and full screen. */
export async function exitFocus(d: FocusDock | null = dock, w: FocusWindow | null = win): Promise<void> {
  if (!useFocusMode.getState().active) return;
  const s = saved;
  saved = null;
  useFocusMode.setState({ active: false, panelId: null });
  if (d) {
    if (d.hasMaximizedGroup()) d.exitMaximizedGroup();
    const active = s?.activeId ? d.getPanel(s.activeId) : undefined;
    active?.api.setActive();
    const maximized = s?.maximizedId ? d.getPanel(s.maximizedId) : undefined;
    if (maximized) d.maximizeGroup(maximized);
  }
  if (s?.enteredFullscreen && w) await w.setFullscreen(false).catch(() => undefined);
}

/** Enters or leaves focus mode (View › Focus Mode); tells the user when nothing can be focused. */
export async function toggleFocus(): Promise<void> {
  if (useFocusMode.getState().active) return exitFocus();
  if (!(await enterFocus()) && dock && !focusTarget(dock)) {
    useUi.getState().showNotice({ text: translate(useSettings.getState().uiLang, 'focus.none') });
  }
}

/** Focus mode ended by something else (panel closed, other layout loaded): forget it, keep the layout. */
function dropFocus(): void {
  if (!useFocusMode.getState().active) return;
  const s = saved;
  saved = null;
  useFocusMode.setState({ active: false, panelId: null });
  if (s?.enteredFullscreen && win) void win.setFullscreen(false).catch(() => undefined);
}

const browserWindow: FocusWindow = {
  isFullscreen: async () => document.fullscreenElement != null,
  setFullscreen: async (on) => {
    if (on) await document.documentElement.requestFullscreen();
    else if (document.fullscreenElement) await document.exitFullscreen();
  },
};

/**
 * What Esc closes before it leaves focus mode: open dialogs, popovers, menus (also the context
 * menu, `<Floating>` popovers in document.body) and a verse selection in a reader. Only visible
 * ones count: panels in the groups hidden by focus mode keep their elements in the DOM.
 */
const FIRST_ESC = '[aria-modal="true"], [role="dialog"], [role="menu"], .ctxm, .rd-verse.selected, .rd-il-verse.selected, .rd-par-cell.selected';

type Visible = Pick<Element, 'getClientRects'> & { checkVisibility?: (o?: { visibilityProperty?: boolean }) => boolean };
const visible = (el: Visible): boolean => {
  if (el.checkVisibility) return el.checkVisibility({ visibilityProperty: true });
  // Older engines: laid out and not hidden (the reader's note popover waits with visibility: hidden).
  return el.getClientRects().length > 0 && (typeof getComputedStyle !== 'function' || getComputedStyle(el as Element).visibility !== 'hidden');
};

/**
 * Esc leaves focus mode unless it closes something else first: settings, the one box, a popover,
 * menu or verse selection, or a text field. Decided in the capture phase, before the panels react
 * (they close their popovers and clear the selection in the same key press).
 */
export function isFocusEscape(
  e: Pick<KeyboardEvent, 'key' | 'metaKey' | 'ctrlKey' | 'altKey' | 'shiftKey'> & { target?: EventTarget | null },
  doc: { querySelectorAll(sel: string): ArrayLike<Visible> } | null = typeof document === 'undefined' ? null : document,
): boolean {
  if (e.key !== 'Escape' || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return false;
  const ui = useUi.getState();
  if (!useFocusMode.getState().active || ui.palette.open || ui.settings) return false;
  const t = e.target as HTMLElement | null | undefined;
  if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName ?? ''))) return false;
  return !Array.from(doc?.querySelectorAll(FIRST_ESC) ?? []).some(visible);
}

/**
 * What Esc would close before leaving focus mode now, one word each (the first class, else the
 * role or tag of a visible element; `palette`, `settings`): the release tests name it when Esc
 * did not leave (`qa.escBlockers()`).
 */
export function escBlockers(doc: Pick<Document, 'querySelectorAll'> = document): string[] {
  const ui = useUi.getState();
  const open = Array.from(doc.querySelectorAll<HTMLElement>(FIRST_ESC))
    .filter(visible)
    .map((el) => el.classList[0] ?? el.getAttribute('role') ?? el.tagName.toLowerCase());
  return [...(ui.palette.open ? ['palette'] : []), ...(ui.settings ? ['settings'] : []), ...open];
}

/** The serialised layout without focus mode's maximisation (sessions, saved layouts, restarts). */
type Layout = ReturnType<DockviewApi['toJSON']>;
export function withoutFocus(json: Layout): Layout {
  // dockview writes `grid.maximizedNode` but leaves it out of its type.
  const grid = json.grid as Layout['grid'] & { maximizedNode?: unknown };
  if (!useFocusMode.getState().active || grid.maximizedNode === undefined) return json;
  const { maximizedNode: _focus, ...rest } = grid;
  return { ...json, grid: rest };
}

/** Wires focus mode to this window's workspace (called once the dock is ready). */
export function connectFocusMode(api: DockviewApi): () => void {
  dock = api;
  win = inTauri() ? getCurrentWindow() : browserWindow;
  const subs = [
    api.onDidMaximizedGroupChange(() => {
      if (useFocusMode.getState().active && !api.hasMaximizedGroup()) dropFocus();
    }),
    api.onDidRemovePanel((p) => {
      if (p.id === useFocusMode.getState().panelId) dropFocus();
    }),
    // Another layout (session switch, saved layout) replaces the focused one; its own maximised group stays.
    api.onDidLayoutFromJSON(dropFocus),
  ];
  // Every save (session, window layout, "Save layout as") goes through this instance's toJSON.
  const toJSON = api.toJSON;
  api.toJSON = () => withoutFocus(toJSON.call(api));
  // The top bar and strips come and go: size the dock to its new box at once.
  // A frame and a timer: hidden windows throttle frames, and React must have re-rendered first.
  const relayout = () => {
    const el = document.querySelector<HTMLElement>('.sozzini-dock');
    if (el) api.layout(el.clientWidth, el.clientHeight, true);
  };
  const unsub = useFocusMode.subscribe((s, prev) => {
    if (s.active === prev.active || typeof requestAnimationFrame !== 'function') return;
    requestAnimationFrame(relayout);
    window.setTimeout(relayout, 150);
  });
  let leaveOnEsc = false;
  const onKeyCapture = (e: KeyboardEvent) => {
    leaveOnEsc = isFocusEscape(e);
  };
  const onKey = (e: KeyboardEvent) => {
    if (!leaveOnEsc || e.key !== 'Escape') return;
    leaveOnEsc = false;
    e.preventDefault();
    void exitFocus();
  };
  window.addEventListener('keydown', onKeyCapture, true);
  window.addEventListener('keydown', onKey);
  return () => {
    window.removeEventListener('keydown', onKeyCapture, true);
    window.removeEventListener('keydown', onKey);
    api.toJSON = toJSON;
    unsub();
    for (const s of subs) s.dispose();
    if (dock === api) dock = null;
  };
}

registerAction('focus-mode', { labelKey: 'menu.focus-mode', keys: 'mod+alt+f', keywords: 'focus mode fokusmodus tryb skupienia distraction free zen reading lesen', run: toggleFocus });
registerAction('reading-ruler', { labelKey: 'focus.ruler', keys: RULER_KEYS, keywords: 'reading ruler line guide leselineal linijka czytania focus', run: toggleRuler });
registerAction('continuous-scroll', { labelKey: 'focus.continuous', keywords: 'continuous scroll endless chapters fortlaufend durchgehend ciągłe przewijanie', run: toggleContinuous });
