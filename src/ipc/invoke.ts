/**
 * `invoke` of every IPC module (`src/ipc/*.ts`): Tauri's own, plus a note in the app log when a
 * command fails (V031-PLAN P1). Only the command name and the error reach the log, never the
 * arguments (they may hold note text, a search query or protected text); the failure still goes to
 * the caller unchanged.
 */
import { invoke as tauriInvoke, type InvokeArgs, type InvokeOptions } from '@tauri-apps/api/core';

type FailureHook = (command: string, error: unknown) => void;

let onFailure: FailureHook | null = null;

/** Set by the log forwarding (`src/app/log/forward.ts`); `null` switches it off. */
export function setInvokeFailureHook(hook: FailureHook | null): void {
  onFailure = hook;
}

export function invoke<T>(command: string, ...rest: [args?: InvokeArgs, options?: InvokeOptions]): Promise<T> {
  // The arguments as given (callers and test doubles see no extra `undefined`).
  const result = tauriInvoke<T>(command, ...rest);
  // Test doubles may return plain values; the log commands never report themselves.
  if (onFailure && !command.startsWith('log_') && typeof (result as Promise<T> | undefined)?.catch === 'function') {
    const hook = onFailure;
    result.catch((e: unknown) => hook(command, e));
  }
  return result;
}
