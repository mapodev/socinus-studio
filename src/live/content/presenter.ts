/**
 * The presenter (docs/livestream/PLAN.md §13.3 "Presenter", package S8), Live Studio side: what the
 * presenter dock shows (on air, next, the current entry's notes, the run clock of its group against
 * `group.plannedS`) and the clicker's "blank" action (a toggle: the spec's Clear button is the
 * content panel's; B puts back what it took off).
 *
 * Nothing of the presenter is a source: notes and the clock stay in the Live Studio's own panel and
 * never reach a painter or the worker (the take path builds pages from payload fields only).
 *
 * Clickers send PageDown, PageUp, B and "." (`slides/sync.ts` `keyAction`). L's hotkey map binds
 * PageDown and PageUp to `run-next` and `run-prev`; S8 adds `presenter-blank` with B and "." as
 * default keys (`hotkeys.ts` `defaultMap`). Bare keys act only while the Live Studio has the focus
 * (and not while typing); system-wide keys need a modifier, so typing in another app never blanks
 * the stream.
 */
import { createStore, type StoreApi } from 'zustand/vanilla';
import { addTexts } from '../../app/i18n';
import { registerHotkeyAction } from '../hotkeys';
import type { RunGroup, RunItem } from '../scene/model';
import { bibleLayersOf, runSheetOf, type VerseOnAir } from '../sources/bible';
import type { LiveStore } from '../store';
import { contentStateOf } from './cards';
import { contentControllerOf, type ContentController } from './run';

addTexts({
  de: { 'live.hotkeys.a.presenter-blank': 'Vortrag: Einblendungen aus- und wieder einblenden (Presenter-Taste B)' },
  en: { 'live.hotkeys.a.presenter-blank': 'Presenter: blank and restore overlays (clicker key B)' },
  pl: { 'live.hotkeys.a.presenter-blank': 'Prezenter: ukryj i przywróć nakładki (klawisz pilota B)' },
});

/** The group an entry belongs to for the run clock: its document and cue, else the entry alone. */
export function clockKeyOf(item: RunItem | undefined): string | null {
  if (!item) return null;
  return item.group ? `${item.group.docId}\u001f${item.group.cueId}` : `entry\u001f${item.id}`;
}

/** Since when the group on air has run (ms), and its key. */
export interface PresenterClock {
  key: string | null;
  since: number | null;
}

/**
 * The clock after `onAir` went on air at `now`: a new group starts it again; the same group, or
 * nothing on air (a clear between two entries), keeps it running.
 */
export function nextClock(prev: PresenterClock, onAir: RunItem | undefined, now: number): PresenterClock {
  const key = clockKeyOf(onAir);
  if (key === null || key === prev.key) return prev;
  return { key, since: now };
}

export interface PresenterView {
  onAir: RunItem | null;
  next: RunItem | null;
  /** The entry's own notes, else its group's (cue notes sit on the group's first entry). */
  notes: string;
  group: RunGroup | null;
  /** Seconds the group has run, null before anything went on air. */
  elapsedS: number | null;
  plannedS: number | null;
  /** Elapsed beyond the plan (shown in carmine). */
  over: boolean;
}

/** Notes of an entry, else of the first entry of its cue that has some. */
export function notesOf(list: readonly RunItem[], item: RunItem | undefined): string {
  if (!item) return '';
  if (item.notes) return item.notes;
  const g = item.group;
  if (!g?.cueId) return '';
  return list.find((r) => r.group?.docId === g.docId && r.group.cueId === g.cueId && r.notes)?.notes ?? '';
}

/**
 * The presenter's picture of the run (pure). `atId` is the entry the run stands at: its notes stay
 * while nothing is on air (blanked, cleared).
 */
export function presenterView(list: readonly RunItem[], onAirId: string | null, nextId: string | null, clock: PresenterClock, now: number, atId: string | null = null): PresenterView {
  const onAir = (onAirId && list.find((r) => r.id === onAirId)) || null;
  const next = (nextId && list.find((r) => r.id === nextId)) || null;
  const at = onAir ?? ((atId && list.find((r) => r.id === atId)) || undefined);
  // The clock's own group (not the entry on air): elapsed and plan always belong together, also in
  // the render before `tickClock` moved the clock to a new group.
  const group = (clock.key !== null && list.find((r) => clockKeyOf(r) === clock.key)?.group) || null;
  const elapsedS = clock.since === null ? null : Math.max(0, Math.floor((now - clock.since) / 1000));
  const plannedS = group?.plannedS ?? null;
  return { onAir, next, notes: notesOf(list, at), group, elapsedS, plannedS, over: elapsedS !== null && plannedS !== null && plannedS > 0 && elapsedS > plannedS };
}

