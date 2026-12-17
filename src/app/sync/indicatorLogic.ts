/**
 * Pure rules of the shell's sync indicator: its state, when it warns, the readable error of a
 * status code, the per-entity counts of the last run, and which one-time notices are due.
 */
import type { SyncRun, SyncStatus } from '../../ipc/api';
import { needsAttention } from './logic';

/** Waiting or failing longer than this turns the indicator into a warning. */
export const STUCK_MS = 10 * 60_000;

export type IndicatorLevel = 'hidden' | 'ok' | 'busy' | 'warn';

/**
 * What the indicator shows, each with its own icon and text (never colour alone):
 * - `idle`: linked, no successful sync yet in this session;
 * - `syncing`: a cycle runs, or the file is still arriving (a short wait);
 * - `upToDate`: the last cycle succeeded (with its time);
 * - `offline`: the folder or the file cannot be reached (no network, provider not running, file
 *   missing); retried with backoff;
 * - `error`: the user is needed (passphrase, foreign or newer file, refused encryption, writing
 *   stopped after failures, internal error) or a wait lasts longer than ten minutes;
 * - `conflicts`: conflict copies or deletes that wait for a decision;
 * - `paused`: the user paused sync.
 */
export type IndicatorState = 'hidden' | 'idle' | 'syncing' | 'upToDate' | 'offline' | 'error' | 'conflicts' | 'paused';

/** Codes of a folder or file that cannot be reached at the moment. */
const OFFLINE_CODES = ['E_TIMEOUT', 'E_IO', 'E_MISSING'];
/** Codes that are no trouble: another device wrote first, the file was found under a new name, the app quits. */
const QUIET_CODES = ['E_CHANGED', 'E_MOVED', 'E_CANCELLED'];

/** Time of day, with the date when it is not today. */
export function whenText(ms: number, lang: string, now: number): string {
  const d = new Date(ms);
  const sameDay = new Date(now).toDateString() === d.toDateString();
  const time = d.toLocaleTimeString(lang, { hour: '2-digit', minute: '2-digit' });
  return sameDay ? time : `${d.toLocaleDateString(lang, { day: 'numeric', month: 'short' })} ${time}`;
}

/** A state in which nothing reaches the file (not a short pass like `syncing`). */
export function isTrouble(s: SyncStatus): boolean {
  if (s.userPaused) return false;
  return s.state === 'waiting' || s.state === 'error' || (s.error != null && !QUIET_CODES.includes(s.error));
}

/** Entries that wait for the user's decision. */
export function attentionCount(s: SyncStatus): number {
  return Math.max(0, s.conflicts) + Math.max(0, s.held) + Math.max(0, s.heldDeletes ?? 0);
}

export function indicatorState(s: SyncStatus | null, troubleSince: number | null, now: number): IndicatorState {
  if (!s || !s.linked) return 'hidden';
  if (s.userPaused) return 'paused';
  const stuck = troubleSince != null && now - troubleSince > STUCK_MS;
  const offline = s.state === 'missing' || (s.error != null && OFFLINE_CODES.includes(s.error));
  if (offline) return stuck ? 'error' : 'offline';
  if (s.held > 0 || (s.heldDeletes ?? 0) > 0) return 'conflicts';
  if (needsAttention(s) || stuck) return 'error';
  if (s.conflicts > 0) return 'conflicts';
  if (s.state === 'syncing' || s.state === 'waiting') return 'syncing';
  return s.lastSyncAt != null ? 'upToDate' : 'idle';
}

/** The visual weight of a state. */
export function indicatorLevel(s: SyncStatus | null, troubleSince: number | null, now: number): IndicatorLevel {
  const st = indicatorState(s, troubleSince, now);
  if (st === 'hidden') return 'hidden';
  if (st === 'error' || st === 'conflicts') return 'warn';
  if (st === 'syncing') return 'busy';
  return 'ok';
}

