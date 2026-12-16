/**
 * When Studio mentions the forum by itself (besides Help › Forum…, About and the start page card):
 *
 * - **One-time hint** (`ForumHint`): a small, non-modal note in the corner, shown once per
 *   installation — on the first start after updating to the version that added the forum (once the
 *   first-steps strip is gone), or, for a new installation, on a start at least `FEW_DAYS_MS` after
 *   its first one. Same rules as the "Report a problem" hint (`../log/hintState.ts`): never during a
 *   presentation or in focus mode, only in the window the user is looking at, never in screenshot
 *   mode, and never in a window session that already showed the report hint (one hint at a time).
 * - **Start page card** (`ForumCard`): stays until "Don't show again".
 *
 * Both flags live under their own one-way storage keys, not in the persisted settings: a window
 * holding stale settings must never write them back (see `HINTS_DONE_KEY` in `store.ts`).
 */
import { create } from 'zustand';
import { inTauri } from '../../ipc/api';
import { useSettings } from '../store';

/** The one-time hint was shown (or the forum was opened, which makes it pointless). */
export const FORUM_HINT_KEY = 'sozzini.forumHint';
/** First start of this installation with the forum feature (ms since epoch). */
export const FORUM_SINCE_KEY = 'sozzini.forumSince';
/** The start page card was dismissed with "Don't show again". */
export const FORUM_CARD_KEY = 'sozzini.forumCard';

/** A new installation hears of the forum on a start this long after its first one. */
export const FEW_DAYS_MS = 3 * 24 * 60 * 60 * 1000;
/** Delay of the hint after the start (ms): after the report hint's 20 s, once the user is at work. */
export const FORUM_AFTER_START_MS = 90_000;

function storage(): Storage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}

function read(key: string): string | null {
  try {
    return storage()?.getItem(key) ?? null;
  } catch {
    return null;
  }
}

function write(key: string, value: string): void {
  try {
    storage()?.setItem(key, value);
  } catch {
    /* storage full or unavailable: the hint or card may come once more */
  }
}

export function forumHintDone(): boolean {
  return read(FORUM_HINT_KEY) === '1';
}

export function markForumHintDone(): void {
  write(FORUM_HINT_KEY, '1');
}

/**
 * Whether this start is a reason for the hint.
 * `since`: first start with the forum feature (null = this is it); `existingInstall`: settings were
 * saved before this window loaded (an updated installation, not a first start).
 */
export function forumHintDue(c: { now: number; since: number | null; existingInstall: boolean; firstStepsDismissed: boolean }): boolean {
  if (c.since == null) return c.existingInstall && c.firstStepsDismissed;
  return c.now - c.since >= FEW_DAYS_MS;
}

/** Reads the first start with the forum feature, recording `now` if there is none yet. */
export function forumSince(now: number): number | null {
  const v = Number(read(FORUM_SINCE_KEY) ?? NaN);
  if (Number.isFinite(v) && v > 0) return v;
  write(FORUM_SINCE_KEY, String(now));
  return null;
}

export interface ForumHintConditions {
  done: boolean;
  pending: boolean;
  focusMode: boolean;
  presenting: boolean;
  windowFocused: boolean;
  /** The report hint has come up in this window session (one hint per session). */
  reportHint: boolean;
  muted: boolean;
}

export function shouldShowForumHint(c: ForumHintConditions): boolean {
  return !c.done && c.pending && c.windowFocused && !c.focusMode && !c.presenting && !c.reportHint && !c.muted;
}

export const useForumHint = create<{ pending: boolean }>()(() => ({ pending: false }));

/** Settings were saved before this window loaded: an installation that ran before. */
const EXISTING_INSTALL = read('sozzini.settings') != null;

/** Decides at start whether this window should mention the forum; returns the stop function. */
export function startForumHint(now = Date.now(), existingInstall = EXISTING_INSTALL): () => void {
  if (!inTauri() || forumHintDone()) return () => undefined;
  const since = forumSince(now);
  // The card was dismissed: the user knows the forum.
  if (read(FORUM_CARD_KEY) === '1') return () => undefined;
  if (!forumHintDue({ now, since, existingInstall, firstStepsDismissed: useSettings.getState().hintsDismissed })) return () => undefined;
  const timer = window.setTimeout(() => useForumHint.setState({ pending: true }), FORUM_AFTER_START_MS);
  return () => window.clearTimeout(timer);
}

// ---------------------------------------------------------------------------------------------
// Start page card

export const useForumCard = create<{ dismissed: boolean }>()(() => ({ dismissed: read(FORUM_CARD_KEY) === '1' }));

/** "Don't show again" on the start page card (one-way, for every window). */
export function dismissForumCard(): void {
  write(FORUM_CARD_KEY, '1');
  useForumCard.setState({ dismissed: true });
}

if (typeof window !== 'undefined') {
  // Another window dismissed the card: hide it here too.
  window.addEventListener('storage', (e) => {
    if (e.key === FORUM_CARD_KEY && e.newValue === '1') useForumCard.setState({ dismissed: true });
  });
}
