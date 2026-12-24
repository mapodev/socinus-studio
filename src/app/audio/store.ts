/**
 * The audiobook player as a window sees it (plan 1.0.0 AB3, ADR 0011 point 7). The player itself
 * runs in Rust (AB2): every command answers with its state, `audiobooks://state` repeats the state
 * to every workspace window on each change, and `audiobooks://position` carries the position about
 * ten times a second while playing. Between two position events the position is interpolated with
 * the speed (never more than half a second ahead of the last event), so bars and clocks move
 * smoothly without asking Rust.
 *
 * Also here: the listener's preferences of this device (skip lengths, keeping imported files in
 * place), persisted as `sozzini.audiobooks` and undoable like the other settings, and the commands
 * the top bar, the panel, the menus and the palette share (failures become a notice).
 */
import { useEffect, useReducer } from 'react';
import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { translate } from '../i18n';
import { useSettings } from '../store';
import { useUi } from '../ui';
import { recordUi, registerUndoHandler } from '../undo';
import { errorTextNow } from '../userData';
import { openPanel } from '../workspaceApi';
import {
  AUDIOBOOK_RATE,
  AUDIOBOOK_SKIP_MS,
  audiobookErrorKey,
  audiobookPlayerApi,
  audiobooksApi,
  inTauri,
  listenAudiobookPosition,
  listenAudiobookState,
  type AudiobookPlayerState,
  type AudiobookPosition,
  type AudiobookSleep,
} from '../../ipc/api';
import { formatClock } from './format';
import { libraryList } from './library';
import { startAudioOwner } from './owner';
import './texts';
import '../../panels/audiobooks/texts'; // the player's and the import's error texts (AB1/AB2)

// ---- player state --------------------------------------------------------------------------------

/** The last position the player reported, and when it arrived (`performance.now()`). */
export interface PlayerClock {
  id: string;
  positionMs: number;
  chapterIndex: number | null;
  sleepRemainingMs: number | null;
  /** The sleep timer's fade (1 = full volume). */
  volume: number;
  at: number;
}

export interface AudioState {
  player: AudiobookPlayerState | null;
  clock: PlayerClock | null;
}

export const useAudio = create<AudioState>()(() => ({ player: null, clock: null }));

const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());
/** How far the interpolation may run ahead of the last position event (ms of wall time). */
const AHEAD_MAX_MS = 500;

/** Takes a state the player sent or answered with. */
export function applySnapshot(s: AudiobookPlayerState): void {
  const before = useAudio.getState().clock;
  const volume = s.status === 'playing' && before?.id === s.id ? before.volume : 1;
  useAudio.setState({
    player: s,
    clock: s.id ? { id: s.id, positionMs: s.positionMs, chapterIndex: s.chapterIndex, sleepRemainingMs: s.sleepRemainingMs, volume, at: now() } : null,
  });
}

/** Takes a position event (ignored unless it is of the loaded book: its state event follows). */
export function applyPosition(p: AudiobookPosition): void {
  const { player } = useAudio.getState();
  if (!player || player.id !== p.id) return;
  useAudio.setState({ clock: { ...p, at: now() } });
}

/** The position at `t` (ms of `performance.now()`), interpolated while playing. */
export function livePosition(s: AudioState, t = now()): number {
  const { player, clock } = s;
  if (!player) return 0;
  if (!clock || clock.id !== player.id) return player.positionMs;
  if (player.status !== 'playing') return clock.positionMs;
  const ahead = Math.min(Math.max(0, t - clock.at), AHEAD_MAX_MS) * player.rate;
  return Math.min(clock.positionMs + ahead, player.totalMs);
}

/** The live position, re-read every `everyMs` while playing (and on every state change). */
export function useLivePosition(everyMs = 250): number {
  const playing = useAudio((s) => s.player?.status === 'playing');
  useAudio((s) => s.player);
  // Paused: follow the reported position (a seek); playing: the ticks below.
  useAudio((s) => (playing ? 0 : (s.clock?.positionMs ?? 0)));
  const [, tick] = useReducer((n: number) => n + 1, 0);
  useEffect(() => {
    if (!playing) return;
    const id = window.setInterval(tick, everyMs);
    return () => window.clearInterval(id);
  }, [playing, everyMs]);
  return livePosition(useAudio.getState());
}

// ---- connection ----------------------------------------------------------------------------------

let users = 0;
let disconnect: (() => void) | null = null;

/** Follows the player in this window (state, position, the audio owner); returns the release. */
export function connectAudio(): () => void {
  users += 1;
  if (users === 1) disconnect = start();
  let released = false;
  return () => {
    if (released) return;
    released = true;
    users -= 1;
    if (users === 0) {
      disconnect?.();
      disconnect = null;
    }
  };
}

/**
 * State events received in this window. Every command that changes the player publishes a state
 * event before it answers, and events arrive in order; an answer (or the first query) arrives on
 * another path and may be older than an event received meanwhile: then the events stand.
 */
