/**
 * Sections whose load failed, with the moment a new attempt may go out. The work reader checks
 * its scroll position on every frame and would otherwise ask again for the same section right
 * away: during a reading pause that is an IPC call, a guard lock and two file reads per frame,
 * each failing again. A reading pause waits its minutes, any other failure [`RETRY_MS`].
 */
import { parseGuardError } from '../../ipc/api';

/** Wait after a failure that names no pause. */
export const RETRY_MS = 5_000;

export class LoadBackoff {
  private readonly until = new Map<number, number>();

  /** Whether a new attempt for `id` has to wait. */
  blocked(id: number, now = Date.now()): boolean {
    const at = this.until.get(id);
    if (at == null) return false;
    if (now >= at) {
      this.until.delete(id);
      return false;
    }
    return true;
  }

  /** Remembers a failed load of `id`. */
  fail(id: number, error: unknown, now = Date.now()): void {
    const g = parseGuardError(error);
    const wait = g && (g.kind === 'readPause' || g.kind === 'exportPause') ? Math.max(1, g.minutes) * 60_000 : RETRY_MS;
    this.until.set(id, now + wait);
  }

  /** The user acted (opened a section, another work): every section may be asked for again. */
  clear(): void {
    this.until.clear();
  }
}
