/**
 * One audio owner across all windows (ADR 0011 point 7, plan 1.0.0 AB3). Read-aloud and the
 * audiobook player never talk at the same time:
 *
 * - When the player starts, Rust sends `audio-owner` ("audiobook") to every workspace window. Each
 *   window's bridge then claims the speech slot of `src/app/speech/engine.ts` (`claimSpeech`),
 *   which stops a read-aloud of that window, and holds it while the book plays.
 * - Read-aloud that starts in any window claims the slot in turn; `claimSpeech` stops the bridge,
 *   and the bridge pauses the player (`audiobook_pause`).
 * - When the player pauses or stops on its own, the bridge gives the slot back (`releaseSpeech`), so
 *   a later read-aloud does not pause a player that is not playing.
 *
 * The speech engine is not changed: the bridge is an ordinary `SpeechOwner`.
 */
import { claimSpeech, releaseSpeech, type SpeechOwner } from '../speech/engine';
import { audiobookPlayerApi, inTauri, listenAudioOwner, listenAudiobookState, type AudiobookPlayerStatus } from '../../ipc/api';

/** The player plays (as far as this window knows). */
let playing = false;
/** The bridge holds the speech slot of this window. */
let held = false;

/** This window's stand-in for the audiobook player in `claimSpeech`. */
export const audiobookOwner: SpeechOwner = {
  stop() {
    held = false;
    if (!playing) return;
    // Paused at once: a state event of the still-playing player must not look like a new start.
    playing = false;
    void audiobookPlayerApi.pause().catch(() => undefined);
  },
};

function claim(): void {
  playing = true;
  held = true;
  claimSpeech(audiobookOwner);
}

/** Follows the player's status: a player that stopped gives the slot back. */
export function onPlayerStatus(status: AudiobookPlayerStatus): void {
  playing = status === 'playing';
  if (!playing && held) {
    held = false;
    releaseSpeech(audiobookOwner);
  }
}

/** The player started somewhere (the `audio-owner` event). */
export function onAudioOwner(owner: string): void {
  if (owner === 'audiobook') claim();
}

/** Starts the bridge of this window; returns its stop. */
export function startAudioOwner(): () => void {
  if (!inTauri()) return () => undefined;
  let alive = true;
  const offs = [listenAudioOwner(onAudioOwner), listenAudiobookState((s) => onPlayerStatus(s.status))];
  // A window opened while a book plays takes part at once.
  void audiobookPlayerApi
    .state()
    .then((s) => {
      if (alive && s.status === 'playing') claim();
    })
    .catch(() => undefined);
  return () => {
    alive = false;
    for (const off of offs) void off.then((f) => f()).catch(() => undefined);
    if (held) {
      held = false;
      releaseSpeech(audiobookOwner);
    }
    playing = false;
  };
}
