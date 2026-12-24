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

/**
 * Hook of the release-test bridge (`src/app/qa/bridge.ts` `ipcWatch`), used only behind
 * `__SOZZINI_QA__`: the flows count the reads of a pane and answer copies without the pasteboard.
 * The page cannot patch Tauri's own `invoke` (the app's modules hold their own reference).
 */
export const ipcQa: { wrap: (<T>(command: string, args: InvokeArgs | undefined, run: () => Promise<T>) => Promise<T>) | null } = { wrap: null };

export function invoke<T>(command: string, ...rest: [args?: InvokeArgs, options?: InvokeOptions]): Promise<T> {
  // The arguments as given (callers and test doubles see no extra `undefined`).
  const call = () => tauriInvoke<T>(command, ...rest);
  const wrap = __SOZZINI_QA__ ? ipcQa.wrap : null;
  const result = wrap ? wrap(command, rest[0], call) : call();
  // Test doubles may return plain values; the log commands never report themselves.
  if (onFailure && !command.startsWith('log_') && typeof (result as Promise<T> | undefined)?.catch === 'function') {
    const hook = onFailure;
    result.catch((e: unknown) => hook(command, e));
  }
  return result;
}
