/**
 * History panel model (pure): which entries this window sees, their area, labels, day groups,
 * the "Now" marker and how many steps a jump to an entry takes (V030-PLAN §3.5, §6 U2).
 *
 * - Entries come newest first (`undo_list`). A window undoes the scopes data, settings, app and
 *   its own session; entries of other sessions are shown greyed with that session's name.
 * - "Now" sits right above the newest entry this window would undo; undone entries (redo-able)
 *   are muted. Info entries (files written) are listed but never undone.
 * - A jump to a done entry undoes every newer done entry of the view; a jump to an undone entry
 *   redoes it and every older undone entry of the view.
 */
import type { Anchor } from '../../ipc/api';
import type { UndoEntry } from '../../ipc/undo';
import { translate, type UiLang } from '../../app/i18n';
import { anchorLabel } from '../../app/userData';

export type HistoryArea = 'data' | 'layout' | 'settings';
export type HistoryFilter = 'all' | HistoryArea;
export const HISTORY_FILTERS: readonly HistoryFilter[] = ['all', 'data', 'layout', 'settings'];

/** Jumps longer than this ask first. */
export const CONFIRM_STEPS = 10;

export function entryArea(e: Pick<UndoEntry, 'scope'>): HistoryArea {
  if (e.scope === 'data') return 'data';
  if (e.scope === 'settings') return 'settings';
  return 'layout';
}

/** Session id of a session-scoped entry, else null. */
export function entrySession(e: Pick<UndoEntry, 'scope'>): string | null {
  return e.scope.startsWith('session:') ? e.scope.slice('session:'.length) : null;
}

/** Does ⌘Z in the window of `session` reach this entry's scope? */
export function inView(e: Pick<UndoEntry, 'scope'>, session: string | null): boolean {
  const s = entrySession(e);
  return s === null || s === session;
}

/** Can this window undo or redo the entry at all (its scope, not an info entry)? */
export function steppable(e: Pick<UndoEntry, 'scope' | 'kind'>, session: string | null): boolean {
  return e.kind !== 'info' && inView(e, session);
}

function isAnchor(v: unknown): v is Anchor {
  return typeof v === 'object' && v !== null && ((v as { type?: unknown }).type === 'bible' || (v as { type?: unknown }).type === 'work');
}

/** The entry's label in `lang`: its key with its args (anchors formatted as references). */
export function entryLabel(e: Pick<UndoEntry, 'labelKey' | 'labelArgs'>, lang: UiLang): string {
  const vars: Record<string, string | number> = {};
  for (const [k, v] of Object.entries(e.labelArgs ?? {})) {
    if (typeof v === 'string' || typeof v === 'number') vars[k] = v;
    else if (isAnchor(v)) vars[k] = anchorLabel(v, lang);
  }
  const text = translate(lang, e.labelKey, vars);
  return text === e.labelKey ? translate(lang, 'history.unknown') : text;
}

/** Local calendar day of a timestamp (`YYYY-MM-DD`). */
export function dayKey(ms: number): string {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export type HistoryRow =
  | { kind: 'day'; key: string; at: number }
  | { kind: 'now' }
  | { kind: 'entry'; entry: UndoEntry; area: HistoryArea; own: boolean; steps: number | null };

/** Id of the entry ⌘Z would undo in this view (newest done, steppable); null if none. */
export function currentId(entries: readonly UndoEntry[], session: string | null): number | null {
  for (const e of entries) if (e.state === 'done' && steppable(e, session)) return e.id;
  return null;
}

/** Steps a jump to `target` takes in this view (0 = it is the current point); null if impossible. */
export function jumpSteps(entries: readonly UndoEntry[], target: UndoEntry, session: string | null): number | null {
  if (!steppable(target, session)) return null;
  let n = 0;
  for (const e of entries) {
    if (!steppable(e, session) || e.state !== target.state) continue;
    if (target.state === 'done' ? e.id > target.id : e.id <= target.id) n += 1;
  }
  return n;
}

/**
 * Rows to show: day headers, entries of the filter (newest first) and the "Now" marker above the
 * current entry (at the end when everything in view is undone).
 */
export function historyRows(entries: readonly UndoEntry[], session: string | null, filter: HistoryFilter): HistoryRow[] {
  const now = currentId(entries, session);
  const rows: HistoryRow[] = [];
  let day = '';
  let marked = false;
  for (const e of entries) {
    const area = entryArea(e);
    if (filter !== 'all' && area !== filter) continue;
    if (!marked && now !== null && e.id <= now) {
      rows.push({ kind: 'now' });
      marked = true;
    }
    const key = dayKey(e.createdAt);
    if (key !== day) {
      day = key;
      // A day that starts at the current entry keeps its header above the marker.
      const last = rows[rows.length - 1];
      if (last?.kind === 'now') rows.splice(rows.length - 1, 0, { kind: 'day', key, at: e.createdAt });
      else rows.push({ kind: 'day', key, at: e.createdAt });
    }
    rows.push({ kind: 'entry', entry: e, area, own: inView(e, session), steps: jumpSteps(entries, e, session) });
  }
  if (!marked && rows.length > 0) rows.push({ kind: 'now' });
  return rows;
}

/** "Heute" / "Gestern" / a date, for a day header. */
export function dayLabel(at: number, lang: UiLang, now = Date.now()): string {
  const key = dayKey(at);
  if (key === dayKey(now)) return translate(lang, 'history.today');
  if (key === dayKey(now - 86_400_000)) return translate(lang, 'history.yesterday');
  const locale = lang === 'de' ? 'de-DE' : lang === 'pl' ? 'pl-PL' : 'en-GB';
  return new Date(at).toLocaleDateString(locale, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
}

/** What changed between two loads of the list: the newest entry whose state flipped. */
export function changedStep(before: readonly UndoEntry[], after: readonly UndoEntry[]): { entry: UndoEntry; direction: 'undo' | 'redo' } | null {
  const old = new Map(before.map((e) => [e.id, e.state]));
  let best: UndoEntry | null = null;
  for (const e of after) {
    const was = old.get(e.id);
    if (was && was !== e.state && (!best || e.updatedAt > best.updatedAt)) best = e;
  }
  return best ? { entry: best, direction: best.state === 'undone' ? 'undo' : 'redo' } : null;
}
