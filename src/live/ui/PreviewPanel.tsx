/**
 * Program preview: the canvas the compositor worker draws on and the engine that owns it, one
 * engine per canvas. Also forwards key-frame requests from Rust (a destination reconnected).
 */
import { useEffect, useEffectEvent, useMemo, useRef } from 'react';
import { useT } from '../../app/i18n';
import { listenHere, LIVE_KEYFRAME } from '../../ipc/api';
import { engineFailed } from '../broadcast';
import { videoSettings } from '../encode';
import { LiveEngine } from '../engine';
import { liveErrorText } from '../errors';
import { listenerSet, useFail, useLive, useLiveStore, useSpeech } from '../store';

export function PreviewPanel() {
  const t = useT();
  const store = useLiveStore();
  const speech = useSpeech();
  const { fail } = useFail();
  const preset = useLive((s) => s.settings.config.video);
  const engineKey = useLive((s) => s.engineKey);
  const video = useMemo(() => videoSettings(preset), [preset]);
  const canvasWrapRef = useRef<HTMLDivElement | null>(null);

  // The canvas is made here, not in JSX: control of a canvas moves to the worker once
  // (`transferControlToOffscreen`), so a re-run of this effect (StrictMode, a new quality preset
  // off air) needs a fresh element.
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
    const canvas = document.createElement('canvas');
    canvas.className = 'live-canvas';
    canvas.setAttribute('aria-label', labels.program);
    wrap.appendChild(canvas);
    const engine = new LiveEngine(canvas, video, labels.testPicture, {
      stats: (stats) => store.setState({ stats }),
      error: (m) => engineMessage('live.error', m),
      recovered: (m) => engineMessage('live.encoderRecovered', m),
      failed: (m) => engineFailed(store, speech.current, m),
    });
    store.setState((s) => ({ engine, engineGen: s.engineGen + 1 }));
    return () => {
      engine.dispose();
      if (store.getState().engine === engine) store.setState({ engine: null });
      canvas.remove();
    };
  }, [video, engineKey, store, speech]);

  useEffect(() => {
    const listeners = listenerSet();
    void listenHere(LIVE_KEYFRAME, () => store.getState().engine?.requestKeyFrame()).then(listeners.keep, fail);
    return listeners.dispose;
  }, [store, fail]);

  return <div className="live-canvas-wrap" ref={canvasWrapRef} />;
}
