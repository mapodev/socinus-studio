/**
 * Video sources in the Live Studio (1.0.0 package F): the "Video" entry of the "Add source" menu,
 * the properties of a video source (file, play/pause/restart, loop, restart on air, in and out
 * points, end, fit, sound) and `VideoSources`, which runs the players of the studio window
 * (`sources/video.ts`). Registered through package D's extension points at module load.
 */
import { ArrowLeftToLine, ArrowRightToLine, Film, Pause, Play, RotateCcw, X } from 'lucide-react';
import { useEffect, useId, useState, useSyncExternalStore, type ReactNode } from 'react';
import { addTexts, useT } from '../../app/i18n';
import { liveApi, type LiveMediaItem } from '../../ipc/api';
import { liveErrorText } from '../errors';
import { loadMedia } from '../persist';
import { editedFormat, setItemLayout } from '../scene/edit';
import { layoutFor, MAX_VIDEO_S, newId, type SceneItem, type Source, type VideoEnd, type VideoSource } from '../scene/model';
import type { FitMode } from '../scene/transform';
import { nextName } from '../sources/add';
import { gifSupported, isPlayable, startVideoSources, videoAudioRouted, subscribeVideoAudio, webmTooLarge, type VideoSources, type VideoStatus } from '../sources/video';
import { useLive, useLiveStore, useSpeech, type LiveStore } from '../store';
import { editScenes } from './CanvasEditor';
import { provideSourceKind, provideSourceProperties, type PropertiesProps } from './SourcesPanel';
import './VideoSourcePanel.css';

