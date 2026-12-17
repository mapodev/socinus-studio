/**
 * The Live Studio window (W3, docs/livestream/PLAN.md §9): one fixed scene — camera full frame and
 * a verse lower third — with microphone, one destination (key in the keychain), Go live / Stop and
 * a health line. Verses come from the verse box or from "Show on stream" in a workspace window.
 */
import { useCallback, useEffect, useEffectEvent, useMemo, useRef, useState } from 'react';
import { useT } from '../app/i18n';
import { errorText } from '../app/userData';
import { liveErrorText, mediaErrorText, type MediaDevice } from './errors';
import { confirmPart, confirmStep } from '../app/confirm';
import { useSettings } from '../app/store';
import {
  api,
  inTauri,
  listenHere,
  liveApi,
  LIVE_CLOSE_REQUESTED,
  LIVE_CUE,
  LIVE_RUN_CUE,
  LIVE_KEYFRAME,
  LIVE_QUIZ,
  type LiveConfig,
  type LiveCue,
  type LiveRunCue,
  type LiveDestination,
  type LivePreset,
  type LiveSessionStatus,
  type LiveSettings,
  type LiveVideoPreset,
  type VersionInfo,
} from '../ipc/api';
import { parsePassages } from '../panels/slides/deck';
import { refLang } from '../panels/slides/build';
import { AUDIO, videoSettings, type VideoSettings } from './encode';
import { LiveEngine, PUSH_BACKLOG_WARN } from './engine';
import type { EngineStats } from './engine/protocol';
import { probeEnvironment, supportOf, type Support } from './support';
import { cuePages, loadPages, lowerThirdOf, quizCardOf, type LivePage } from './verses';
import type { LowerThird } from './overlay';
import { preachingApi, type PreachingEntry } from '../ipc/api';
import { dateLabel } from '../panels/preachinglog/chapters';
import { SessionRecorder, spanOf, spansOf } from '../panels/preachinglog/recorder';
import { RepeatHint } from '../panels/preachinglog/RepeatHint';
import { SessionDialog } from '../panels/preachinglog/SessionDialog';

type Phase = 'off' | 'starting' | 'live' | 'stopping';
type Probe = { kind: 'ok'; label: string; w: number; h: number } | { kind: 'failed'; error: string } | { kind: 'timeout' } | { kind: 'missing' } | { kind: 'running' };

/** Device choice: `null` = off, `''` = system default, otherwise a device id. */
type DeviceChoice = string | null;

const PROBE_TIMEOUT_MS = 20_000;
const QUALITY_PRESETS: LiveVideoPreset[] = ['720p30', '1080p30'];

/** "720p · 30 fps · 4,5 Mbit/s" with the bitrate in the UI language's number format. */
function qualityLabel(v: VideoSettings, lang: string, t: (key: string, vars?: Record<string, string | number>) => string): string {
  const mbps = new Intl.NumberFormat(lang, { maximumFractionDigits: 1 }).format(v.kbps / 1000);
  return t('live.qualityOption', { size: `${v.height}p`, fps: v.fps, mbps });
}