let stateEvents = 0;

/** Applies an answer asked for when `asked` events had arrived, unless a newer event came since. */
function applyAnswer(s: AudiobookPlayerState, asked: number): void {
  if (stateEvents === asked) applySnapshot(s);
}

function start(): () => void {
  if (!inTauri()) return () => undefined;
  const offs = [
    listenAudiobookState((s) => {
      stateEvents += 1;
      applySnapshot(s);
    }),
    listenAudiobookPosition(applyPosition),
  ];
  const asked = stateEvents;
  void audiobookPlayerApi
    .state()
    .then((s) => applyAnswer(s, asked))
    .catch(() => undefined);
  const stopOwner = startAudioOwner();
  return () => {
    for (const off of offs) void off.then((f) => f()).catch(() => undefined);
    stopOwner();
  };
}

// ---- commands ------------------------------------------------------------------------------------

/** The notice for a failed command (`[audiobook:<code>]` errors in the user's words). */
export function audioErrorText(e: unknown): string {
  const key = audiobookErrorKey(e);
  if (key) {
    const text = translate(useSettings.getState().uiLang, key);
    if (text !== key) return text;
  }
  return errorTextNow(e);
}

function notify(e: unknown): void {
  useUi.getState().showNotice({ text: audioErrorText(e), error: true });
}

async function run(f: () => Promise<AudiobookPlayerState>): Promise<AudiobookPlayerState | null> {
  if (!inTauri()) return null;
  const asked = stateEvents;
  try {
    const s = await f();
    applyAnswer(s, asked);
    return s;
  } catch (e) {
    notify(e);
    return null;
  }
}

/** Speeds of the quick choices (ADR 0011 point 7: presets and fine steps of 0.05). */
export const RATE_PRESETS: readonly number[] = [0.75, 1, 1.25, 1.5, 1.75, 2, 2.5, 3];

const clampRate = (r: number) => Math.min(AUDIOBOOK_RATE.max, Math.max(AUDIOBOOK_RATE.min, Math.round(r / AUDIOBOOK_RATE.step) * AUDIOBOOK_RATE.step));

/** The next preset above (`dir` 1) or below (-1) `rate`; 0.5× is the lowest step. */
export function nextRate(rate: number, dir: 1 | -1): number {
  const steps = [AUDIOBOOK_RATE.min, ...RATE_PRESETS];
  const next = dir > 0 ? steps.find((r) => r > rate + 1e-6) : [...steps].reverse().find((r) => r < rate - 1e-6);
  return next ?? (dir > 0 ? AUDIOBOOK_RATE.max : AUDIOBOOK_RATE.min);
}

/** `rate` one fine step (0.05) faster or slower, within 0.5–3. */
export function fineRate(rate: number, dir: 1 | -1): number {
  return Number(clampRate(rate + dir * AUDIOBOOK_RATE.step).toFixed(2));
}

/** The speed last asked for until its answer: quick steps count from it, not from the older state. */
let askedRate: number | null = null;

function setRate(rate: number): Promise<AudiobookPlayerState | null> {
  askedRate = rate;
  return run(() => audiobookPlayerApi.rate(rate)).finally(() => {
    if (askedRate === rate) askedRate = null;
  });
}

const baseRate = () => askedRate ?? useAudio.getState().player?.rate ?? 1;

export const player = {
  /** Plays book `id` (from `atMs`, else where it was left), or the loaded book. */
  play: (id?: string | null, atMs?: number | null) => run(() => audiobookPlayerApi.play(id, atMs)),
  pause: () => run(() => audiobookPlayerApi.pause()),
  toggle: () => run(() => audiobookPlayerApi.toggle()),
  seek: (positionMs: number) => run(() => audiobookPlayerApi.seek(positionMs)),
  skipBack: () => run(() => audiobookPlayerApi.skip(-useAudioPrefs.getState().skipBackSec * 1000)),
  skipForward: () => run(() => audiobookPlayerApi.skip(useAudioPrefs.getState().skipForwardSec * 1000)),
  chapter: (index: number) => run(() => audiobookPlayerApi.chapter(index)),
  chapterStep: (forward: boolean) => run(() => audiobookPlayerApi.chapterStep(forward)),
  rate: (rate: number) => setRate(clampRate(rate)),
  /** One preset faster or slower. */
  stepRate: (dir: 1 | -1) => setRate(nextRate(baseRate(), dir)),
  /** One fine step (0.05) faster or slower. */
  fineStep: (dir: 1 | -1) => setRate(fineRate(baseRate(), dir)),
  sleep: (option: AudiobookSleep) => run(() => audiobookPlayerApi.sleep(option)),
  stop: () => run(() => audiobookPlayerApi.stop()),
};