addTexts({
  de: {
    'live.video.file': 'Datei',
    'live.video.noFile': 'Keine Datei gewählt.',
    'live.video.missing': 'Die Datei ist nicht mehr in der Medienbibliothek.',
    'live.video.files': 'Videos der Medienbibliothek',
    'live.video.filesGif': 'Videos und GIFs der Medienbibliothek',
    'live.video.noFiles': 'Noch keine Videos in der Medienbibliothek.',
    'live.video.import': 'Videos importieren …',
    'live.video.importing': 'Wird importiert …',
    'live.video.importFailed': 'Nicht übernommen: {names} (Format oder Größe, siehe Medien).',
    'live.video.pick': '{name} wählen',
    'live.video.play': 'Abspielen',
    'live.video.pause': 'Anhalten',
    'live.video.restart': 'Von vorn',
    'live.video.state.none': 'Keine Datei',
    'live.video.state.waiting': 'Läuft, sobald die Szene auf Sendung ist',
    'live.video.state.loading': 'Wird geladen …',
    'live.video.state.playing': 'Läuft',
    'live.video.state.paused': 'Angehalten',
    'live.video.state.ended': 'Zu Ende',
    'live.video.state.error': 'Kann nicht abgespielt werden',
    'live.video.offAir': 'Nicht auf Sendung: angehalten, bis die Szene auf Sendung geht.',
    'live.video.loop': 'Wiederholen',
    'live.video.restartOnAir': 'Von vorn, wenn die Szene auf Sendung geht',
    'live.video.in': 'Anfang (s)',
    'live.video.out': 'Ende (s)',
    'live.video.toEnd': 'bis zum Schluss',
    'live.video.setIn': 'Anfang auf die aktuelle Stelle setzen',
    'live.video.setOut': 'Ende auf die aktuelle Stelle setzen',
    'live.video.clearOut': 'Bis zum Schluss abspielen',
    'live.video.end': 'Am Ende',
    'live.video.end.hold': 'Letztes Bild stehen lassen',
    'live.video.end.hide': 'Ausblenden',
    'live.video.sound': 'Ton',
    'live.video.mute': 'Stumm',
    'live.video.volume': 'Lautstärke (%)',
    'live.video.noMixer': 'Der Ton von Videos geht noch nicht auf Sendung; das kommt mit dem Audiomischer. Bis dahin laufen Videos stumm.',
    'live.video.gifNote': 'GIFs laufen ganz; Anfang und Ende gelten für Videos.',
    'live.video.webmLarge': 'WebM-Dateien über 256 MB kann das Live-Studio nicht abspielen. Bitte in MP4 (H.264) umwandeln.',
  },
  en: {
    'live.video.file': 'File',
    'live.video.noFile': 'No file chosen.',
    'live.video.missing': 'The file is no longer in the media library.',
    'live.video.files': 'Videos of the media library',
    'live.video.filesGif': 'Videos and GIFs of the media library',
    'live.video.noFiles': 'No videos in the media library yet.',
    'live.video.import': 'Import videos …',
    'live.video.importing': 'Importing …',
    'live.video.importFailed': 'Not added: {names} (format or size, see Media).',
    'live.video.pick': 'Choose {name}',
    'live.video.play': 'Play',
    'live.video.pause': 'Pause',
    'live.video.restart': 'Restart',
    'live.video.state.none': 'No file',
    'live.video.state.waiting': 'Plays once its scene is on air',
    'live.video.state.loading': 'Loading …',
    'live.video.state.playing': 'Playing',
    'live.video.state.paused': 'Paused',
    'live.video.state.ended': 'Ended',
    'live.video.state.error': 'Cannot be played',
    'live.video.offAir': 'Not on air: paused until its scene goes on air.',
    'live.video.loop': 'Loop',
    'live.video.restartOnAir': 'Restart when its scene goes on air',
    'live.video.in': 'Start (s)',
    'live.video.out': 'End (s)',
    'live.video.toEnd': 'to the end',
    'live.video.setIn': 'Set the start to the current position',
    'live.video.setOut': 'Set the end to the current position',
    'live.video.clearOut': 'Play to the end',
    'live.video.end': 'At the end',
    'live.video.end.hold': 'Hold the last frame',
    'live.video.end.hide': 'Hide',
    'live.video.sound': 'Sound',
    'live.video.mute': 'Mute',
    'live.video.volume': 'Volume (%)',
    'live.video.noMixer': 'The sound of videos does not go on air yet; that comes with the audio mixer. Until then videos play silently.',
    'live.video.gifNote': 'GIFs play whole; start and end apply to videos.',
    'live.video.webmLarge': 'The Live Studio cannot play WebM files over 256 MB. Please convert them to MP4 (H.264).',
  },
  pl: {
    'live.video.file': 'Plik',
    'live.video.noFile': 'Nie wybrano pliku.',
    'live.video.missing': 'Pliku nie ma już w bibliotece mediów.',
    'live.video.files': 'Filmy z biblioteki mediów',
    'live.video.filesGif': 'Filmy i GIF-y z biblioteki mediów',
    'live.video.noFiles': 'Brak filmów w bibliotece mediów.',
    'live.video.import': 'Importuj filmy …',
    'live.video.importing': 'Importowanie …',
    'live.video.importFailed': 'Nie dodano: {names} (format lub rozmiar, zob. Pliki multimedialne).',
    'live.video.pick': 'Wybierz {name}',
    'live.video.play': 'Odtwórz',
    'live.video.pause': 'Wstrzymaj',
    'live.video.restart': 'Od początku',
    'live.video.state.none': 'Brak pliku',
    'live.video.state.waiting': 'Ruszy, gdy scena będzie na antenie',
    'live.video.state.loading': 'Wczytywanie …',
    'live.video.state.playing': 'Odtwarzanie',
    'live.video.state.paused': 'Wstrzymano',
    'live.video.state.ended': 'Koniec',
    'live.video.state.error': 'Nie można odtworzyć',
    'live.video.offAir': 'Poza anteną: wstrzymane, aż scena trafi na antenę.',
    'live.video.loop': 'Powtarzaj',
    'live.video.restartOnAir': 'Od początku, gdy scena trafia na antenę',
    'live.video.in': 'Początek (s)',
    'live.video.out': 'Koniec (s)',
    'live.video.toEnd': 'do końca',
    'live.video.setIn': 'Ustaw początek na bieżące miejsce',
    'live.video.setOut': 'Ustaw koniec na bieżące miejsce',
    'live.video.clearOut': 'Odtwarzaj do końca',
    'live.video.end': 'Na końcu',
    'live.video.end.hold': 'Zostaw ostatnią klatkę',
    'live.video.end.hide': 'Ukryj',
    'live.video.sound': 'Dźwięk',
    'live.video.mute': 'Wycisz',
    'live.video.volume': 'Głośność (%)',
    'live.video.noMixer': 'Dźwięk filmów nie trafia jeszcze na antenę; pojawi się wraz z mikserem audio. Do tego czasu filmy grają bez dźwięku.',
    'live.video.gifNote': 'GIF-y grają w całości; początek i koniec dotyczą filmów.',
    'live.video.webmLarge': 'Studio na żywo nie odtwarza plików WebM większych niż 256 MB. Przekonwertuj je do MP4 (H.264).',
  },
});

