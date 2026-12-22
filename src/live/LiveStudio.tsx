/**
 * The Live Studio window (docs/livestream/PLAN.md): checks the platform, then shows the panels of
 * `ui/` as docks around one studio store (`store.ts`). Shell only: behaviour lives in the panels,
 * the store and `broadcast.ts`; since package P panels mount through the dock list (`ui/docks.tsx`).
 */
import { useEffect, useEffectEvent, useState } from 'react';
import { useT } from '../app/i18n';
import { errorText } from '../app/userData';
import { inTauri, liveApi, type LiveSettings } from '../ipc/api';
import { restoreTurnedOff } from './broadcast';
import { createLiveStore, LiveStoreContext } from './store';
import { probeEnvironment, supportOf, type Support } from './support';
import { SessionEndedWatch } from './ui/SessionEndedWatch';
import { SessionPanel } from './ui/SessionPanel';
import './ui/SlideProperties';
import { StudioLayout } from './ui/StudioLayout';
import { VideoSources } from './ui/VideoSourcePanel';

export function LiveStudio() {
  const t = useT();
  const [settings, setSettings] = useState<LiveSettings | null>(null);
  const [support, setSupport] = useState<Support | null>(null);
  const [error, setError] = useState<string | null>(null);
  const loadFailed = useEffectEvent((e: unknown) => setError(errorText(e, t)));

  // Loaded and probed once (not again on a language switch).
  useEffect(() => {
    if (!inTauri()) return;
    void (async () => {
      try {
        // Destinations a stopped output turned off before the app went down are on again (QA1 #12).
        const s = await restoreTurnedOff(await liveApi.settings());
        setSettings(s);
        setSupport(supportOf(s.platform, await probeEnvironment()));
      } catch (e) {
        loadFailed(e);
      }
    })();
  }, []);

  if (error && !settings) return <div className="live-blocked">{t('live.error', { message: error })}</div>;
  if (!settings || !support) return <div className="live-blocked">{t('live.checking')}</div>;
  if (!support.ok) {
    const text =
      support.reason === 'features'
        ? t('live.unsupported.features', { list: support.missing.join(', ') })
        : support.reason === 'macosTooOld'
          ? t('live.unsupported.macosTooOld', { version: support.version || '?' })
          : t('live.unsupported.linux');
    return (
      <div className="live-blocked" aria-disabled="true">
        <h1>{t('live.title')}</h1>
        <p>{text}</p>
      </div>
    );
  }
  return <Studio initial={settings} />;
}

/**
 * The studio: the docks (`ui/StudioLayout.tsx`, the dock list in `ui/docks.tsx`) and what runs
 * without a dock of its own: the video players and the session's dialogs and window closing.
 */
function Studio({ initial }: { initial: LiveSettings }) {
  const [store] = useState(() => createLiveStore(initial));
  return (
    <LiveStoreContext value={store}>
      <StudioLayout />
      <VideoSources />
      <SessionPanel />
      <SessionEndedWatch />
    </LiveStoreContext>
  );
}