function clock(seconds: number): string {
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = seconds % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${h > 0 ? `${h}:` : ''}${pad(m)}:${pad(s)}`;
}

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
  const t = useT();
  const uiLang = useSettings((s) => s.uiLang);
  const [settings, setSettings] = useState(initial);
  const config = settings.config;
  const dest: LiveDestination | undefined = config.destinations[0];
  const preset = config.video;
  const video = useMemo(() => videoSettings(preset), [preset]);

  const canvasWrapRef = useRef<HTMLDivElement | null>(null);
  const engineRef = useRef<LiveEngine | null>(null);
  /** Bumped when an engine is ready. The engine effects wait for it (0 = none announced yet), so a
   * new engine gets its camera, microphone and lower third once, not again on the announcing render. */
  const [engineGen, setEngineGen] = useState(0);
  /** Bumped to replace an engine that was closed (worker died, or disposed after a stop timeout). */
  const [engineKey, setEngineKey] = useState(0);
  const [stats, setStats] = useState<EngineStats | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  const [cameras, setCameras] = useState<MediaDeviceInfo[]>([]);
  const [mics, setMics] = useState<MediaDeviceInfo[]>([]);
  const [camera, setCamera] = useState<DeviceChoice>('');
  const [mic, setMic] = useState<DeviceChoice>('');
  const [mirror, setMirror] = useState(true);
  const [fallback, setFallback] = useState(false);

  const [editions, setEditions] = useState<VersionInfo[]>([]);
  const [edition, setEdition] = useState<string>('');
  const [passage, setPassage] = useState('');
  const [pages, setPages] = useState<LivePage[]>([]);
  const [page, setPage] = useState(0);
  const [shown, setShown] = useState(false);

  const [keyInput, setKeyInput] = useState('');
  /** Result of the last key action, announced in the key's status line. */
  const [keyNote, setKeyNote] = useState<string | null>(null);
  /** Bumped when a save moved a key out of the URL: the server field starts again from the saved URL. */
  const [savedRev, setSavedRev] = useState(0);
  const [phase, setPhase] = useState<Phase>('off');
  const [status, setStatus] = useState<LiveSessionStatus | null>(null);
  const [probe, setProbe] = useState<Probe | null>(null);
  /** Session log while on air (A4): every verse put on the lower third, with its time. */
  const recorderRef = useRef<SessionRecorder | null>(null);
  /** The saved session whose outputs dialog is open (after Stop). */
  const [session, setSession] = useState<PreachingEntry | null>(null);

  const fail = useCallback((e: unknown) => setMessage(liveErrorText(e, t)), [t]);
  const deviceFail = useCallback((e: unknown, device: MediaDevice) => setMessage(mediaErrorText(e, device, t)), [t]);
  // Device, edition and lower-third effects report through these refs: a new `fail` (language
  // change) must never restart the camera, the microphone or the edition fetch.
  const failRef = useRef(fail);
  failRef.current = fail;
  const deviceFailRef = useRef(deviceFail);
  deviceFailRef.current = deviceFail;
  const phaseRef = useRef<Phase>('off');
  phaseRef.current = phase;
  /** Bumped by every cue and passage load: a slower, older one never overwrites a newer one. */
  const versesSeq = useRef(0);

  /**
   * Saves the session log of the broadcast that just ended in the preaching log (nothing for a short
   * test or when no verse was shown); with `show`, its outputs dialog opens.
   */
  const finishSession = useCallback(
    async (show: boolean) => {
      const recorder = recorderRef.current;
      recorderRef.current = null;
      const input = recorder?.finish(Date.now(), 'stream', t('preaching.streamTitle', { date: dateLabel(recorder.startedAt, uiLang) }));
      if (!input) return;
      try {
        const entry = await preachingApi.save(input);
        if (show) setSession(entry);
      } catch (e) {
        setMessage(errorText(e, t));
      }
    },
    [t, uiLang],
  );

  /**
   * Ends the broadcast: the encoder stops (bounded, `WORKER_REPLY_MS`) and Rust stops publishing
   * whatever the encoder did. `why` (already translated) wins over errors of the stop itself. A
   * closed engine is replaced afterwards, so the preview comes back.
   */
  const endBroadcast = useCallback(
    async (why: string | null) => {
      phaseRef.current = 'stopping';
      setPhase('stopping');
      const engine = engineRef.current;
      let problem: unknown = null;
      try {
        await engine?.stopEncoding();
      } catch (e) {
        problem = e;
      } finally {
        try {
          await liveApi.stop();
        } catch (e) {
          problem ??= e;
        }
      }
      setStatus(null);
      phaseRef.current = 'off';
      setPhase('off');
      if (why) setMessage(why);
      else if (problem) fail(problem);
      if (engine?.closed) setEngineKey((k) => k + 1);
      await finishSession(true);
    },
    [fail, finishSession],
  );
  const endBroadcastRef = useRef(endBroadcast);
  endBroadcastRef.current = endBroadcast;

  // The engine cannot go on (encoders gave up, worker died, pushes refused): stop the stream
  // (Rust side too) and say why.
  const engineFailed = useCallback(
    (m: string) => {
      const why = t('live.broadcastEnded', { message: liveErrorText(m, t) });
      if (phaseRef.current !== 'live' && phaseRef.current !== 'starting') return setMessage(why);
      void endBroadcast(why);
    },
    [t, endBroadcast],
  );
  const engineFailedRef = useRef(engineFailed);
  engineFailedRef.current = engineFailed;

  // Engine: one per canvas. The canvas is made here, not in JSX: control of a canvas moves to the
  // worker once (`transferControlToOffscreen`), so a re-run of this effect (StrictMode, a new
  // quality preset off air) needs a fresh element.
  // Texts the engine is made with (fixed per engine: a language switch must not restart it on air).
  const engineLabels = useEffectEvent(() => ({ program: t('live.program'), testPicture: t('live.testPicture') }));
  // Engine messages in the current language.
  const engineMessage = useEffectEvent((key: 'live.error' | 'live.encoderRecovered', m: Parameters<typeof liveErrorText>[0]) =>
    setMessage(t(key, { message: liveErrorText(m, t) })),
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
      stats: setStats,
      error: (m) => engineMessage('live.error', m),
      recovered: (m) => engineMessage('live.encoderRecovered', m),
      failed: (m) => engineFailedRef.current(m),
    });
    engineRef.current = engine;
    setEngineGen((g) => g + 1);
    return () => {
      engine.dispose();
      if (engineRef.current === engine) engineRef.current = null;
      canvas.remove();
    };
  }, [video, engineKey]);

  const refreshDevices = useCallback(async () => {
    const devices = await navigator.mediaDevices.enumerateDevices();
    setCameras(devices.filter((d) => d.kind === 'videoinput'));
    setMics(devices.filter((d) => d.kind === 'audioinput'));
  }, []);

  useEffect(() => {
    const refresh = () => void refreshDevices().catch((e: unknown) => failRef.current(e));
    refresh();
    navigator.mediaDevices.addEventListener('devicechange', refresh);
    return () => navigator.mediaDevices.removeEventListener('devicechange', refresh);
  }, [refreshDevices]);

  useEffect(() => {
    const engine = engineRef.current;
    if (!engine || engineGen === 0) return;
    engine
      .setCamera(camera)
      .then(refreshDevices)
      .catch((e: unknown) => deviceFailRef.current(e, 'camera'));
  }, [camera, engineGen, refreshDevices]);

  useEffect(() => {
    if (engineGen > 0) engineRef.current?.setMirror(mirror);
  }, [mirror, engineGen]);

  useEffect(() => {
    if (phase !== 'off' || engineGen === 0) return;
    engineRef.current
      ?.setMicrophone(mic)
      .then(refreshDevices)
      .catch((e: unknown) => deviceFailRef.current(e, 'microphone'));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the microphone (and with it the sample rate) changes only off air; going off air must not re-apply it
  }, [mic, engineGen, refreshDevices]);

  useEffect(() => {
    setFallback(camera !== null && stats !== null && !stats.trackInWorker && stats.fps > 0);
  }, [stats, camera]);

  // Editions for the verse box (every Bible edition is free to show).
  useEffect(() => {
    api
      .listVersions()
      .then((v) => {
        setEditions(v);
        const preferred = useSettings.getState().defaultVersion;
        setEdition((cur) => cur || (v.some((e) => e.code === preferred) ? preferred : (v[0]?.code ?? '')));
      })
      .catch((e: unknown) => failRef.current(e));
  }, []);

  // Lower third follows page and visibility.
  const current = pages[page] ?? null;
  // A running Bible quiz ("show on stream" in its presenter) takes the lower third while it sends.
  const [quizCard, setQuizCard] = useState<LowerThird | null>(null);
  const onAir = useMemo(() => quizCard ?? (shown && current ? lowerThirdOf(current) : null), [quizCard, shown, current]);
  useEffect(() => {
    if (engineGen === 0) return;
    engineRef.current?.setLowerThird(onAir).catch((e: unknown) => failRef.current(e));
  }, [onAir, engineGen]);

  // Session log: a verse on the lower third while live is one time mark (the parts of a long
  // verse are one mark; the recorder drops repeats).
  useEffect(() => {
    if (phase !== 'live' || !shown || !current) return;
    const range = spanOf(current.canonIds);
    recorderRef.current?.mark(Date.now(), range ? { range } : { label: current.reference });
  }, [phase, shown, current]);
  // The passages loaded in the verse box, for the duplicate-passage hint.
  const loadedSpans = useMemo(() => spansOf(pages.flatMap((p) => p.canonIds)), [pages]);

  const showCue = useCallback(
    async (cue: LiveCue) => {
      const seq = ++versesSeq.current;
      const result = await cuePages(cue, editions.length > 0 ? editions : await api.listVersions());
      if (seq !== versesSeq.current) return;
      if (!result) return setMessage(t('live.editionMissing', { code: cue.version }));
      if (result.pages.length === 0) return setMessage(t('live.noVerses'));
      setMessage(null);
      setEdition(result.edition.code);
      setPages(result.pages);
      setPage(0);
      setShown(true);
    },
    [editions, t],
  );

  // Listeners are registered once; the handlers read the latest callbacks through refs.
  const showCueRef = useRef(showCue);
  showCueRef.current = showCue;

  useEffect(() => {
    let disposed = false;
    const offs: (() => void)[] = [];
    const keep = (off: () => void) => (disposed ? off() : offs.push(off));
    void listenHere<LiveCue>(LIVE_CUE, (e) => void showCueRef.current(e.payload).catch(failRef.current)).then(keep, failRef.current);
    void listenHere(LIVE_KEYFRAME, () => engineRef.current?.requestKeyFrame()).then(keep, failRef.current);
    // Run sheet cues (FEATURES A5): one time mark each while on air (the recorder exists only then).
    void listenHere<LiveRunCue>(LIVE_RUN_CUE, (e) => {
      if (typeof e.payload?.label === 'string') recorderRef.current?.mark(Date.now(), { label: e.payload.label });
    }).then(keep, failRef.current);
    // The quiz sends its card again every few seconds: keep the same object while it is unchanged.
    void listenHere<unknown>(LIVE_QUIZ, (e) => {
      const card = quizCardOf(e.payload);
      setQuizCard((prev) => (prev && card && prev.reference === card.reference && prev.text === card.text && prev.edition === card.edition ? prev : card));
    }).then(keep, failRef.current);
    void listenHere(LIVE_CLOSE_REQUESTED, () => void closeRequestedRef.current()).then(keep, failRef.current);
    void liveApi
      .takeCue()
      .then((cue) => (cue && !disposed ? showCueRef.current(cue) : undefined))
      .catch(failRef.current);
    return () => {
      disposed = true;
      offs.forEach((off) => off());
      // Unmounted while on air (a render error replaced the studio): nothing feeds or confirms the
      // stream any more, so it ends here and the window can close again.
      if (phaseRef.current !== 'off') void liveApi.stop().catch(() => undefined);
    };
  }, []);

  // Health while live. When every destination has given up (refused key, no connection for
  // 10 min), the broadcast ends and their error stays visible.
  const onStatus = (s: LiveSessionStatus | null) => {
    setStatus(s);
    const dests = s?.destinations ?? [];
    if (phaseRef.current !== 'live' || dests.length === 0 || !dests.every((d) => d.state === 'stopped')) return;
    const error = dests.find((d) => d.error)?.error;
    void endBroadcast(t('live.broadcastEnded', { message: error ? liveErrorText(error, t) : t('live.state.stopped') }));
  };
  const onStatusRef = useRef(onStatus);
  onStatusRef.current = onStatus;
  useEffect(() => {
    if (phase !== 'live') return;
    const timer = window.setInterval(
      () =>
        void liveApi
          .status()
          .then((s) => onStatusRef.current(s))
          .catch((e: unknown) => failRef.current(e)),
      1000,
    );
    return () => clearInterval(timer);
  }, [phase]);

  // Closing the window while on air: Rust held the close and asks through this event.
  const asking = useRef(false);
  const closeRequested = async () => {
    if (asking.current) return;
    asking.current = true;
    try {
      if (await confirmStep(t('live.closeConfirm'), t('live.closeConfirmOk'))) {
        // The window goes away: the session is saved without its dialog (the preaching log has it).
        await finishSession(false);
        await liveApi.close();
      }
    } catch (e) {
      fail(e);
    } finally {
      asking.current = false;
    }
  };
  const closeRequestedRef = useRef(closeRequested);
  closeRequestedRef.current = closeRequested;

  const loadPassage = async () => {
    const ed = editions.find((v) => v.code === edition);
    if (!ed) return setMessage(t('live.editionMissing', { code: edition }));
    const ranges = parsePassages(passage, refLang(ed), uiLang);
    if (ranges.length === 0) return setMessage(t('live.badPassage'));
    const seq = ++versesSeq.current;
    try {
      const loaded = await loadPages(ranges, ed);
      if (seq !== versesSeq.current) return;
      if (loaded.length === 0) return setMessage(t('live.noVerses'));
      setMessage(null);
      setPages(loaded);
      setPage(0);
      setShown(true);
    } catch (e) {
      fail(e);
    }
  };

  const saveConfig = async (next: LiveConfig) => {
    try {
      const saved = await liveApi.setSettings(next);
      setSettings(saved);
      if (saved.movedKeys.length > 0) {
        // The saved URL may equal the one before; restart the field so the pasted key disappears.
        setSavedRev((r) => r + 1);
        setKeyNote(null);
        setMessage(t('live.keyMovedFromUrl'));
      }
    } catch (e) {
      fail(e);
    }
  };

  const updateDest = (patch: Partial<LiveDestination>) => {
    if (!dest) return;
    void saveConfig({ ...config, destinations: [{ ...dest, ...patch }, ...config.destinations.slice(1)] });
  };

  const choosePreset = (p: LivePreset) => {
    const server = settings.presets.find((x) => x.preset === p)?.server ?? '';
    const name = t(`live.preset.${p}`);
    updateDest({ preset: p, server: server || (dest?.preset === p ? dest.server : ''), name });
  };

  const saveKey = async () => {
    if (!dest || !keyInput.trim()) return;
    try {
      await liveApi.keySet(dest.id, keyInput);
      setKeyInput('');
      setKeyNote(null);
      setSettings(await liveApi.settings());
    } catch (e) {
      fail(e);
    }
  };

  const removeKey = async () => {
    if (!dest) return;
    // The key cannot be shown again: removing it means pasting it from the platform once more.
    if (!(await confirmStep(t('live.keyRemoveConfirm', { name: confirmPart(dest.name) }), t('live.keyRemoveOk')))) return;
    try {
      await liveApi.keyDelete(dest.id);
      setKeyNote(t('live.keyRemoved'));
      setSettings(await liveApi.settings());
    } catch (e) {
      fail(e);
    }
  };

  const goLive = async () => {
    const engine = engineRef.current;
    if (!engine || !dest) return;
    phaseRef.current = 'starting';
    setPhase('starting');
    setMessage(null);
    try {
      await liveApi.start({
        outputs: [{ format: 'landscape', width: video.width, height: video.height, fps: video.fps, videoKbps: video.kbps }],
        audioKbps: AUDIO.kbps,
        sampleRate: engine.sampleRate,
        channels: AUDIO.channels,
        destinations: [dest.id],
      });
    } catch (e) {
      fail(e);
      setPhase('off');
      return;
    }
    try {
      await engine.startEncoding(video);
    } catch (e) {
      // The session runs but nothing would feed it: end it before saying why.
      await liveApi.stop().catch(() => undefined);
      setMessage(t('live.encoderFailed', { message: liveErrorText(e, t) }));
      phaseRef.current = 'off';
      setPhase('off');
      if (engine.closed) setEngineKey((k) => k + 1);
      return;
    }
    // A failure reported while starting has already turned the phase back.
    if (phaseRef.current === 'starting') {
      recorderRef.current = new SessionRecorder(Date.now());
      setSession(null);
      setPhase('live');
    }
  };

  // getDisplayMedia probe (W0): must run inside the click handler (user gesture).
  const probeScreen = () => {
    const md = navigator.mediaDevices as MediaDevices & { getDisplayMedia?: MediaDevices['getDisplayMedia'] };
    if (typeof md.getDisplayMedia !== 'function') return setProbe({ kind: 'missing' });
    setProbe({ kind: 'running' });
    let settled = false;
    const timer = window.setTimeout(() => {
      if (!settled) setProbe({ kind: 'timeout' });
    }, PROBE_TIMEOUT_MS);
    md.getDisplayMedia({ video: true, audio: false })
      .then((stream) => {
        settled = true;
        clearTimeout(timer);
        const track = stream.getVideoTracks()[0];
        const s = track?.getSettings();
        setProbe({ kind: 'ok', label: track?.label ?? '', w: s?.width ?? 0, h: s?.height ?? 0 });
        stream.getTracks().forEach((x) => x.stop());
      })
      .catch((e: unknown) => {
        settled = true;
        clearTimeout(timer);
        setProbe({ kind: 'failed', error: mediaErrorText(e, 'screen', t) });
      });
  };

  const hasKey = dest ? settings.keys.includes(dest.id) : false;
  const offAir = phase === 'off';
  const canGoLive = offAir && !!dest && dest.server !== '' && hasKey;
  const destStatus = status?.destinations[0];
  const engine = engineRef.current;
  const backlog = engine?.backlog ?? 0;

  return (
    <div className="live-studio">
      <main className="live-main">
        <div className="live-onair" data-live={phase === 'live'}>
          <span role="status">{phase === 'live' ? t('live.onAir') : t('live.offAir')}</span>
          {phase === 'live' && <span> {clock(status?.uptimeS ?? 0)}</span>}
        </div>
        <div className="live-canvas-wrap" ref={canvasWrapRef} />
        <div className="live-health">
          {stats && (
            <span>
              {t('live.health', {
                fps: stats.fps,
                kbps: destStatus?.kbps ?? status?.inputKbps ?? 0,
                dropped: (stats.dropped ?? 0) + (destStatus?.dropped ?? 0),
                queue: destStatus?.queueMs ?? 0,
              })}
            </span>
          )}
          <span className="live-health-alerts" role="status">
            {destStatus && (
              <span className={`live-state live-state-${destStatus.state}`}>
                {dest?.name}: {t(`live.state.${destStatus.state}`)}
                {destStatus.error ? ` · ${liveErrorText(destStatus.error, t)}` : ''}
              </span>
            )}
            {backlog > PUSH_BACKLOG_WARN && <span className="live-warn">{t('live.backlog', { n: backlog })}</span>}
            {engine && engine.droppedBatches > 0 && phase === 'live' && (
              <span className="live-warn">{t(engine.droppingBacklog ? 'live.backlogDropping' : 'live.backlogDropped', { n: engine.droppedBatches })}</span>
            )}
            {engine && engine.pushErrors > 0 && phase === 'live' && <span className="live-warn">{t('live.pushErrors', { n: engine.pushErrors })}</span>}
          </span>
        </div>
        {message && (
          <p className="live-message" role="alert">
            {message}
          </p>
        )}
      </main>

      <aside className="live-side">
        <section className="live-section">
          <h2>{t('live.sources')}</h2>
          <label className="live-field">
            <span>{t('live.camera')}</span>
            <select value={camera ?? 'off'} onChange={(e) => setCamera(e.target.value === 'off' ? null : e.target.value)}>
              <option value="off">{t('live.cameraOff')}</option>
              <option value="">{t('live.cameraDefault')}</option>
              {cameras.filter((c) => c.deviceId).map((c) => (
                <option key={c.deviceId} value={c.deviceId}>
                  {c.label || c.deviceId.slice(0, 8)}
                </option>
              ))}
            </select>
          </label>
          <label className="live-check">
            <input type="checkbox" checked={mirror} onChange={(e) => setMirror(e.target.checked)} />
            <span>{t('live.mirror')}</span>
          </label>
          {fallback && <p className="live-note">{t('live.cameraFallback')}</p>}
          <label className="live-field">
            <span>{t('live.microphone')}</span>
            <select value={mic ?? 'off'} disabled={!offAir} onChange={(e) => setMic(e.target.value === 'off' ? null : e.target.value)}>
              <option value="off">{t('live.micOff')}</option>
              <option value="">{t('live.micDefault')}</option>
              {mics.filter((m) => m.deviceId).map((m) => (
                <option key={m.deviceId} value={m.deviceId}>
                  {m.label || m.deviceId.slice(0, 8)}
                </option>
              ))}
            </select>
          </label>
          <div className="live-meter" aria-hidden="true">
            <div className="live-meter-bar" style={{ width: `${Math.max(0, Math.min(100, ((stats?.levelDb ?? -60) + 60) * (100 / 60)))}%` }} />
          </div>
          <p className="live-note">{stats && Number.isFinite(stats.levelDb) ? t('live.level', { db: stats.levelDb.toFixed(0) }) : t('live.levelSilent')}</p>
        </section>

        <section className="live-section">
          <h2>{t('live.verse')}</h2>
          <label className="live-field">
            <span>{t('live.edition')}</span>
            <select value={edition} onChange={(e) => setEdition(e.target.value)}>
              {editions.map((v) => (
                <option key={v.code} value={v.code}>
                  {v.module && v.short ? v.short : v.title}
                </option>
              ))}
            </select>
          </label>
          <form
            className="live-row"
            onSubmit={(e) => {
              e.preventDefault();
              void loadPassage();
            }}
          >
            <input value={passage} onChange={(e) => setPassage(e.target.value)} placeholder={t('live.passagePlaceholder')} aria-label={t('live.verse')} />
            <button type="submit">{t('live.load')}</button>
          </form>
          {quizCard && (
            <div className="live-verse-preview live-quiz-card" role="status">
              <strong>{t('live.quizOnAir')}</strong> <span className="live-note">{quizCard.reference}</span>
            </div>
          )}
          {current && (
            <div className="live-verse-preview">
              <strong>{current.reference}</strong> <span className="live-note">{current.edition}</span>
              <p>{current.text}</p>
            </div>
          )}
          <RepeatHint ranges={loadedSpans} />
          <div className="live-row">
            <button type="button" disabled={page <= 0} onClick={() => setPage((p) => Math.max(0, p - 1))}>
              {t('live.prev')}
            </button>
            <span className="live-note">{pages.length > 0 ? t('live.page', { n: page + 1, count: pages.length }) : ''}</span>
            <button type="button" disabled={page >= pages.length - 1} onClick={() => setPage((p) => Math.min(pages.length - 1, p + 1))}>
              {t('live.next')}
            </button>
            <button type="button" className="live-primary-soft" disabled={!current} onClick={() => setShown((s) => !s)}>
              {shown ? t('live.hide') : t('live.show')}
            </button>
          </div>
        </section>

        {dest && (
          <section className="live-section">
            <h2>{t('live.destination')}</h2>
            <label className="live-field">
              <span>{t('live.preset')}</span>
              <select value={dest.preset} disabled={!offAir} onChange={(e) => choosePreset(e.target.value as LivePreset)}>
                {settings.presets.map((p) => (
                  <option key={p.preset} value={p.preset}>
                    {t(`live.preset.${p.preset}`)}
                  </option>
                ))}
              </select>
            </label>
            {dest.preset === 'youtube' && <p className="live-note">{t('live.youtubeHint')}</p>}
            {dest.preset === 'tiktok' && <p className="live-note live-warn">{t('live.tiktokHint')}</p>}
            <label className="live-field">
              <span>{t('live.server')}</span>
              <ServerInput key={savedRev} value={dest.server} label={t('live.server')} placeholder={t('live.serverPlaceholder')} disabled={!offAir} onCommit={(server) => updateDest({ server })} />
            </label>
            {dest.server.toLowerCase().startsWith('rtmp://') && <p className="live-note live-warn">{t('live.plainRtmp')}</p>}
            <label className="live-field">
              <span>{t('live.key')}</span>
              <input type="password" autoComplete="off" value={keyInput} disabled={!offAir} placeholder={t('live.keyPlaceholder')} onChange={(e) => setKeyInput(e.target.value)} />
            </label>
            <div className="live-row">
              <button type="button" disabled={!offAir || !keyInput.trim()} onClick={() => void saveKey()}>
                {t('live.keySave')}
              </button>
              <button type="button" disabled={!offAir || !hasKey} onClick={() => void removeKey()}>
                {t('live.keyRemove')}
              </button>
            </div>
            <p className="live-note" role="status">
              {keyNote ?? (hasKey ? t('live.keyStored') : t('live.keyMissing'))}
            </p>
            <label className="live-field">
              <span>{t('live.quality')}</span>
              <select value={preset} disabled={!offAir} onChange={(e) => void saveConfig({ ...config, video: e.target.value as LiveVideoPreset })}>
                {QUALITY_PRESETS.map((p) => (
                  <option key={p} value={p}>
                    {qualityLabel(videoSettings(p), uiLang, t)}
                  </option>
                ))}
              </select>
            </label>
          </section>
        )}

        <section className="live-section live-go">
          {phase === 'live' || phase === 'stopping' ? (
            <button type="button" className="live-stop" disabled={phase === 'stopping'} onClick={() => void endBroadcast(null)}>
              {phase === 'stopping' ? t('live.stopping') : t('live.stop')}
            </button>
          ) : (
            <button type="button" className="live-go-button" disabled={!canGoLive} onClick={() => void goLive()}>
              {phase === 'starting' ? t('live.starting') : t('live.goLive')}
            </button>
          )}
        </section>

        <section className="live-section">
          <button type="button" onClick={probeScreen} disabled={probe?.kind === 'running'}>
            {t('live.screenProbe')}
          </button>
          <p className="live-note">{t('live.screenProbeHint')}</p>
          {probe && probe.kind !== 'running' && (
            <p className="live-note" role="status">
              {probe.kind === 'ok'
                ? t('live.screenProbe.ok', { label: probe.label, w: probe.w, h: probe.h })
                : probe.kind === 'failed'
                  ? t('live.screenProbe.failed', { error: probe.error })
                  : probe.kind === 'timeout'
                    ? t('live.screenProbe.timeout')
                    : t('live.screenProbe.missing')}
            </p>
          )}
        </section>
      </aside>
      {session && <SessionDialog key={session.id} entry={session} onClose={() => setSession(null)} />}
    </div>
  );
}

/** Server URL field that saves on blur or Enter (not on every keystroke). */
function ServerInput({ value, label, placeholder, disabled, onCommit }: { value: string; label: string; placeholder: string; disabled: boolean; onCommit: (v: string) => void }) {
  const [text, setText] = useState(value);
  useEffect(() => setText(value), [value]);
  const commit = () => {
    if (text.trim() !== value) onCommit(text.trim());
  };
  return (
    <input
      value={text}
      disabled={disabled}
      spellCheck={false}
      aria-label={label}
      placeholder={placeholder}
      onChange={(e) => setText(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === 'Enter') commit();
      }}
    />
  );
}
