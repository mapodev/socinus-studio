/**
 * Program preview: the canvas the compositor worker draws on and the engine that owns it, one
 * engine per canvas. The engine draws the show (`compositionOf`): scene, sources and formats follow
 * every change of `store.show` on the running engine, and the canvas shows the format open in the
 * canvas editor (any time, also while live; a format that is off is drawn for the preview only). A
 * new frame size or rate of the primary output (the first active format) needs a new engine (the
 * camera reopens at that size). Also forwards key-frame requests from Rust (a destination
 * reconnected), reports the lag fallback of the encoders and shows the compositor's frame rate and
 * frame time.
 */
import { useEffect, useEffectEvent, useRef } from 'react';
import { addTexts, useT } from '../../app/i18n';
import { listenHere, LIVE_KEYFRAME } from '../../ipc/api';
import { engineFailed } from '../broadcast';
import { LiveEngine, type Degraded } from '../engine';
import { compositionOf, displayFormat, primaryVideo } from '../engine/composition';
import { liveErrorText } from '../errors';
import { fitViewport } from '../scene/transform';
import { listenerSet, useFail, useLive, useLiveStore, useSpeech } from '../store';
import { CanvasEditor, formatName } from './CanvasEditor';
import './PreviewPanel.css';

addTexts({
  de: {
    'live.frameStats': '{fps} B/s · {ms} ms je Bild',
    'live.frameStatsLabel': 'Bildrate und Rechenzeit je Bild',
    'live.degraded.reduced': 'Der Encoder kommt nicht mit: Die Ausgabe {format} läuft jetzt mit {size}. Die anderen Ausgaben laufen unverändert weiter.',
    'live.degraded.stopped': 'Der Encoder kommt nicht mit: Die Ausgabe {format} wurde angehalten, ihre Ziele bekommen kein Bild mehr. Die anderen Ausgaben laufen weiter.',
  },
  en: {
    'live.frameStats': '{fps} fps · {ms} ms per frame',
    'live.frameStatsLabel': 'Frame rate and time per frame',
    'live.degraded.reduced': 'The encoder cannot keep up: the {format} output now runs at {size}. The other outputs go on unchanged.',
    'live.degraded.stopped': 'The encoder cannot keep up: the {format} output was stopped; its destinations get no picture any more. The other outputs go on.',
  },
  pl: {
    'live.frameStats': '{fps} kl./s · {ms} ms na klatkę',
    'live.frameStatsLabel': 'Liczba klatek i czas na klatkę',
    'live.degraded.reduced': 'Koder nie nadąża: wyjście {format} działa teraz w rozdzielczości {size}. Pozostałe wyjścia działają bez zmian.',
    'live.degraded.stopped': 'Koder nie nadąża: wyjście {format} zostało zatrzymane, jego cele nie dostają już obrazu. Pozostałe wyjścia działają dalej.',
  },
});

export function PreviewPanel() {
  const t = useT();
  const store = useLiveStore();
  const speech = useSpeech();
  const { fail } = useFail();
  const engineKey = useLive((s) => s.engineKey);
  // A string, so the engine effect re-runs only when the primary frame size or rate really changes.
  const frame = useLive((s) => {
    const v = primaryVideo(s.show);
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
  // The lag fallback stepped in: say which output and what it does now.
  const degradedMessage = useEffectEvent((d: Degraded) => {
    const { formats } = store.getState().show;
    const f = formats.find((x) => x.id === d.format);
    const format = f ? formatName(f, formats) : d.format;
    store.setState({ message: t(`live.degraded.${d.action}`, { format, size: `${d.width}×${d.height}` }) });
  });
  useEffect(() => {
    const wrap = canvasWrapRef.current;
    if (!wrap) return;
    const labels = engineLabels();
    const { show, editor } = store.getState();
    const composition = compositionOf(show, editor.formatId);
    const video = primaryVideo(show);
    const canvas = document.createElement('canvas');
    canvas.className = 'live-canvas';
    // The canvas shows the displayed format; the worker sizes its pixels, this its box: the
    // format letterboxed in the wrap like the editor's overlay (`fitViewport`), centred by the
    // wrap. Explicit sizes, because WebKit does not apply `object-fit` to a canvas whose control
    // went to a worker (a 9:16 picture came out stretched over the 16:9 box).
    const shape = () => {
      const s = store.getState();
      const base = displayFormat(s.show, s.editor.formatId).base;
      const vp = fitViewport(base, { w: wrap.clientWidth, h: wrap.clientHeight });
      canvas.style.width = `${Math.floor(base.w * vp.scale)}px`;
      canvas.style.height = `${Math.floor(base.h * vp.scale)}px`;
    };
    shape();
    const resized = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(shape);
    resized?.observe(wrap);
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
        degraded: (d) => degradedMessage(d),
      },
      composition,
    );
    const unsubscribe = store.subscribe((s, prev) => {
      if (s.show === prev.show && s.editor.formatId === prev.editor.formatId) return;
      engine.setComposition(compositionOf(s.show, s.editor.formatId));
      shape();
    });
    store.setState((s) => ({ engine, engineGen: s.engineGen + 1 }));
    return () => {
      unsubscribe();
      resized?.disconnect();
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
