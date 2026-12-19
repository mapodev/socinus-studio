/**
 * Program preview: the canvas the compositor worker draws on and the engine that owns it, one
 * engine per canvas. The engine draws the show (`compositionOf`): scene, sources and formats follow
 * every change of `store.show` on the running engine; a new frame size or rate of the displayed
 * output needs a new engine (the camera reopens at that size). Also forwards key-frame requests
 * from Rust (a destination reconnected) and shows the compositor's frame rate and frame time.
 */
import { useEffect, useEffectEvent, useRef } from 'react';
import { addTexts, useT } from '../../app/i18n';
import { listenHere, LIVE_KEYFRAME } from '../../ipc/api';
import { engineFailed } from '../broadcast';
import { LiveEngine } from '../engine';
import { compositionOf, displayVideo } from '../engine/composition';
import { liveErrorText } from '../errors';
import { listenerSet, useFail, useLive, useLiveStore, useSpeech } from '../store';
import { CanvasEditor } from './CanvasEditor';
import './PreviewPanel.css';

addTexts({
  de: { 'live.frameStats': '{fps} B/s · {ms} ms je Bild', 'live.frameStatsLabel': 'Bildrate und Rechenzeit je Bild' },
  en: { 'live.frameStats': '{fps} fps · {ms} ms per frame', 'live.frameStatsLabel': 'Frame rate and time per frame' },
  pl: { 'live.frameStats': '{fps} kl./s · {ms} ms na klatkę', 'live.frameStatsLabel': 'Liczba klatek i czas na klatkę' },
});

export function PreviewPanel() {
  const t = useT();
  const store = useLiveStore();
  const speech = useSpeech();
  const { fail } = useFail();
  const engineKey = useLive((s) => s.engineKey);
  // A string, so the engine effect re-runs only when the frame size or rate really changes.
  const frame = useLive((s) => {
    const v = displayVideo(s.show, s.settings.config.video);
    return `${v.width}x${v.height}@${v.fps}`;
  });
  const fps = useLive((s) => s.stats?.fps ?? null);
  const frameMs = useLive((s) => s.stats?.frameMs ?? null);
  const canvasWrapRef = useRef<HTMLDivElement | null>(null);

  // The canvas is made here, not in JSX: control of a canvas moves to the worker once
  // (`transferControlToOffscreen`), so a re-run of this effect (StrictMode, a new frame size off
  // air) needs a fresh element.
  // Texts the engine is made with (fixed per engine: a language switch must not restart it on air).
  const engineLabels = useEffectEvent(() => ({ program: t('live.program'), testPicture: t('live.testPicture') }));
  // Engine messages in the current language.
  const engineMessage = useEffectEvent((key: 'live.error' | 'live.encoderRecovered', m: Parameters<typeof liveErrorText>[0]) =>
    store.setState({ message: t(key, { message: liveErrorText(m, t) }) }),
  );
  useEffect(() => {
    const wrap = canvasWrapRef.current;
    if (!wrap) return;
    const labels = engineLabels();
    const { show, settings } = store.getState();
    const composition = compositionOf(show, settings.config.video);
    const video = composition.outputs[0]!.video;
    const canvas = document.createElement('canvas');
    canvas.className = 'live-canvas';
    canvas.style.aspectRatio = `${video.width} / ${video.height}`;
    canvas.setAttribute('aria-label', labels.program);
    wrap.prepend(canvas);
    const engine = new LiveEngine(
      canvas,
      { width: video.width, height: video.height, fps: video.fps },
      labels.testPicture,
      {
        stats: (stats) => store.setState({ stats }),
        error: (m) => engineMessage('live.error', m),
        recovered: (m) => engineMessage('live.encoderRecovered', m),
        failed: (m) => engineFailed(store, speech.current, m),
      },
      composition,
    );
    const unsubscribe = store.subscribe((s, prev) => {
      if (s.show !== prev.show) engine.setComposition(compositionOf(s.show, s.settings.config.video));
    });
    store.setState((s) => ({ engine, engineGen: s.engineGen + 1 }));
    return () => {
      unsubscribe();
      engine.dispose();
      if (store.getState().engine === engine) store.setState({ engine: null });
      canvas.remove();
    };
  }, [frame, engineKey, store, speech]);

  useEffect(() => {
    const listeners = listenerSet();
    void listenHere(LIVE_KEYFRAME, () => store.getState().engine?.requestKeyFrame()).then(listeners.keep, fail);
    return listeners.dispose;
  }, [store, fail]);

  return (
    <div className="live-canvas-wrap live-preview" ref={canvasWrapRef}>
      <CanvasEditor />
      {fps !== null && frameMs !== null && (
        <span className="live-preview-stats" aria-label={t('live.frameStatsLabel')}>
          {t('live.frameStats', { fps, ms: frameMs.toFixed(1) })}
        </span>
      )}
    </div>
  );
}