type T = (key: string, vars?: Record<string, string | number>) => string;

/** A new video source with its defaults. */
export function newVideoSource(id: string, name: string): VideoSource {
  return { id, kind: 'video', name, mediaId: null, loop: true, restart: true, inS: 0, outS: null, end: 'hold', muted: false, volume: 1 };
}

provideSourceKind('video', (show, t) => newVideoSource(newId(), nextName(show, 'video', t('live.kind.video'))));

// ---------------------------------------------------------------------------------------------
// The runner of the window, shared with the property view (rendered by the sources panel).

let runner: VideoSources | null = null;
const runnerListeners = new Set<() => void>();
const setRunner = (r: VideoSources | null) => {
  runner = r;
  for (const l of runnerListeners) l();
};

/** Runs the video sources of the studio window; mounted once by the studio shell, renders nothing. */
export function VideoSources() {
  const store = useLiveStore();
  const speech = useSpeech();
  useEffect(() => {
    const r = startVideoSources(store, (e, source, media) => {
      const sp = speech.current;
      const name = media?.name || source.name || sp.t('live.kind.video');
      store.setState({ message: sp.t('live.sources.failed', { name, message: liveErrorText(e, sp.t) }) });
    });
    setRunner(r);
    return () => {
      setRunner(null);
      r.dispose();
    };
  }, [store, speech]);
  return null;
}

const NO_STATUS: VideoStatus = { state: 'none', onAir: false, wanted: true, time: 0, duration: NaN };

function subscribeStatus(listener: () => void): () => void {
  runnerListeners.add(listener);
  let off = runner?.subscribe(listener) ?? null;
  const swap = () => {
    off?.();
    off = runner?.subscribe(listener) ?? null;
  };
  runnerListeners.add(swap);
  return () => {
    runnerListeners.delete(listener);
    runnerListeners.delete(swap);
    off?.();
  };
}

/** Status of a source's player, refreshed while it plays. */
function useVideoStatus(sourceId: string): VideoStatus {
  const [cache] = useState(() => ({ key: '', value: NO_STATUS }));
  return useSyncExternalStore(subscribeStatus, () => {
    const s = runner?.status(sourceId) ?? NO_STATUS;
    // A stable snapshot while nothing visible changed (time in tenths).
    const key = `${s.state}|${s.onAir}|${s.wanted}|${Math.round(s.time * 10)}|${s.duration}`;
    if (key !== cache.key) {
      cache.key = key;
      cache.value = s;
    }
    return cache.value;
  });
}

// ---------------------------------------------------------------------------------------------
// Edits.

function patchVideo(store: LiveStore, id: string, patch: Partial<Omit<VideoSource, 'id' | 'kind'>>): void {
  editScenes(store, (show) => {
    const i = show.sources.findIndex((s) => s.id === id);
    if (i < 0 || show.sources[i]!.kind !== 'video') return show;
    const sources: Source[] = show.sources.slice();
    sources[i] = { ...(sources[i] as VideoSource), ...patch };
    return { ...show, sources };
  });
}