/**
 * Opens the audiobooks panel (at a book, optionally scrolled to a chapter). A reused panel merges
 * these into its parameters, so every link names all three: an earlier link's book, chapter or
 * section is never applied again (book B does not open at book A's chapter 12).
 */
export function openAudiobooks(params: { bookId?: string | null; chapter?: number | null; tab?: string } = {}): void {
  openPanel('audiobooks', { bookId: null, chapter: null, tab: null, ...params, nav: Date.now() }, { reuse: true });
}

/** A bookmark at the playing place of the loaded book; the notice offers to show it. */
export async function addBookmarkHere(): Promise<void> {
  if (!inTauri()) return;
  const s = useAudio.getState();
  const id = s.player?.id;
  if (!id) {
    notify('[audiobook:not-loaded]');
    return;
  }
  const at = livePosition(s);
  try {
    await audiobooksApi.addBookmark(id, at);
    const tr = (k: string, v?: Record<string, string>) => translate(useSettings.getState().uiLang, k, v);
    useUi.getState().showNotice({
      text: tr('audio.bookmark.added', { time: formatClock(at) }),
      action: { label: tr('audio.bookmark.show'), run: () => openAudiobooks({ bookId: id, tab: 'bookmarks' }) },
    });
  } catch (e) {
    notify(e);
  }
}

/**
 * Play/pause of the menus, keys and palette: toggles the loaded book; with none, plays the book
 * played last, and with nothing played yet opens the panel to choose one.
 */
export async function playOrPause(): Promise<void> {
  if (!inTauri()) return;
  if (useAudio.getState().player?.id) {
    await player.toggle();
    return;
  }
  let books;
  try {
    books = await libraryList(0);
  } catch (e) {
    notify(e);
    return;
  }
  const last = books.find((b) => !b.missing && b.lastPlayedAt != null);
  if (last) await player.play(last.id);
  else openAudiobooks();
}

// ---- preferences of this device ------------------------------------------------------------------

export interface AudioPrefs {
  /** Seconds the back button and key go back. */
  skipBackSec: number;
  /** Seconds the forward button and key go ahead. */
  skipForwardSec: number;
  /** Import keeps the files where they are instead of copying them (not offered in the sandbox). */
  keepInPlace: boolean;
}

export const SKIP_BACK_CHOICES: readonly number[] = [5, 10, 15, 30, 45, 60];
export const SKIP_FORWARD_CHOICES: readonly number[] = [10, 15, 30, 45, 60, 90];

export const AUDIO_PREFS_DEFAULTS: AudioPrefs = {
  skipBackSec: AUDIOBOOK_SKIP_MS.back / 1000,
  skipForwardSec: AUDIOBOOK_SKIP_MS.forward / 1000,
  keepInPlace: false,
};

const PREFS_KEY = 'sozzini.audiobooks';

const pick = (v: unknown, choices: readonly number[], fallback: number) => (typeof v === 'number' && choices.includes(v) ? v : fallback);

export const useAudioPrefs = create<AudioPrefs>()(
  persist(() => ({ ...AUDIO_PREFS_DEFAULTS }), {
    name: PREFS_KEY,
    merge: (persisted, current) => {
      const p = (persisted ?? {}) as Partial<AudioPrefs>;
      return {
        ...current,
        skipBackSec: pick(p.skipBackSec, SKIP_BACK_CHOICES, current.skipBackSec),
        skipForwardSec: pick(p.skipForwardSec, SKIP_FORWARD_CHOICES, current.skipForwardSec),
        keepInPlace: typeof p.keepInPlace === 'boolean' ? p.keepInPlace : current.keepInPlace,
      };
    },
  }),
);

// Other windows change the same preferences: follow them.
if (typeof window !== 'undefined') {
  window.addEventListener('storage', (e) => {
    if (e.key === PREFS_KEY) void useAudioPrefs.persist.rehydrate();
  });
}

type PrefsPatch = Partial<AudioPrefs>;

registerUndoHandler<PrefsPatch>('audiobooks.prefs', {
  undo: (p) => {
    useAudioPrefs.setState(p);
  },
  redo: (p) => {
    useAudioPrefs.setState(p);
  },
});

/** Applies a change of the preferences and records it for undo. */
export function setAudioPrefs(patch: PrefsPatch): void {
  const before = useAudioPrefs.getState();
  const undo: PrefsPatch = {};
  const redo: PrefsPatch = {};
  for (const k of Object.keys(patch) as (keyof AudioPrefs)[]) {
    if (before[k] === patch[k]) continue;
    (undo as Record<string, unknown>)[k] = before[k];
    (redo as Record<string, unknown>)[k] = patch[k];
  }
  if (Object.keys(redo).length === 0) return;
  useAudioPrefs.setState(redo);
  recordUi({ type: 'audiobooks.prefs', labelKey: 'undo.audiobooks.prefs', scope: 'settings', undo, redo });
}