/** Status codes with a text of their own (`sync.code.<code>`); others fall back to the state. */
export const CODE_TEXTS = [
  'E_VERIFY', 'E_CHANGED', 'E_PLACEHOLDER', 'E_PANIC', 'E_WRITE', 'E_TRUNCATED', 'E_TOO_LARGE', 'E_TIMEOUT', 'E_IO', 'E_MISSING', 'E_DB',
  'E_MOVED', 'E_CANCELLED', 'E_NEED_KEY', 'E_WRONG_KEY', 'E_MAGIC', 'E_MAJOR', 'E_DOWNGRADE', 'E_OTHER_SET', 'E_REMOVED', 'E_REJOIN',
] as const;

/**
 * The text key of a readable message for `code` (never the bare code): its own text, else the
 * text of the state it leads to, else a general one.
 */
export function errorKey(code: string, state: string): string {
  if ((CODE_TEXTS as readonly string[]).includes(code)) return `sync.code.${code}`;
  if (state && !['synced', 'syncing', 'unlinked', 'paused'].includes(state)) return `sync.state.${state}`;
  return 'syncInd.err.other';
}

/** Entities of the sync catalogue that have a label (`syncEnt.<entity>`); others count as `other`. */
export const ENTITY_LABELS = [
  'bookmark', 'bookmarkCategory', 'highlight', 'highlightLabel', 'note', 'document', 'folder', 'tag', 'tagLink', 'collection', 'collectionItem',
  'planState', 'planDay', 'customPlan', 'memoryVerse', 'history', 'prayerList', 'prayerItem', 'prayerLog', 'savedSearch', 'drillCard',
  'bookProject', 'bookBlock', 'slideDeck', 'readingPosition', 'lastRead', 'readChapter', 'readSection', 'strongFavorite', 'moduleFavorite',
  'readingPlace', 'userXref', 'xrefChain', 'xrefChainItem', 'audiobookState', 'audiobookBookmark', 'listeningDay', 'listeningBook', 'device', 'pref', 'other',
] as const;

/** Most rows of a count list shown; the rest are summed into one line. */
export const MAX_ROWS = 8;

/**
 * A count list of the last run for display: known entities by label key, unknown names as
 * `other` (a damaged or hostile status cannot inject labels), merged, largest first, at most
 * {@link MAX_ROWS} rows plus the sum of the rest.
 */
export function countRows(list: SyncRun['sent'] | undefined | null): { rows: { key: string; n: number }[]; rest: number; total: number } {
  const by = new Map<string, number>();
  for (const item of Array.isArray(list) ? list.slice(0, 200) : []) {
    if (!Array.isArray(item)) continue;
    const [e, n] = item;
    if (typeof n !== 'number' || !Number.isFinite(n) || n <= 0) continue;
    const name = (ENTITY_LABELS as readonly string[]).includes(String(e)) ? String(e) : 'other';
    by.set(name, (by.get(name) ?? 0) + Math.floor(n));
  }
  const all = [...by.entries()].map(([e, n]) => ({ key: `syncEnt.${e}`, n })).sort((a, b) => b.n - a.n || a.key.localeCompare(b.key));
  const total = all.reduce((a, r) => a + r.n, 0);
  const rows = all.slice(0, MAX_ROWS);
  return { rows, rest: total - rows.reduce((a, r) => a + r.n, 0), total };
}

export type NoticeEvent = 'heldDeletes' | 'removed' | 'security' | 'verify' | 'paused';

/** The conditions of a status that deserve a one-time notice. */
export function noticeEvents(s: SyncStatus): NoticeEvent[] {
  const out: NoticeEvent[] = [];
  if ((s.heldDeletes ?? 0) > 0) out.push('heldDeletes');
  if (s.state === 'removed') out.push('removed');
  if (s.state === 'security') out.push('security');
  if (s.error === 'E_VERIFY') out.push('verify');
  // a pause the user chose needs no notice
  if (s.state === 'paused' && !s.userPaused) out.push('paused');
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
