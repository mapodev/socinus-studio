/** Go live / Stop. Going live needs a destination with a server and a stored key. */
import { useT } from '../../app/i18n';
import { endBroadcast, goLive } from '../broadcast';
import { useLive, useLiveStore, useSpeech } from '../store';

export function GoLivePanel() {
  const t = useT();
  const store = useLiveStore();
  const speech = useSpeech();
  const phase = useLive((s) => s.phase);
  const canGoLive = useLive((s) => {
    const dest = s.settings.config.destinations[0];
    return s.phase === 'off' && !!dest && dest.server !== '' && s.settings.keys.includes(dest.id);
  });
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
