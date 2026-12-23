/**
 * Program preview: the canvas the compositor worker draws on and the engine that owns it, one
 * engine per canvas. The engine draws the show (`compositionOf`): scene, sources and formats follow
 * every change of `store.show` on the running engine, and the canvas shows the format open in the
 * canvas editor (any time, also while live; a format that is off is drawn for the preview only). A
 * new frame size or rate of the primary output (the first active format) needs a new engine (the
 * camera reopens at that size). Also forwards key-frame requests from Rust (a destination
 * reconnected), reports the lag fallback of the encoders and shows the compositor's frame rate and
 * frame time.
 *
 * Studio mode (package I): the engine's canvas shows the preview scene (the canvas editor edits it)
 * and a second canvas next to it the program, with the "Transition" button between them. An output
 * the encoders stop while live turns its destinations off (`broadcast.ts` `outputHalted`).
 */
import { useEffect, useEffectEvent, useRef } from 'react';
import { ChevronsRight } from 'lucide-react';
import { addTexts, useT } from '../../app/i18n';
import { listenHere, LIVE_KEYFRAME } from '../../ipc/api';
import { engineFailed, outputHalted } from '../broadcast';
import { LiveEngine, type Degraded } from '../engine';
import { compositionOf, displayFormat, primaryVideo } from '../engine/composition';
import { liveErrorText } from '../errors';
import { studioOf } from '../scene/model';
import { fitViewport } from '../scene/transform';
import { listenerSet, useFail, useLive, useLiveStore, useSpeech, type LiveStore } from '../store';
import { transitionToProgram } from '../studio';
import { CanvasEditor, formatName } from './CanvasEditor';
import { sceneLabel } from './ScenesPanel';
import { transitionLabel } from './TransitionPanel';
import './PreviewPanel.css';

