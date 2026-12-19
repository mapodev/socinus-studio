/**
 * Camera ("Sources" in the side bar): device choice, mirror and the fallback note when the camera
 * cannot reach the worker directly. Microphones and every other sound are in the audio mixer
 * (`MixerPanel.tsx`, package H). Camera choice and mirror are kept per computer (device ids are
 * local), so "no camera" survives a reload of the live window.
 */
import { useCallback, useEffect, useState } from 'react';
import { useT } from '../../app/i18n';
import { useFail, useLive, useLiveStore } from '../store';

/** Device choice: `null` = off, `''` = system default, otherwise a device id. */
type DeviceChoice = string | null;

export const CAMERA_KEY = 'sozzini.live.camera';

interface CameraPrefs {
  camera: DeviceChoice;
  mirror: boolean;
}

function loadPrefs(): CameraPrefs {
  try {
    const v = JSON.parse(localStorage.getItem(CAMERA_KEY) ?? 'null') as Partial<CameraPrefs> | null;
    return {
      camera: v?.camera === null || (typeof v?.camera === 'string' && v.camera.length <= 256) ? v.camera : '',
      mirror: typeof v?.mirror === 'boolean' ? v.mirror : true,
    };
  } catch {
    return { camera: '', mirror: true };
  }
}

export function DevicesPanel() {
  const t = useT();
  const store = useLiveStore();
  const { fail, deviceFail } = useFail();
  const engineGen = useLive((s) => s.engineGen);
  const stats = useLive((s) => s.stats);

  const [cameras, setCameras] = useState<MediaDeviceInfo[]>([]);
  const [prefs] = useState(loadPrefs);
  const [camera, setCamera] = useState<DeviceChoice>(prefs.camera);
  const [mirror, setMirror] = useState(prefs.mirror);
  const [fallback, setFallback] = useState(false);
  // Bumped when a camera that was unplugged may be back: opens it again.
  const [cameraTry, setCameraTry] = useState(0);

  const refreshDevices = useCallback(async () => {
    const devices = await navigator.mediaDevices.enumerateDevices();
    setCameras(devices.filter((d) => d.kind === 'videoinput'));
  }, []);

  useEffect(() => {
    const refresh = () => {
      void refreshDevices().catch((e: unknown) => fail(e));
      if (store.getState().engine?.cameraLost) setCameraTry((n) => n + 1);
    };
    refresh();
    navigator.mediaDevices.addEventListener('devicechange', refresh);
    return () => navigator.mediaDevices.removeEventListener('devicechange', refresh);
  }, [refreshDevices, fail, store]);

  useEffect(() => {
    const engine = store.getState().engine;
    if (!engine || engineGen === 0) return;
    engine
      .setCamera(camera)
      .then(refreshDevices)
      .catch((e: unknown) => deviceFail(e, 'camera'));
  }, [camera, cameraTry, engineGen, refreshDevices, store, deviceFail]);

  useEffect(() => {
    if (engineGen > 0) store.getState().engine?.setMirror(mirror);
  }, [mirror, engineGen, store]);

  useEffect(() => {
    try {
      localStorage.setItem(CAMERA_KEY, JSON.stringify({ camera, mirror } satisfies CameraPrefs));
    } catch {
      // Storage full or unavailable: the choice lasts until the window closes.
    }
  }, [camera, mirror]);

  useEffect(() => {
    setFallback(camera !== null && stats !== null && !stats.trackInWorker && stats.fps > 0);
  }, [stats, camera]);

  return (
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
    </section>
  );
}
