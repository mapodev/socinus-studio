/**
 * Cameras ("Cameras" in the side bar): every camera source of the show with its device (off,
 * automatic or a device of this computer), its mirror and what it shows right now. The captures
 * run in `sources/camera.ts` (one per camera source, all at once); the panel makes the runner for
 * its studio once the saved show is loaded (the default show shown while it loads never opens a
 * camera), and the "Add source" menu gets camera sources. A camera layer's properties show the
 * same controls. Microphones and every other sound are in the audio mixer (`MixerPanel.tsx`).
 */
import { useEffect, useId, useMemo, useState, useSyncExternalStore } from 'react';
import { addTexts, useT } from '../../app/i18n';
import { inTauri } from '../../ipc/api';
import { mediaErrorText } from '../errors';
import type { CameraSource } from '../scene/model';
import { newId } from '../scene/model';
import { nextName } from '../sources/add';
import { CameraCaptures, cameraCapturesOf, cameraSources, MIRROR_MODES, mirrorModeOf, subscribeCameraCaptures, type CameraStatus, type MirrorMode } from '../sources/camera';
import { useFail, useLive, useLiveStore, type LiveStore } from '../store';
import { provideSourceKind, provideSourceProperties, type PropertiesProps } from './SourcesPanel';
import './DevicesPanel.css';

addTexts({
  de: {
    'live.cameras.title': 'Kameras',
    'live.cameras.none': 'Diese Show hat keine Kamera-Quelle. „Quelle hinzufügen“ › Kamera legt eine an.',
    'live.cameras.auto': 'Automatisch',
    'live.cameras.autoNamed': 'Automatisch ({name})',
    'live.cameras.device': 'Kamera {n}',
    'live.cameras.gone': 'Nicht angeschlossen ({id})',
    'live.cameras.state.opening': 'Wird geöffnet …',
    'live.cameras.state.live': 'Läuft: {name}',
    'live.cameras.state.waiting': 'Wartet auf die Kameraliste (erst nach der Freigabe der ersten Kamera).',
    'live.cameras.state.none': 'Keine freie Kamera: Die Quelle zeigt das Testbild. Wählen Sie ein Gerät.',
    'live.cameras.state.missing': 'Die gewählte Kamera ist nicht angeschlossen: Die Quelle zeigt das Testbild.',
    'live.cameras.state.off': 'Aus: Die Quelle zeigt das Testbild.',
    'live.cameras.retry': 'Erneut versuchen',
    'live.cameras.lost': 'Getrennt. Wieder angeschlossen, wird sie neu geöffnet.',
    'live.cameras.mirror.off': 'Nicht spiegeln',
    'live.cameras.mirror.preview': 'Nur im Studio-Fenster (wie ein Spiegel)',
    'live.cameras.mirror.all': 'Im Studio-Fenster und auf Sendung',
    'live.cameras.mirror.allNote': 'Zuschauer sehen das Bild dann seitenverkehrt, auch Schrift, die Sie in die Kamera halten.',
  },
  en: {
    'live.cameras.title': 'Cameras',
    'live.cameras.none': 'This show has no camera source. "Add source" › Camera adds one.',
    'live.cameras.auto': 'Automatic',
    'live.cameras.autoNamed': 'Automatic ({name})',
    'live.cameras.device': 'Camera {n}',
    'live.cameras.gone': 'Not connected ({id})',
    'live.cameras.state.opening': 'Opening …',
    'live.cameras.state.live': 'Running: {name}',
    'live.cameras.state.waiting': 'Waiting for the camera list (after the first camera is allowed).',
    'live.cameras.state.none': 'No free camera: the source shows the test picture. Choose a device.',
    'live.cameras.state.missing': 'The chosen camera is not connected: the source shows the test picture.',
    'live.cameras.state.off': 'Off: the source shows the test picture.',
    'live.cameras.retry': 'Try again',
    'live.cameras.lost': 'Disconnected. Plugged in again, it is reopened.',
    'live.cameras.mirror.off': 'Not mirrored',
    'live.cameras.mirror.preview': 'In the studio window only (like a mirror)',
    'live.cameras.mirror.all': 'In the studio window and on air',
    'live.cameras.mirror.allNote': 'Viewers then see the picture reversed, text you hold up to the camera too.',
  },
  pl: {
    'live.cameras.title': 'Kamery',
    'live.cameras.none': 'Ten program nie ma źródła kamery. „Dodaj źródło” › Kamera dodaje je.',
    'live.cameras.auto': 'Automatycznie',
    'live.cameras.autoNamed': 'Automatycznie ({name})',
    'live.cameras.device': 'Kamera {n}',
    'live.cameras.gone': 'Niepodłączona ({id})',
    'live.cameras.state.opening': 'Otwieranie …',
    'live.cameras.state.live': 'Działa: {name}',
    'live.cameras.state.waiting': 'Czeka na listę kamer (po zezwoleniu na pierwszą kamerę).',
    'live.cameras.state.none': 'Brak wolnej kamery: źródło pokazuje obraz testowy. Wybierz urządzenie.',
    'live.cameras.state.missing': 'Wybrana kamera nie jest podłączona: źródło pokazuje obraz testowy.',
    'live.cameras.state.off': 'Wyłączona: źródło pokazuje obraz testowy.',
    'live.cameras.retry': 'Spróbuj ponownie',
    'live.cameras.lost': 'Odłączona. Po ponownym podłączeniu zostanie otwarta ponownie.',
    'live.cameras.mirror.off': 'Bez odbicia',
    'live.cameras.mirror.preview': 'Tylko w oknie studia (jak lustro)',
    'live.cameras.mirror.all': 'W oknie studia i na antenie',
    'live.cameras.mirror.allNote': 'Widzowie zobaczą wtedy obraz odwrócony, także tekst trzymany przed kamerą.',
  },
});

