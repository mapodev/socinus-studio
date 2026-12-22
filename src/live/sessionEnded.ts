/**
 * The session ended without the Live Studio (`live::watchdog`, docs/livestream/STUDIO.md "Session
 * end without the Live window"): its page reloaded, or it sent no frames for 10 s, and Rust stopped
 * stream and recording. Texts and the subscription shared by the Live Studio
 * (`ui/SessionEndedWatch.tsx`) and the workspace windows (`app/liveEnded.ts`); no engine code here,
 * so the workspace bundle stays free of it.
 */
import { addTexts } from '../app/i18n';
import { inTauri, onLiveSessionEnded, type LiveEndReason } from '../ipc/api';

addTexts({
  de: {
    'live.sessionEnded.reload': 'Sendung beendet: Das Live-Studio wurde neu geladen. Eine laufende Aufnahme wurde abgeschlossen.',
    'live.sessionEnded.noFrames': 'Sendung beendet: Das Live-Studio hat keine Bilder mehr geliefert. Eine laufende Aufnahme wurde abgeschlossen.',
  },
  en: {
    'live.sessionEnded.reload': 'Broadcast ended: the Live Studio was reloaded. A running recording was closed.',
    'live.sessionEnded.noFrames': 'Broadcast ended: the Live Studio stopped delivering frames. A running recording was closed.',
  },
  pl: {
    'live.sessionEnded.reload': 'Transmisja zakończona: Studio na żywo zostało ponownie załadowane. Trwające nagranie zostało zamknięte.',
    'live.sessionEnded.noFrames': 'Transmisja zakończona: Studio na żywo przestało dostarczać obraz. Trwające nagranie zostało zamknięte.',
  },
});

/** Text key of an end reason. */
export function sessionEndedKey(reason: LiveEndReason): string {
  return reason === 'reload' ? 'live.sessionEnded.reload' : 'live.sessionEnded.noFrames';
}

/** Calls `cb` for every session end reported from now on; returns the unsubscribe function. */
export function watchSessionEnded(cb: (reason: LiveEndReason) => void): () => void {
  if (!inTauri()) return () => undefined;
  let off: (() => void) | null = null;
  let stopped = false;
  void onLiveSessionEnded((e) => cb(e.reason))
    .then((f) => {
      if (stopped) f();
      else off = f;
    })
    .catch(() => undefined);
  return () => {
    stopped = true;
    off?.();
  };
}
