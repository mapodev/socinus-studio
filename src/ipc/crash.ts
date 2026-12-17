/**
 * Crash reports (`src-tauri/src/commands/crash.rs`): whether the last session ended abnormally, and
 * the redacted report text the window shows before the user mails, copies or saves it.
 */
import { invoke } from './invoke';
import { listenAll } from './windows';

/** Event of `crash_dismiss`: the notice was dismissed in some window. */
export const CRASH_DISMISSED = 'crash-dismissed';

export interface CrashPanic {
  at: number;
  version: string;
  place: string;
  message: string;
  thread: string;
}

export interface CrashPrevious {
  unclean: boolean;
  panic: CrashPanic | null;
}

export interface CrashInput {
  /** `ui` (render error), `sync` (sync paused after an error), `previous` (abnormal end last time). */
  kind: 'ui' | 'sync' | 'previous';
  message?: string | null;
  stack?: string | null;
  componentStack?: string | null;
  syncCode?: string | null;
}

export const crashApi = {
  previous: () => invoke<CrashPrevious | null>('crash_previous'),
  dismiss: () => invoke<void>('crash_dismiss'),
  /** Calls `cb` when the notice was dismissed in any window; resolves to the stop function. */
  onDismissed: (cb: () => void) => listenAll<null>(CRASH_DISMISSED, () => cb()),
  report: (input: CrashInput) => invoke<string>('crash_report', { input }),
};