/** `m:ss` (or `h:mm:ss`) with tenths; '–' when unknown. */
export function clock(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '–';
  const tenths = Math.floor(seconds * 10) % 10;
  const s = Math.floor(seconds);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = String(s % 60).padStart(2, '0');
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${ss}.${tenths}` : `${m}:${ss}.${tenths}`;
}

const round3 = (v: number) => Math.round(v * 1000) / 1000;

// ---------------------------------------------------------------------------------------------
// Building blocks (the sources panel keeps its own private; same classes, same look).

function Row({ label, children, htmlFor }: { label: string; children: ReactNode; htmlFor?: string }) {
  return (
    <div className="live-prop">
      {htmlFor ? <label htmlFor={htmlFor}>{label}</label> : <span>{label}</span>}
      <div className="live-prop-control">{children}</div>
    </div>
  );
}

/** A seconds field: commits valid values while typing, clamps on leaving; '' commits `null` when `empty` is allowed. */
function SecondsField({ id, value, max, label, empty, onCommit }: { id?: string; value: number | null; max: number; label: string; empty?: string; onCommit: (v: number | null) => void }) {
  const [draft, setDraft] = useState<string | null>(null);
  const commit = (text: string, clampIt: boolean) => {
    if (text.trim() === '') {
      if (empty !== undefined && clampIt) onCommit(null);
      return;
    }
    const v = Number(text.replace(',', '.'));
    if (!Number.isFinite(v)) return;
    if (v >= 0 && v <= max) onCommit(round3(v));
    else if (clampIt) onCommit(round3(Math.min(max, Math.max(0, v))));
  };
  return (
    <input
      id={id}
      type="number"
      inputMode="decimal"
      aria-label={label}
      placeholder={empty}
      min={0}
      max={max}
      step={0.1}
      value={draft ?? (value === null ? '' : String(round3(value)))}
      onChange={(e) => {
        setDraft(e.target.value);
        commit(e.target.value, false);
      }}
      onBlur={(e) => {
        commit(e.target.value, true);
        setDraft(null);
      }}
      onKeyDown={(e) => {
        if (e.key === 'Enter') {
          commit(e.currentTarget.value, true);
          setDraft(null);
        }
      }}
    />
  );
}

function FitRow({ item, sceneId }: { item: SceneItem; sceneId: string }) {
  const t = useT();
  const store = useLiveStore();
  const show = useLive((s) => s.show);
  const editor = useLive((s) => s.editor);
  const format = editedFormat(show, editor);
  const layout = layoutFor(item, format, show.formats);
  const set = (fit: FitMode) => editScenes(store, (x) => setItemLayout(x, sceneId, item.id, format.id, { ...layout, fit }));
  return (
    <Row label={t('live.sources.fit')}>
      <span className="live-segments" role="group" aria-label={t('live.sources.fit')}>
        {(['fit', 'fill', 'stretch'] as const).map((fit) => (
          <button key={fit} type="button" aria-pressed={layout.fit === fit} disabled={item.locked} onClick={() => set(fit)}>
            {t(`live.sources.fit.${fit}`)}
          </button>
        ))}
      </span>
    </Row>
  );
}

/** Videos (and GIFs where they animate) of the media library, and an import button. */
function VideoPicker({ chosen, onPick, t }: { chosen: string | null; onPick: (id: string) => void; t: T }) {
  const store = useLiveStore();
  const media = useLive((s) => s.media);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const id = useId();
  const gif = gifSupported();
  const files = (media?.items ?? []).filter((m) => isPlayable(m, gif));

  const importVideos = async () => {
    setBusy(true);
    setNote(null);
    try {
      const r = await liveApi.mediaImport('video');
      if (r.failed.length > 0) setNote(t('live.video.importFailed', { names: r.failed.map((f) => f.name).join(', ') }));
      await loadMedia(store);
      const first = [...r.added, ...r.existing].find((m) => isPlayable(m, gif));
      if (first) onPick(first.id);
    } catch (e) {
      setNote(liveErrorText(e, t));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="live-sources-picker">
      <span className="live-sources-caption" id={`${id}-caption`}>
        {gif ? t('live.video.filesGif') : t('live.video.files')}
      </span>
      {files.length === 0 && media ? <p className="live-note">{t('live.video.noFiles')}</p> : null}
      {files.length > 0 ? (
        <ul className="live-video-files" aria-labelledby={`${id}-caption`}>
          {files.map((m) => (
            <li key={m.id}>
              <FileButton item={m} pressed={m.id === chosen} label={t('live.video.pick', { name: m.name || m.id.slice(0, 12) })} onClick={() => onPick(m.id)} />
            </li>
          ))}
        </ul>
      ) : null}
      <button type="button" className="live-sources-wide" disabled={busy} onClick={() => void importVideos()}>
        {busy ? t('live.video.importing') : t('live.video.import')}
      </button>
      {note ? (
        <p className="live-note" role="status">
          {note}
        </p>
      ) : null}
    </div>
  );
}

function FileButton({ item, pressed, label, onClick }: { item: LiveMediaItem; pressed: boolean; label: string; onClick: () => void }) {
  return (
    <button type="button" className="live-video-file" aria-pressed={pressed} aria-label={label} title={label} onClick={onClick}>
      <Film size={14} aria-hidden="true" />
      <span className="live-video-file-name">{item.name || item.id.slice(0, 12)}</span>
      <span className="live-video-file-meta">
        {item.durationMs !== null ? clock(item.durationMs / 1000) : item.format.toUpperCase()}
        {item.width && item.height ? ` · ${item.width}×${item.height}` : ''}
      </span>
    </button>
  );
}

// ---------------------------------------------------------------------------------------------
// The property view.

function VideoProperties({ source, item, sceneId }: PropertiesProps<VideoSource>) {
  const t = useT();
  const store = useLiveStore();
  const id = useId();
  const media = useLive((s) => s.media);
  const status = useVideoStatus(source.id);
  const routed = useSyncExternalStore(subscribeVideoAudio, videoAudioRouted);
  const picked = media?.items.find((m) => m.id === source.mediaId) ?? null;
  const isGif = picked?.kind === 'image';
  const patch = (p: Partial<VideoSource>) => patchVideo(store, source.id, p);
  const command = (cmd: 'play' | 'pause' | 'restart') => runner?.command(source.id, cmd);
  // The button shows the wish (a paused source off air still plays when its scene comes on air).
  const playing = status.wanted && status.state !== 'ended' && status.state !== 'error' && status.state !== 'none';
  const canControl = status.state !== 'none';
  const known = Number.isFinite(status.duration) && status.duration > 0;
  const max = known ? status.duration : MAX_VIDEO_S;
  const setIn = (inS: number) => patch({ inS, outS: source.outS !== null && source.outS <= inS ? null : source.outS });

  return (
    <>
      <Row label={t('live.video.file')}>
        <span className="live-sources-value">{source.mediaId === null ? t('live.video.noFile') : picked ? picked.name : media ? t('live.video.missing') : ''}</span>
      </Row>
      {picked && webmTooLarge(picked) ? (
        <p className="live-note" role="note">
          {t('live.video.webmLarge')}
        </p>
      ) : null}
      <div className="live-video-transport" role="group" aria-label={t('live.kind.video')}>
        <button
          type="button"
          aria-label={playing ? t('live.video.pause') : t('live.video.play')}
          title={playing ? t('live.video.pause') : t('live.video.play')}
          disabled={!canControl}
          onClick={() => command(playing ? 'pause' : 'play')}
        >
          {playing ? <Pause size={14} /> : <Play size={14} />}
        </button>
        <button type="button" aria-label={t('live.video.restart')} title={t('live.video.restart')} disabled={!canControl} onClick={() => command('restart')}>
          <RotateCcw size={14} />
        </button>
        <span className="live-video-clock" aria-live="off">
          {clock(status.time)} / {clock(status.duration)}
        </span>
        <span className={`live-video-state is-${status.state}`} role="status">
          {t(`live.video.state.${status.state}`)}
        </span>
      </div>
      {canControl && !status.onAir && status.state !== 'waiting' ? <p className="live-note">{t('live.video.offAir')}</p> : null}
      <Row label={t('live.video.loop')}>
        <input type="checkbox" aria-label={t('live.video.loop')} checked={source.loop} onChange={(e) => patch({ loop: e.target.checked })} />
      </Row>
      <label className="live-check live-video-wide">
        <input type="checkbox" checked={source.restart} onChange={(e) => patch({ restart: e.target.checked })} />
        {t('live.video.restartOnAir')}
      </label>
      {isGif ? (
        <p className="live-note">{t('live.video.gifNote')}</p>
      ) : (
        <>
          <Row label={t('live.video.in')} htmlFor={`${id}-in`}>
            <SecondsField id={`${id}-in`} value={source.inS} max={max} label={t('live.video.in')} onCommit={(v) => setIn(v ?? 0)} />
            <button type="button" className="live-video-mark" title={t('live.video.setIn')} aria-label={t('live.video.setIn')} disabled={status.state === 'none' || status.state === 'waiting'} onClick={() => setIn(round3(status.time))}>
              <ArrowLeftToLine size={13} />
            </button>
          </Row>
          <Row label={t('live.video.out')} htmlFor={`${id}-out`}>
            <SecondsField id={`${id}-out`} value={source.outS} max={max} label={t('live.video.out')} empty={t('live.video.toEnd')} onCommit={(outS) => patch({ outS: outS !== null && outS > source.inS ? outS : null })} />
            <button
              type="button"
              className="live-video-mark"
              title={t('live.video.setOut')}
              aria-label={t('live.video.setOut')}
              disabled={status.state === 'none' || status.state === 'waiting' || status.time <= source.inS}
              onClick={() => patch({ outS: round3(status.time) })}
            >
              <ArrowRightToLine size={13} />
            </button>
            {source.outS !== null ? (
              <button type="button" className="live-video-mark" title={t('live.video.clearOut')} aria-label={t('live.video.clearOut')} onClick={() => patch({ outS: null })}>
                <X size={12} />
              </button>
            ) : null}
          </Row>
        </>
      )}
      {!source.loop ? (
        <Row label={t('live.video.end')}>
          <span className="live-segments" role="group" aria-label={t('live.video.end')}>
            {(['hold', 'hide'] as const satisfies readonly VideoEnd[]).map((end) => (
              <button key={end} type="button" aria-pressed={source.end === end} onClick={() => patch({ end })}>
                {t(`live.video.end.${end}`)}
              </button>
            ))}
          </span>
        </Row>
      ) : null}
      <FitRow item={item} sceneId={sceneId} />
      {!isGif ? (
        <>
          <Row label={t('live.video.sound')}>
            <label className="live-check">
              <input type="checkbox" checked={source.muted} onChange={(e) => patch({ muted: e.target.checked })} />
              {t('live.video.mute')}
            </label>
            <input type="range" min={0} max={100} aria-label={t('live.video.volume')} value={Math.round(source.volume * 100)} disabled={source.muted} onChange={(e) => patch({ volume: Number(e.target.value) / 100 })} />
          </Row>
          {!routed ? (
            <p className="live-note live-video-hint" role="note">
              {t('live.video.noMixer')}
            </p>
          ) : null}
        </>
      ) : null}
      <VideoPicker chosen={source.mediaId} t={t} onPick={(mediaId) => patch({ mediaId, inS: 0, outS: null })} />
    </>
  );
}

provideSourceProperties<VideoSource>('video', VideoProperties);
