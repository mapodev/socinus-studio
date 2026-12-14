/** Pure rules of the shell's sync indicator: when it warns, and which one-time notices are due. */
import type { SyncStatus } from '../../ipc/api';
import { needsAttention } from './logic';

/** Waiting or failing longer than this turns the indicator into a warning. */
export const STUCK_MS = 10 * 60_000;

export type IndicatorLevel = 'hidden' | 'ok' | 'busy' | 'warn';

/** A state in which nothing reaches the file (not a short pass like `syncing`). */
export function isTrouble(s: SyncStatus): boolean {
  return s.state === 'waiting' || s.state === 'error' || (s.error != null && s.error !== 'E_CHANGED');
}

export function indicatorLevel(s: SyncStatus | null, troubleSince: number | null, now: number): IndicatorLevel {
  if (!s || !s.linked) return 'hidden';
  if (needsAttention(s)) return 'warn';
  if (troubleSince != null && now - troubleSince > STUCK_MS) return 'warn';
  if (s.state === 'syncing') return 'busy';
  return 'ok';
}

export type NoticeEvent = 'heldDeletes' | 'removed' | 'security' | 'verify' | 'paused';

/** The conditions of a status that deserve a one-time notice. */
export function noticeEvents(s: SyncStatus): NoticeEvent[] {
  const out: NoticeEvent[] = [];
  if ((s.heldDeletes ?? 0) > 0) out.push('heldDeletes');
  if (s.state === 'removed') out.push('removed');
  if (s.state === 'security') out.push('security');
  if (s.error === 'E_VERIFY') out.push('verify');
  if (s.state === 'paused') out.push('paused');
  return out;
}

/**
 * The events that appeared since `seen` (each notified once while it lasts; one that ends and
 * comes back is notified again). Returns the new `seen` and the events to notify.
 */
export function freshEvents(seen: ReadonlySet<NoticeEvent>, s: SyncStatus): { seen: Set<NoticeEvent>; fresh: NoticeEvent[] } {
  const now = noticeEvents(s);
  return { seen: new Set(now), fresh: now.filter((e) => !seen.has(e)) };
}
