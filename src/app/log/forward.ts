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
/**
 * Coarse limit of a message sent to Rust. Rust scrubs the quoted values first and cuts then: a cut
 * here would separate a quoted value from its closing quote.
 */
export const MAX_TEXT = 8_000;

function clip(s: string, max: number): string {
  return s.length > max ? `${s.slice(0, max)}…` : s;
}

/** Message of anything thrown or rejected. */
export function errorText(err: unknown): string {
  if (err instanceof Error) return `${err.name}: ${err.message}`;
  if (typeof err === 'string') return err;
  if (err && typeof err === 'object' && 'message' in err && typeof (err as { message: unknown }).message === 'string') return (err as { message: string }).message;
  try {
    return clip(JSON.stringify(err) ?? String(err), MAX_TEXT);
  } catch {
    return String(err);
  }
}

/** Message plus the first stack frames (or React component frames), cut as a whole. */
export function formatError(err: unknown, stack?: string | null): string {
  const head = errorText(err).split('\n')[0] ?? '';
  const frames = (stack ?? (err instanceof Error ? err.stack : '') ?? '')
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l && !head.includes(l))
    .slice(0, FRAMES)
    .map((l) => `  ${l}`);
  return clip([head, ...frames].join('\n'), MAX_TEXT);
}

/** Browser noise that is not an error of the app. */
export function isNoise(message: string): boolean {
  return /^ResizeObserver loop/.test(message) || message === 'Script error.';
}

/**
 * Client-side limit of the log forwarding: at most `limit` messages per `windowMs`, and the same
 * message once per `repeatMs`. Rust caps the log too, but only after each message crossed the IPC
 * bridge to the main thread: a handler that throws every frame or a command failing in a refetch
 * loop would otherwise turn one fault into a stream of IPC calls that freezes the UI. What is
 * dropped is counted and reported with the next message that passes.
 */
export function logThrottle(limit = 20, windowMs = 10_000, repeatMs = 5_000, now: () => number = Date.now) {
  const sent: number[] = [];
  const recent = new Map<string, number>();
  let dropped = 0;
  return {
    /** Whether `text` may be sent now, and how many messages were dropped before it. */
    admit(text: string): { send: boolean; dropped: number } {
      const t = now();
      while (sent.length > 0 && sent[0]! <= t - windowMs) sent.shift();
      for (const [m, at] of recent) if (at <= t - repeatMs) recent.delete(m);
      if (recent.has(text) || sent.length >= limit) {
        dropped++;
        return { send: false, dropped: 0 };
      }
      sent.push(t);
      recent.set(text, t);
      const before = dropped;
      dropped = 0;
      return { send: true, dropped: before };
    },
  };
}

const throttle = logThrottle();

/** Sends one message through the throttle; the count of dropped ones rides along. */
function send(level: 'error' | 'warn', kind: UiLogKind, text: string): void {
  const { send, dropped } = throttle.admit(text);
  if (!send) return;
  const note = dropped > 0 ? `\n  (${dropped} earlier message(s) of this window dropped by the rate limit)` : '';
  void logApi.write(level, kind, text + note).catch(() => undefined);
}

export function logUiError(kind: UiLogKind, err: unknown, stack?: string | null): void {
  if (!inTauri()) return;
  const text = formatError(err, stack);
  if (isNoise(text.replace(/^Error: /, ''))) return;
  send('error', kind, text);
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
    send('warn', 'ipc', clip(`${command} failed: ${errorText(error)}`, MAX_TEXT));
  });
}