/** The show is loaded (or persistence did not answer within this time): cameras may open. */
const SHOW_WAIT_MS = 3000;

/** The camera runner of `store` and its status changes (null until the devices panel made it). */
function useCameras(store: LiveStore): CameraCaptures | null {
  const captures = useSyncExternalStore(subscribeCameraCaptures, () => cameraCapturesOf(store));
  const subscribe = useMemo(() => captures?.subscribe ?? (() => () => undefined), [captures]);
  useSyncExternalStore(subscribe, () => captures?.version ?? 0);
  return captures;
}

function statusText(st: CameraStatus, t: ReturnType<typeof useT>): string {
  switch (st.state) {
    case 'live':
      return st.label ? t('live.cameras.state.live', { name: st.label }) : '';
    case 'error':
      return mediaErrorText(st.error, 'camera', t);
    default:
      return t(`live.cameras.state.${st.state}`);
  }
}

/** Device, mirror and state of one camera source. */
export function CameraControls({ source, captures, label }: { source: CameraSource; captures: CameraCaptures; label: string }) {
  const t = useT();
  const id = useId();
  const choice = captures.choiceOf(source);
  const st = captures.statusOf(source.id);
  const devices = captures.devices.filter((d) => d.deviceId);
  const value = choice === null ? 'off' : choice === '' ? 'auto' : choice;
  const mirror = mirrorModeOf(source);
  const autoName = choice === '' && st.state === 'live' && st.label ? st.label : '';
  const text = statusText(st, t);
  // Unplugged: one note (it says what happens next) instead of the state's own.
  const lost = st.lost && (st.state === 'none' || st.state === 'missing' || st.state === 'waiting');
  return (
    <div className="live-camera">
      <label className="live-field" htmlFor={id}>
        <span>{label}</span>
        <select id={id} value={value} onChange={(e) => captures.choose(source.id, e.target.value === 'off' ? null : e.target.value === 'auto' ? '' : e.target.value)}>
          <option value="off">{t('live.cameraOff')}</option>
          <option value="auto">{autoName ? t('live.cameras.autoNamed', { name: autoName }) : t('live.cameras.auto')}</option>
          {devices.map((d, i) => (
            <option key={d.deviceId} value={d.deviceId}>
              {d.label || t('live.cameras.device', { n: i + 1 })}
            </option>
          ))}
          {choice && !devices.some((d) => d.deviceId === choice) && devices.length > 0 ? <option value={choice}>{t('live.cameras.gone', { id: choice.slice(0, 8) })}</option> : null}
        </select>
      </label>
      <label className="live-field" htmlFor={`${id}-mirror`}>
        <span>{t('live.mirror')}</span>
        <select id={`${id}-mirror`} value={mirror} aria-describedby={mirror === 'all' ? `${id}-mirror-note` : undefined} onChange={(e) => captures.setMirror(source.id, e.target.value as MirrorMode)}>
          {MIRROR_MODES.map((m) => (
            <option key={m} value={m}>
              {t(`live.cameras.mirror.${m}`)}
            </option>
          ))}
        </select>
      </label>
      {mirror === 'all' ? (
        <p className="live-note" id={`${id}-mirror-note`}>
          {t('live.cameras.mirror.allNote')}
        </p>
      ) : null}
      {lost ? (
        <p className="live-note live-warn" role="status">
          {t('live.cameras.lost')}
        </p>
      ) : null}
      {text && st.state !== 'live' && !lost ? (
        <p className={`live-note${st.state === 'error' || st.state === 'missing' || st.state === 'none' ? ' live-warn' : ''}`} role="status">
          {text}
        </p>
      ) : null}
      {st.state === 'error' ? (
        <div className="live-row">
          <button type="button" onClick={() => captures.retry(source.id)}>
            {t('live.cameras.retry')}
          </button>
        </div>
      ) : null}
      {st.state === 'live' && st.via === 'frames' ? <p className="live-note">{t('live.cameraFallback')}</p> : null}
    </div>
  );
}