addTexts({
  de: {
    'live.frameStats': '{fps} B/s · {ms} ms je Bild',
    'live.frameStatsLabel': 'Bildrate und Rechenzeit je Bild',
    'live.degraded.reduced': 'Der Encoder kommt nicht mit: Die Ausgabe {format} läuft jetzt mit {size}. Die anderen Ausgaben laufen unverändert weiter.',
    'live.degraded.stopped': 'Der Encoder kommt nicht mit: Die Ausgabe {format} wurde angehalten und ihre Ziele ausgeschaltet. Die anderen Ausgaben laufen weiter.',
    'live.degraded.failed': 'Der Encoder der Ausgabe {format} ist erneut ausgefallen: Sie wurde angehalten und ihre Ziele ausgeschaltet. Die anderen Ausgaben laufen weiter.',
    'live.transitionStats': 'Übergang: {ms} ms je Bild (höchstens {max} ms)',
  },
  en: {
    'live.frameStats': '{fps} fps · {ms} ms per frame',
    'live.frameStatsLabel': 'Frame rate and time per frame',
    'live.degraded.reduced': 'The encoder cannot keep up: the {format} output now runs at {size}. The other outputs go on unchanged.',
    'live.degraded.stopped': 'The encoder cannot keep up: the {format} output was stopped and its destinations turned off. The other outputs go on.',
    'live.degraded.failed': 'The encoder of the {format} output failed again: the output was stopped and its destinations turned off. The other outputs go on.',
    'live.transitionStats': 'Transition: {ms} ms per frame (at most {max} ms)',
  },
  pl: {
    'live.frameStats': '{fps} kl./s · {ms} ms na klatkę',
    'live.frameStatsLabel': 'Liczba klatek i czas na klatkę',
    'live.degraded.reduced': 'Koder nie nadąża: wyjście {format} działa teraz w rozdzielczości {size}. Pozostałe wyjścia działają bez zmian.',
    'live.degraded.stopped': 'Koder nie nadąża: wyjście {format} zostało zatrzymane, a jego cele wyłączone. Pozostałe wyjścia działają dalej.',
    'live.degraded.failed': 'Koder wyjścia {format} ponownie zawiódł: wyjście zostało zatrzymane, a jego cele wyłączone. Pozostałe wyjścia działają dalej.',
    'live.transitionStats': 'Przejście: {ms} ms na klatkę (najwyżej {max} ms)',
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
  const studioOn = useLive((s) => studioOf(s.show).on);
  // The displayed format is narrower than 16:9 (9:16, 1:1).
  const tall = useLive((s) => {
    const { w, h } = displayFormat(s.show, s.editor.formatId).base;
    return w * 9 < h * 16;
  });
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
  // The lag fallback stepped in, or an output's encoder failed again: say which output and what it
  // does now; a stopped output's destinations are turned off.
  const degradedMessage = useEffectEvent((d: Degraded) => {
    const { formats } = store.getState().show;
    const f = formats.find((x) => x.id === d.format);
    const format = f ? formatName(f, formats) : d.format;
    const key = d.action === 'stopped' && d.reason === 'failed' ? 'live.degraded.failed' : `live.degraded.${d.action}`;
    store.setState({ message: t(key, { format, size: `${d.width}×${d.height}` }) });
    if (d.action === 'stopped') void outputHalted(store, speech.current, d.format, d.reason ?? 'lag');
  });
  useEffect(() => {
    const wrap = canvasWrapRef.current;
    if (!wrap) return;
    const labels = engineLabels();
    const { show, editor, take } = store.getState();
    const composition = compositionOf(show, editor.formatId, take);
    const video = primaryVideo(show);
    const canvas = document.createElement('canvas');
    canvas.className = 'live-canvas';
    // The canvas shows the displayed format; the worker sizes its pixels, this its box: the
    // format letterboxed in the wrap like the editor's overlay (`fitViewport`), centred by the
    // wrap. Explicit sizes, because WebKit does not apply `object-fit` to a canvas whose control
    // went to a worker (a 9:16 picture came out stretched over the 16:9 box).
    const shape = () => shapeCanvas(canvas, wrap, store);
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
        failed: (m, cause) => engineFailed(store, speech.current, m, cause),
        degraded: (d) => degradedMessage(d),
      },
      composition,
    );
    const unsubscribe = store.subscribe((s, prev) => {
      if (s.show === prev.show && s.editor.formatId === prev.editor.formatId && s.take === prev.take) return;
      engine.setComposition(compositionOf(s.show, s.editor.formatId, s.take));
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

  // The wrap stays the first child whatever the mode: the engine's canvas lives in it.
  return (
    <div className="live-views" data-studio={studioOn ? 'on' : 'off'} data-tall={tall || undefined}>
      <div className="live-canvas-wrap live-preview" ref={canvasWrapRef}>
        <CanvasEditor />
        {fps !== null && frameMs !== null && (
          <span className="live-preview-stats" aria-label={t('live.frameStatsLabel')}>
            {t('live.frameStats', { fps, ms: frameMs.toFixed(1) })}
          </span>
        )}
      </div>
      {studioOn ? <ProgramView /> : null}
    </div>
  );
}

/** Size of a canvas letterboxed in `wrap` for the displayed format (as the editor's overlay). */
function shapeCanvas(canvas: HTMLCanvasElement, wrap: HTMLElement, store: LiveStore): void {
  const s = store.getState();
  const base = displayFormat(s.show, s.editor.formatId).base;
  const vp = fitViewport(base, { w: wrap.clientWidth, h: wrap.clientHeight });
  canvas.style.width = `${Math.floor(base.w * vp.scale)}px`;
  canvas.style.height = `${Math.floor(base.h * vp.scale)}px`;
}

/**
 * Studio mode: the "Transition" button, the program canvas (a second canvas of the engine, made
 * anew for every engine) and the captions of both views.
 */
function ProgramView() {
  const t = useT();
  const store = useLiveStore();
  const engine = useLive((s) => s.engine);
  const show = useLive((s) => s.show);
  const live = useLive((s) => s.phase === 'live');
  const running = useLive((s) => s.outgoing !== null);
  const transitionStats = useLive((s) => s.stats?.transition ?? null);
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const studio = studioOf(show);
  const preview = show.scenes.find((s) => s.id === studio.previewSceneId);
  const program = show.scenes.find((s) => s.id === show.programSceneId);
  const kind = transitionLabel(studio.transition, t);
  const programLabel = useEffectEvent(() => t('live.studio.program'));

  useEffect(() => {
    const wrap = wrapRef.current;
    if (!wrap || !engine || engine.closed) return;
    const canvas = document.createElement('canvas');
    canvas.className = 'live-canvas';
    canvas.setAttribute('aria-label', programLabel());
    const shape = () => shapeCanvas(canvas, wrap, store);
    shape();
    const resized = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(shape);
    resized?.observe(wrap);
    const unsubscribe = store.subscribe((s, prev) => {
      if (s.show.formats !== prev.show.formats || s.editor.formatId !== prev.editor.formatId) shape();
    });
    wrap.prepend(canvas);
    engine.setProgramView(canvas);
    return () => {
      unsubscribe();
      resized?.disconnect();
      if (!engine.closed) engine.setProgramView(null);
      canvas.remove();
    };
  }, [engine, store]);

  return (
    <>
      <div className="live-views-take">
        <button
          type="button"
          className="live-take"
          disabled={!preview || preview.id === show.programSceneId}
          title={t('live.studio.transitionTitle', { kind })}
          onClick={() => transitionToProgram(store)}
          data-running={running ? 'true' : undefined}
        >
          <ChevronsRight size={20} aria-hidden="true" />
          <span>{t('live.studio.transition')}</span>
        </button>
        <span className="live-views-kind">{kind}</span>
        {transitionStats ? (
          <span className="live-views-kind" title={t('live.transitionStats', { ms: transitionStats.frameMs.toFixed(1), max: transitionStats.frameMsMax.toFixed(1) })}>
            {transitionStats.frameMs.toFixed(1)} ms
          </span>
        ) : null}
      </div>
      <div className="live-canvas-wrap live-program" ref={wrapRef} />
      <p className="live-views-cap live-views-cap-preview">
        <span>{t('live.studio.preview')}</span> {preview ? sceneLabel(preview, show, t) : ''}
      </p>
      <p className="live-views-cap live-views-cap-program" data-live={live ? 'true' : undefined}>
        <span>{live ? t('live.scenes.onAir') : t('live.studio.program')}</span> {program ? sceneLabel(program, show, t) : ''}
      </p>
    </>
  );
}