const clocks = new WeakMap<LiveStore, StoreApi<PresenterClock>>();

/** The run clock of a Live Studio window (memory only). */
export function presenterClockOf(live: LiveStore): StoreApi<PresenterClock> {
  let s = clocks.get(live);
  if (!s) clocks.set(live, (s = createStore<PresenterClock>()(() => ({ key: null, since: null }))));
  return s;
}

/**
 * Moves the clock to what is on air now (call on every change of the run; cheap when unchanged).
 * A group no longer in the run sheet (another show, a re-sent document) stops it.
 */
export function tickClock(live: LiveStore, controller: ContentController, list: readonly RunItem[], now: number = Date.now()): void {
  const clock = presenterClockOf(live);
  const id = controller.onAirId();
  const prev = clock.getState();
  let next = nextClock(prev, id ? list.find((r) => r.id === id) : undefined, now);
  if (next === prev && prev.key !== null && !list.some((r) => clockKeyOf(r) === prev.key)) next = { key: null, since: null };
  if (next !== prev) clock.setState(next, true);
}

/** What the clicker's B took off: to put back when it is pressed again. */
export interface Blanked {
  /** Its run-sheet entry (null: a verse from the Verse panel, or a passage still loading). */
  entryId: string | null;
  /** The Verse panel's verse that was shown (it stays ready in E's layers; another one is not put back). */
  verse: VerseOnAir | null;
  /** `ContentState.clears` after the blank: anything on air and off since makes this stale. */
  clears: number;
}

const blanks = new WeakMap<LiveStore, StoreApi<{ was: Blanked | null }>>();

/** What B took off in a Live Studio window (memory only), null when nothing is to put back. */
export function blankOf(live: LiveStore): StoreApi<{ was: Blanked | null }> {
  let s = blanks.get(live);
  if (!s) blanks.set(live, (s = createStore<{ was: Blanked | null }>()(() => ({ was: null }))));
  return s;
}

/** Whether B blanked and nothing went on air since (the dock's button shows "restore"). */
export function isBlanked(live: LiveStore, was: Blanked | null = blankOf(live).getState().was): boolean {
  return was !== null && was.clears === contentStateOf(live).getState().clears && contentControllerOf(live)?.showing() === null;
}

/**
 * The clicker's B: everything of the content on air goes off (an aside card, a verse from the Verse
 * panel and a take still waiting too); pressed again, exactly that comes back. When nothing is
 * remembered (it was cleared otherwise, something else went on air and off since), the entry at
 * the run's position comes back. Putting back is a take: the card starts at its first page again
 * and a recording logs its mark again (protected text comes from the window's caches, no new
 * export).
 */
export async function blank(live: LiveStore): Promise<boolean> {
  const c = contentControllerOf(live);
  if (!c) return false;
  const memory = blankOf(live);
  const on = c.showing();
  if (on) {
    const bs = bibleLayersOf(live)?.state.getState();
    const verse = on.entryId === null && bs?.shown ? bs.verse : null;
    c.clear();
    memory.setState({ was: { entryId: on.entryId, verse, clears: contentStateOf(live).getState().clears } });
    return true;
  }
  const was = memory.getState().was;
  memory.setState({ was: null });
  const fresh = was !== null && was.clears === contentStateOf(live).getState().clears;
  const list = runSheetOf(live.getState().show);
  const bible = bibleLayersOf(live);
  if (fresh && was.entryId !== null) {
    const item = list.find((r) => r.id === was.entryId);
    if (item) return c.take(item);
  }
  if (fresh && was.verse && bible?.state.getState().verse === was.verse) {
    bible.setShown(true);
    return true;
  }
  const pos = bible?.state.getState().runItem ?? null;
  const item = pos ? list.find((r) => r.id === pos) : undefined;
  return item ? c.take(item) : false;
}

registerHotkeyAction({ id: 'presenter-blank', group: 'run', label: (t) => t('live.hotkeys.a.presenter-blank'), run: ({ store }) => blank(store) });
