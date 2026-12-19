/**
 * Status around the preview: the on-air badge with the running time, the health line (frame rate,
 * encoded bitrate, drops, longest queue; a traffic light with how many destinations are live and
 * what they send together; each destination's state and error; backlog warnings) and the message
 * line. Polls the session's health every second while live.
 */
import { useEffect } from 'react';
import { useT } from '../../app/i18n';
import { liveApi } from '../../ipc/api';
import { applyStatus } from '../broadcast';
import '../destinationTexts';
import { health } from '../destinations';
import { PUSH_BACKLOG_WARN } from '../engine';
import { liveErrorText } from '../errors';
import { useFail, useLive, useLiveStore, useSpeech } from '../store';
import './DestinationPanel.css';

function clock(seconds: number): string {
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = seconds % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${h > 0 ? `${h}:` : ''}${pad(m)}:${pad(s)}`;
}

export function OnAirBadge() {
  const t = useT();
  const phase = useLive((s) => s.phase);
  const uptime = useLive((s) => s.status?.uptimeS ?? 0);
  return (
    <div className="live-onair" data-live={phase === 'live'}>
      <span role="status">{phase === 'live' ? t('live.onAir') : t('live.offAir')}</span>
      {phase === 'live' && <span> {clock(uptime)}</span>}
    </div>
  );
}

export function HealthLine() {
  const t = useT();
  const store = useLiveStore();
  const speech = useSpeech();
  const { fail } = useFail();
  const phase = useLive((s) => s.phase);
  const stats = useLive((s) => s.stats);
  const status = useLive((s) => s.status);
  const engine = useLive((s) => s.engine);
  const dests = useLive((s) => s.settings.config.destinations);

  useEffect(() => {
    if (phase !== 'live') return;
    const timer = window.setInterval(
      () =>
        void liveApi
          .status()
          .then((s) => applyStatus(store, speech.current, s))
          .catch((e: unknown) => fail(e)),
      1000,
    );
    return () => clearInterval(timer);
  }, [phase, store, speech, fail]);

  const list = status?.destinations ?? [];
  const sum = health(list);
  const backlog = engine?.backlog ?? 0;
  const nameOf = (id: string) => dests.find((d) => d.id === id)?.name || id;
  return (
    <div className="live-health">
      {stats && (
        <span>
          {t('live.health', {
            fps: stats.fps,
            kbps: status?.inputKbps ?? 0,
            dropped: (stats.dropped ?? 0) + sum.dropped,
            queue: sum.queueMs,
          })}
        </span>
      )}
      {list.length > 0 && (
        <span>
          <span className="live-health-light" data-level={sum.level} role="img" aria-label={t(`live.health.level.${sum.level}`)} title={t(`live.health.level.${sum.level}`)} />
          {t('live.health.total', { live: sum.live, total: sum.total, kbps: sum.kbps })}
        </span>
      )}
      <span className="live-health-alerts" role="status">
        {list.length > 0 && (
          <span className="live-health-dests">
            {list.map((d) => (
              <span key={d.id} className={`live-state live-state-${d.state}`}>
                {nameOf(d.id)}: {t(`live.state.${d.state}`)}
                {d.error && d.state !== 'live' && d.state !== 'off' ? ` · ${liveErrorText(d.error, t)}` : ''}
              </span>
            ))}
          </span>
        )}
        {backlog > PUSH_BACKLOG_WARN && <span className="live-warn">{t('live.backlog', { n: backlog })}</span>}
        {engine && engine.droppedBatches > 0 && phase === 'live' && (
          <span className="live-warn">{t(engine.droppingBacklog ? 'live.backlogDropping' : 'live.backlogDropped', { n: engine.droppedBatches })}</span>
        )}
        {engine && engine.pushErrors > 0 && phase === 'live' && <span className="live-warn">{t('live.pushErrors', { n: engine.pushErrors })}</span>}
      </span>
    </div>
  );
}

export function MessageLine() {
  const message = useLive((s) => s.message);
  return message ? (
    <p className="live-message" role="alert">
      {message}
    </p>
  ) : null;
}
