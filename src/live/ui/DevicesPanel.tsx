/**
 * Camera and microphone ("Sources" in the side bar): device choice, mirror, the fallback note when
 * the camera cannot reach the worker directly, and the microphone level meter. The microphone
 * (and with it the sample rate) changes only off air.
 */
import { useCallback, useEffect, useState } from 'react';
import { useT } from '../../app/i18n';
import { useFail, useLive, useLiveStore } from '../store';

/** Device choice: `null` = off, `''` = system default, otherwise a device id. */
type DeviceChoice = string | null;

export function DevicesPanel() {
  const t = useT();
  const store = useLiveStore();
  const { fail, deviceFail } = useFail();
  const engineGen = useLive((s) => s.engineGen);
  const phase = useLive((s) => s.phase);
  const stats = useLive((s) => s.stats);
  const offAir = phase === 'off';

  const [cameras, setCameras] = useState<MediaDeviceInfo[]>([]);
  const [mics, setMics] = useState<MediaDeviceInfo[]>([]);
  const [camera, setCamera] = useState<DeviceChoice>('');
  const [mic, setMic] = useState<DeviceChoice>('');
  const [mirror, setMirror] = useState(true);
  const [fallback, setFallback] = useState(false);

  const refreshDevices = useCallback(async () => {
    const devices = await navigator.mediaDevices.enumerateDevices();
    setCameras(devices.filter((d) => d.kind === 'videoinput'));
    setMics(devices.filter((d) => d.kind === 'audioinput'));
  }, []);

  useEffect(() => {
    const refresh = () => void refreshDevices().catch((e: unknown) => fail(e));
    refresh();
    navigator.mediaDevices.addEventListener('devicechange', refresh);
    return () => navigator.mediaDevices.removeEventListener('devicechange', refresh);
  }, [refreshDevices, fail]);

  useEffect(() => {
    const engine = store.getState().engine;
    if (!engine || engineGen === 0) return;
    engine
      .setCamera(camera)
      .then(refreshDevices)
      .catch((e: unknown) => deviceFail(e, 'camera'));
  }, [camera, engineGen, refreshDevices, store, deviceFail]);

  useEffect(() => {
    if (engineGen > 0) store.getState().engine?.setMirror(mirror);
  }, [mirror, engineGen, store]);

  useEffect(() => {
    if (phase !== 'off' || engineGen === 0) return;
    store
      .getState()
      .engine?.setMicrophone(mic)
      .then(refreshDevices)
      .catch((e: unknown) => deviceFail(e, 'microphone'));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the microphone (and with it the sample rate) changes only off air; going off air must not re-apply it
  }, [mic, engineGen, refreshDevices, store, deviceFail]);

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
  );
}
