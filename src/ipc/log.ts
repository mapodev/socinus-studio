/**
 * App log and problem reports (src-tauri/src/commands/applog.rs, V031-PLAN P1/P2). Pages hold at
 * most 500 entries; the report is built and copied in Rust (paths and the user name redacted).
 */
import { invoke } from './invoke';
import { listen } from '@tauri-apps/api/event';

export type LogLevel = 'error' | 'warn' | 'info' | 'debug';

export interface LogEntry {
  seq: number;
  rev: number;
  /** Unix time of the last occurrence (ms). */
  time: number;
  level: LogLevel;
  /** Rust module, `panic`, or `ui` / `ui:<kind>` for the window. */
  target: string;
  message: string;
  repeat: number;
}

export interface LogPage {
  entries: LogEntry[];
  rev: number;
  errors: number;
  generation: number;
  more: boolean;
}

/** What the window adds to the report header. */
export interface ReportContext {
  lang: string;
  editions: number;
  modules: number;
}

export type UiLogKind = 'onerror' | 'rejection' | 'react' | 'ipc';

export const logApi = {
  entries: (after: number, limit = 500) => invoke<LogPage>('log_entries', { after, limit }),
  write: (level: 'error' | 'warn' | 'info', kind: UiLogKind, message: string) => invoke<boolean>('log_write', { level, kind, message }),
  clear: () => invoke<void>('log_clear'),
  openFolder: () => invoke<void>('log_open_folder'),
  /** Copies the diagnostics block (all entries or the given ones); returns the number of log lines. */
  copy: (context: ReportContext, seqs?: number[]) => invoke<number>('log_copy', { context, seqs: seqs ?? null }),
  /** Copies the diagnostics block and opens the GitHub bug form. */
  reportIssue: (context: ReportContext) => invoke<number>('log_report_issue', { context }),
};

/** Rust logged an error (at most every few seconds). */
export function listenLogError(cb: () => void): Promise<() => void> {
  return listen('app-log-error', () => cb());
}
