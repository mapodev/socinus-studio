/**
 * Session log of a broadcast (A4) and the window's close request: run-sheet cues become time marks
 * while on air; after Stop the outputs dialog of the saved session opens; closing the window while
 * on air asks first, hands the last encoded seconds to Rust and saves the session; quitting the
 * app hands them over too. Unmounted while on air (a render error replaced the
 * studio), nothing feeds or confirms the stream any more, so it ends here and the window can close.
 */
import { useEffect, useRef } from 'react';
import { confirmStep } from '../../app/confirm';
import { listenHere, liveApi, liveRecordApi, LIVE_CLOSE_REQUESTED, LIVE_QUIT_REQUESTED, LIVE_RUN_CUE, type LiveRunCue } from '../../ipc/api';
import { SessionDialog } from '../../panels/preachinglog/SessionDialog';
import { finishSession, flushForExit } from '../broadcast';
import { listenerSet, useFail, useLive, useLiveStore, useSpeech } from '../store';

export function SessionPanel() {
  const store = useLiveStore();
  const speech = useSpeech();
  const { fail } = useFail();
  const session = useLive((s) => s.session);

  // Closing the window while on air: Rust held the close and asks through this event.
  const asking = useRef(false);
  useEffect(() => {
    // `chosen`: the user already chose to end the session (a program update restarts the app).
    const closeRequested = async (chosen: boolean) => {
      // Answered at once, before asking: a page that does not answer is closed by Rust as hung.
      void liveApi.closeAck().catch(() => undefined);
      if (asking.current && !chosen) return;
      asking.current = true;
      try {
        const { t } = speech.current;
        // Recording off air (package K): closing stops the recording (its files are closed).
        const recordingOnly = store.getState().phase === 'recording';
        if (chosen || (await confirmStep(t(recordingOnly ? 'live.record.closeConfirm' : 'live.closeConfirm'), t('live.closeConfirmOk')))) {
          // The last encoded seconds reach the stream and the file before Rust stops the session.
          await flushForExit(store);
          // The window goes away: the session is saved without its dialog (the preaching log has it).
          await finishSession(store, speech.current, false);
          await liveApi.close();
        }
      } catch (e) {
        fail(e);
      } finally {
        asking.current = false;
      }
    };
    const listeners = listenerSet();
    // Run sheet cues (FEATURES A5): one time mark each while on air (the recorder exists only then).
    void listenHere<LiveRunCue>(LIVE_RUN_CUE, (e) => {
      // '' while the run clock is not started (the cue only moves "Follow the sermon", package S4).
      if (typeof e.payload?.label === 'string' && e.payload.label) store.getState().recorder?.mark(Date.now(), { label: e.payload.label });
    }).then(listeners.keep, fail);
    void listenHere<boolean | null>(LIVE_CLOSE_REQUESTED, (e) => void closeRequested(e.payload === true)).then(listeners.keep, fail);
    // The app quits while a session runs: Rust holds the exit until the last batches are handed over.
    void listenHere(LIVE_QUIT_REQUESTED, () => {
      void flushForExit(store)
        .then(() => liveApi.quitReady())
        .catch(() => undefined);
    }).then(listeners.keep, fail);
    return listeners.dispose;
  }, [store, speech, fail]);

  // Unmounted while on air: nothing feeds or confirms the stream any more, so it ends here.
  useEffect(
    () => () => {
      if (store.getState().phase !== 'off') void liveApi.stop().catch(() => undefined);
      // A recording ends too: its files are closed and the session with it.
      if (store.getState().recording) void liveRecordApi.stop().catch(() => undefined);
    },
    [store],
  );

  return session ? <SessionDialog key={session.id} entry={session} onClose={() => store.setState({ session: null })} /> : null;
}
