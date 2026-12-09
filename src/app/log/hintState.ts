/**
 * The one-time "Report a problem" hint (V031-PLAN P2): shown once per installation, the first time
 * an error is logged — or a little after the start of an updated installation, once the first-steps
 * strip is gone — whichever comes first. Never during a presentation or in focus mode, only in the
 * window the user is looking at, and not while a Log panel is open (the user is already there).
 *
 * The "shown" flag lives under its own one-way storage key, not in the persisted settings: a
 * window holding stale settings must never write it back (the bug history of the first-steps strip,
 * see `HINTS_DONE_KEY` in `store.ts`).
 */
import { create } from 'zustand';
import { inTauri } from '../../ipc/api';
import { listenLogError, logApi } from '../../ipc/log';
import { useSettings } from '../store';

export const REPORT_HINT_KEY = 'sozzini.reportHint';
/** Delay of the hint after the start of an updated installation (ms). */
export const AFTER_START_MS = 20_000;

function storage(): Storage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}

/** Settings were saved before this window loaded: an installation that ran before (updated), not a first start. */
const EXISTING_INSTALL = storage()?.getItem('sozzini.settings') != null;

export function hintDone(): boolean {
  return storage()?.getItem(REPORT_HINT_KEY) === '1';
}

export function markHintDone(): void {
  try {
    storage()?.setItem(REPORT_HINT_KEY, '1');
  } catch {
    /* storage full or unavailable: the hint may come once more */
  }
}

interface HintState {
  /** A reason to show the hint has come up in this window. */
  pending: boolean;
  /** Open Log panels in this window. */
  logPanels: number;
  /** Screenshot mode: no hint unless a script asks for it. */
  muted: boolean;
  setPending: (v: boolean) => void;
}

export const useReportHint = create<HintState>()((set) => ({ pending: false, logPanels: 0, muted: false, setPending: (pending) => set({ pending }) }));

/** A Log panel opened (call on mount); returns the function for its unmount. */
export function logPanelOpened(): () => void {
  useReportHint.setState((s) => ({ logPanels: s.logPanels + 1 }));
  return () => useReportHint.setState((s) => ({ logPanels: Math.max(0, s.logPanels - 1) }));
}

export interface HintConditions {
  done: boolean;
  pending: boolean;
  focusMode: boolean;
  presenting: boolean;
  windowFocused: boolean;
  logOpen: boolean;
  muted: boolean;
}

/** Whether nothing keeps a shown hint from being visible right now. */
export function hintAllowed(c: Pick<HintConditions, 'focusMode' | 'presenting' | 'logOpen' | 'muted'>): boolean {
  return !c.focusMode && !c.presenting && !c.logOpen && !c.muted;
}

export function shouldShowHint(c: HintConditions): boolean {
  return !c.done && c.pending && c.windowFocused && hintAllowed(c);
}

/** Whether the start of this window alone is a reason for the hint (updated installation, first steps done). */
export function startIsReason(existingInstall: boolean, firstStepsDismissed: boolean): boolean {
  return existingInstall && firstStepsDismissed;
}

/** Watches for a reason to show the hint; returns the stop function. */
export function startReportHint(): () => void {
  if (!inTauri() || hintDone()) return () => undefined;
  const pend = () => useReportHint.getState().setPending(true);
  let alive = true;
  let unlisten: (() => void) | undefined;
  // Errors logged before this window started (or by another window).
  void logApi
    .entries(Number.MAX_SAFE_INTEGER, 1)
    .then((p) => p.errors > 0 && pend())
    .catch(() => undefined);
  void listenLogError(pend).then((u) => (alive ? (unlisten = u) : u()));
  const timer = startIsReason(EXISTING_INSTALL, useSettings.getState().hintsDismissed) ? window.setTimeout(pend, AFTER_START_MS) : undefined;
  return () => {
    alive = false;
    unlisten?.();
    window.clearTimeout(timer);
  };
}
