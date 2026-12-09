/**
 * Forwards what goes wrong in this window to the app log (V031-PLAN P1): uncaught errors, unhandled
 * promise rejections, React render errors and failed IPC calls (command name and error only, never
 * the arguments). Rust cuts every message and scrubs quoted values, so a note, a search query or a
 * work quote inside an error message never reaches the log.
 */
import { inTauri } from '../../ipc/api';
import { setInvokeFailureHook } from '../../ipc/invoke';
import { logApi, type UiLogKind } from '../../ipc/log';

/** Stack frames kept per error. */
const FRAMES = 5;
const MAX_LINE = 240;

function clip(s: string, max: number): string {
  return s.length > max ? `${s.slice(0, max)}…` : s;
}

/** Message of anything thrown or rejected. */
export function errorText(err: unknown): string {
  if (err instanceof Error) return `${err.name}: ${err.message}`;
  if (typeof err === 'string') return err;
  if (err && typeof err === 'object' && 'message' in err && typeof (err as { message: unknown }).message === 'string') return (err as { message: string }).message;
  try {
    return clip(JSON.stringify(err) ?? String(err), MAX_LINE);
  } catch {
    return String(err);
  }
}

/** Message plus the first stack frames (or React component frames), each line cut. */
export function formatError(err: unknown, stack?: string | null): string {
  const head = clip(errorText(err).split('\n')[0] ?? '', MAX_LINE * 2);
  const frames = (stack ?? (err instanceof Error ? err.stack : '') ?? '')
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l && !head.includes(l))
    .slice(0, FRAMES)
    .map((l) => `  ${clip(l, MAX_LINE)}`);
  return [head, ...frames].join('\n');
}

/** Browser noise that is not an error of the app. */
export function isNoise(message: string): boolean {
  return /^ResizeObserver loop/.test(message) || message === 'Script error.';
}

export function logUiError(kind: UiLogKind, err: unknown, stack?: string | null): void {
  if (!inTauri()) return;
  const text = formatError(err, stack);
  if (isNoise(text.replace(/^Error: /, ''))) return;
  void logApi.write('error', kind, text).catch(() => undefined);
}

let installed = false;

/** Starts forwarding (once per window). */
export function installLogForwarding(): void {
  if (installed || !inTauri()) return;
  installed = true;
  window.addEventListener('error', (e: ErrorEvent) => {
    if (isNoise(e.message)) return;
    const where = e.filename ? `\n  at ${e.filename.replace(/^[a-z]+:\/\/[^/]+/, '')}:${e.lineno}:${e.colno}` : '';
    logUiError('onerror', e.error ?? e.message, e.error instanceof Error ? undefined : where);
  });
  window.addEventListener('unhandledrejection', (e: PromiseRejectionEvent) => logUiError('rejection', e.reason));
  setInvokeFailureHook((command, error) => {
    void logApi.write('warn', 'ipc', `${command} failed: ${clip(errorText(error), 300)}`).catch(() => undefined);
  });
}
