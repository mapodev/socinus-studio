/**
 * The Live Studio window (docs/livestream/PLAN.md): checks the platform, then lays out the panels
 * of `ui/` around one studio store (`store.ts`). Shell only: behaviour lives in the panels, the
 * store and `broadcast.ts` (1.0.0 plan: later packages add panels, not code here).
 */
import { useEffect, useEffectEvent, useState } from 'react';
import { useT } from '../app/i18n';
import { errorText } from '../app/userData';
import { inTauri, liveApi, type LiveSettings } from '../ipc/api';
import { createLiveStore, LiveStoreContext } from './store';
import { probeEnvironment, supportOf, type Support } from './support';
import { EditorToolbar } from './ui/CanvasEditor';
import { DestinationPanel } from './ui/DestinationPanel';
import { DevicesPanel } from './ui/DevicesPanel';
import { FiltersPanel } from './ui/FiltersPanel';
import { FormatsPanel } from './ui/FormatsPanel';
import { GoLivePanel } from './ui/GoLivePanel';
import { HotkeysPanel } from './ui/HotkeysPanel';
import { LayersPanel } from './ui/LayersPanel';
import { LibraryPanel } from './ui/LibraryPanel';
import { MixerPanel } from './ui/MixerPanel';
import { PreviewPanel } from './ui/PreviewPanel';
import { RecordPanel } from './ui/RecordPanel';
import { ScenesPanel } from './ui/ScenesPanel';
import { ScreenProbePanel } from './ui/ScreenProbePanel';
import { SessionPanel } from './ui/SessionPanel';
import { SourcesPanel } from './ui/SourcesPanel';
import { HealthLine, MessageLine, OnAirBadge } from './ui/StatusPanel';
import { TemplatesPanel } from './ui/TemplatesPanel';
import { HaltedOutputs, TransitionPanel } from './ui/TransitionPanel';
import { VersePanel } from './ui/VersePanel';
import { ContentPanel } from './ui/ContentPanel';
import './ui/SlideProperties';
import { PresenterPanel } from './ui/PresenterPanel';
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
        const s = await liveApi.settings();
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

function Studio({ initial }: { initial: LiveSettings }) {
  const [store] = useState(() => createLiveStore(initial));
  return (
    <LiveStoreContext value={store}>
      <div className="live-studio">
        <main className="live-main">
          <OnAirBadge />
          <EditorToolbar />
          <PreviewPanel />
          <HealthLine />
          <MessageLine />
          <HaltedOutputs />
          <div className="live-dock">
            <ScenesPanel />
            <TransitionPanel />
            <LayersPanel />
            <SourcesPanel />
            <FiltersPanel />
            <VideoSources />
            <MixerPanel />
          </div>
        </main>
        <aside className="live-side">
          <DevicesPanel />
          <VersePanel />
          <ContentPanel />
          <PresenterPanel />
          <FormatsPanel />
          <DestinationPanel />
          <GoLivePanel />
          <RecordPanel />
          <LibraryPanel />
          <TemplatesPanel />
          <HotkeysPanel />
          <ScreenProbePanel />
        </aside>
        <SessionPanel />
      </div>
    </LiveStoreContext>
  );
}