/** Label of a camera source in lists: its name, else "Camera" (numbered from the second on). */
function cameraLabel(source: CameraSource, index: number, t: ReturnType<typeof useT>): string {
  return source.name || (index === 0 ? t('live.camera') : `${t('live.camera')} ${index + 1}`);
}

export function DevicesPanel() {
  const t = useT();
  const store = useLiveStore();
  const { deviceFail } = useFail();

  // Cameras open only for the saved show, not for the default one shown while it loads.
  const loaded = useLive((s) => s.showFile !== null);
  const [waited, setWaited] = useState(false);
  useEffect(() => {
    if (loaded) return;
    const timer = setTimeout(() => setWaited(true), SHOW_WAIT_MS);
    return () => clearTimeout(timer);
  }, [loaded]);
  const ready = loaded || waited || !inTauri();

  useEffect(() => {
    if (!ready) return;
    const c = new CameraCaptures(store, (e) => deviceFail(e, 'camera'));
    // The first camera of a show is mirrored (a presenter facing it), further ones not (as the templates).
    provideSourceKind('camera', (show, tr) => ({ id: newId(), kind: 'camera', name: nextName(show, 'camera', tr('live.kind.camera')), deviceId: '', mirror: cameraSources(show).length === 0 }));
    return () => {
      provideSourceKind('camera', null);
      c.dispose();
    };
  }, [ready, store, deviceFail]);

  const captures = useCameras(store);
  const sources = useLive((s) => s.show.sources);
  const cameras = useMemo(() => cameraSources({ sources }), [sources]);

  return (
    <section className="live-section" aria-labelledby="live-cameras-title">
      <h2 id="live-cameras-title">{t('live.cameras.title')}</h2>
      {cameras.length === 0 ? <p className="live-note">{t('live.cameras.none')}</p> : null}
      {captures ? cameras.map((c, i) => <CameraControls key={c.id} source={c} captures={captures} label={cameraLabel(c, i, t)} />) : null}
    </section>
  );
}

/** Properties of a camera layer (Sources panel): the same controls. */
function CameraProperties({ source }: PropertiesProps<CameraSource>) {
  const t = useT();
  const store = useLiveStore();
  const captures = useCameras(store);
  const sources = useLive((s) => s.show.sources);
  if (!captures) return null;
  const index = sources.filter((s) => s.kind === 'camera').findIndex((s) => s.id === source.id);
  return <CameraControls source={source} captures={captures} label={cameraLabel(source, Math.max(0, index), t)} />;
}

provideSourceProperties<CameraSource>('camera', CameraProperties);
