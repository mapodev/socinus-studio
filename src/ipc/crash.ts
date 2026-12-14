/**
 * Crash reports (`src-tauri/src/commands/crash.rs`): whether the last session ended abnormally, and
 * the redacted report text the window shows before the user mails, copies or saves it.
 */
import { invoke } from './invoke';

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
  report: (input: CrashInput) => invoke<string>('crash_report', { input }),
};
