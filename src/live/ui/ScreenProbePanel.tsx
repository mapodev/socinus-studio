/** `getDisplayMedia` probe (W0): whether screen capture works in this webview, with the picked surface. */
import { useState } from 'react';
import { useT } from '../../app/i18n';
import { mediaErrorText } from '../errors';

type Probe = { kind: 'ok'; label: string; w: number; h: number } | { kind: 'failed'; error: string } | { kind: 'timeout' } | { kind: 'missing' } | { kind: 'running' };

const PROBE_TIMEOUT_MS = 20_000;

export function ScreenProbePanel() {
  const t = useT();
  const [probe, setProbe] = useState<Probe | null>(null);

  // Must run inside the click handler (user gesture).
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

  return (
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
  );
}
