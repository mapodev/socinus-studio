/**
 * Live Studio: says on the message line why the session ended without this page
 * (`../sessionEnded.ts`, `live::watchdog`). After a reload the reason waited in Rust (the page missed
 * the event while it loaded); a page still on air or recording when the event comes (it sent no
 * frames for 10 s) ends its broadcast the usual way — Rust stopped stream and recording already.
 */
import { useEffect } from 'react';
import { inTauri, takeLiveSessionEnded, type LiveEndReason } from '../../ipc/api';
import { endBroadcast, endRecordingOnly } from '../broadcast';
import { sessionEndedKey, watchSessionEnded } from '../sessionEnded';
import { useLiveStore, useSpeech } from '../store';

export function SessionEndedWatch(): null {
  const store = useLiveStore();
  const speech = useSpeech();
  useEffect(() => {
    if (!inTauri()) return;
    const show = (reason: LiveEndReason) => {
      const text = speech.current.t(sessionEndedKey(reason));
      const phase = store.getState().phase;
      if (phase === 'live') void endBroadcast(store, speech.current, text, true);
      else if (phase === 'recording') void endRecordingOnly(store, speech.current, text);
      else store.setState({ message: text });
    };
    void takeLiveSessionEnded()
      .then((e) => e && show(e.reason))
      .catch(() => undefined);
    return watchSessionEnded((reason) => {
      // Taken here, so a later reload does not report it again.
      void takeLiveSessionEnded().catch(() => undefined);
      show(reason);
    });
  }, [store, speech]);
  return null;
}
