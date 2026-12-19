/** Go live / Stop. Going live needs an enabled destination with a server, a stored key and its format on air. */
import { useT } from '../../app/i18n';
import { endBroadcast, goLive, readyDestinations } from '../broadcast';
import { useLive, useLiveStore, useSpeech } from '../store';

export function GoLivePanel() {
  const t = useT();
  const store = useLiveStore();
  const speech = useSpeech();
  const phase = useLive((s) => s.phase);
  const canGoLive = useLive((s) => s.phase === 'off' && readyDestinations(s).length > 0);
  return (
    <section className="live-section live-go">
      {phase === 'live' || phase === 'stopping' ? (
        <button type="button" className="live-stop" disabled={phase === 'stopping'} onClick={() => void endBroadcast(store, speech.current, null)}>
          {phase === 'stopping' ? t('live.stopping') : t('live.stop')}
        </button>
      ) : (
        <button type="button" className="live-go-button" disabled={!canGoLive} onClick={() => void goLive(store, speech.current)}>
          {phase === 'starting' ? t('live.starting') : t('live.goLive')}
        </button>
      )}
    </section>
  );
}
