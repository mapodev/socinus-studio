/**
 * The "Stats" dock (1.0.0 package P), like OBS's: the computer's CPU load, the compositor's frame
 * rate and frame time against its budget, dropped frames, and per output (canvas format) and per
 * destination the bitrate, drops, queue and state; a running recording with its average bitrate.
 * Figures come from the engine's stats (every second, also off air), the session's health (polled
 * by the status line while live; polled here for a recording off air) and `live_cpu` (polled only
 * while this dock is on screen). The figures are computed in `stats.ts`.
 */
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Activity, Cpu, Gauge, Timer } from 'lucide-react';
import { addTexts, useT } from '../../app/i18n';
import { useSettings } from '../../app/store';
import { liveApi, liveStatsApi, type LiveSessionStatus } from '../../ipc/api';
import { liveErrorText } from '../errors';
import { activeFormats } from '../scene/model';
import {
  cpuLevel,
  destRows,
  dropLevel,
  dropShare,
  formatCount,
  formatKbps,
  formatMs,
  formatPercent,
  formatUptime,
  frameBudgetMs,
  frameLevel,
  outputRows,
  pushSample,
  recordKbps,
  sparkArea,
  sparkPath,
  type Level,
} from '../stats';
import { useLive } from '../store';
import { formatSize } from '../record';
import { formatName } from './CanvasEditor';
import { useDockShown } from './dockState';
import './StatsPanel.css';

addTexts({
  de: {
    'live.stats.title': 'Statistik',
    'live.stats.cpu': 'CPU',
    'live.stats.cpuHint': 'Auslastung des ganzen Computers ({cores|Kern|Kerne})',
    'live.stats.fps': 'Bildrate',
    'live.stats.fpsOf': 'von {fps}',
    'live.stats.frame': 'Bildzeit',
    'live.stats.frameOf': 'Budget {ms}, höchstens {max}',
    'live.stats.dropped': 'Verworfen',
    'live.stats.droppedOf': '{n|Bild|Bilder} (Kodierung)',
    'live.stats.notMeasured': '–',
    'live.stats.outputs': 'Ausgaben',
    'live.stats.noOutputs': 'Kein Format auf Sendung.',
    'live.stats.bitrate': 'Datenrate',
    'live.stats.target': 'Ziel {kbps}',
    'live.stats.lag': 'Verworfen (Verzögerung)',
    'live.stats.encoded': 'Kodiert',
    'live.stats.keyFrames': 'Schlüsselbilder',
    'live.stats.queue': 'Warteschlange',
    'live.stats.size': 'Größe',
    'live.stats.state.ok': 'Läuft',
    'live.stats.state.reduced': 'Verkleinert',
    'live.stats.state.stopped': 'Angehalten',
    'live.stats.state.idle': 'Nicht kodiert',
    'live.stats.destinations': 'Ziele',
    'live.stats.noDestinations': 'Nicht auf Sendung.',
    'live.stats.network': 'Verworfen (Netz)',
    'live.stats.reconnects': 'Neu verbunden',
    'live.stats.sent': 'Gesendet',
    'live.stats.uptime': 'Dauer',
    'live.stats.recording': 'Aufnahme',
    'live.stats.recordRate': 'Mittlere Bitrate',
    'live.stats.recordSize': 'Größe',
    'live.stats.recordFree': 'Frei',
    'live.stats.recordGaps': 'Lücken',
    'live.stats.transition': 'Übergang: {ms} je Bild (höchstens {max})',
    'live.stats.level.ok': 'gut',
    'live.stats.level.warn': 'knapp',
    'live.stats.level.bad': 'zu hoch',
    'live.stats.level.idle': 'nicht gemessen',
  },
  en: {
    'live.stats.title': 'Stats',
    'live.stats.cpu': 'CPU',
    'live.stats.cpuHint': 'Load of the whole computer ({cores|core|cores})',
    'live.stats.fps': 'Frame rate',
    'live.stats.fpsOf': 'of {fps}',
    'live.stats.frame': 'Frame time',
    'live.stats.frameOf': 'budget {ms}, max {max}',
    'live.stats.dropped': 'Dropped',
    'live.stats.droppedOf': '{n|frame|frames} (encoding)',
    'live.stats.notMeasured': '–',
    'live.stats.outputs': 'Outputs',
    'live.stats.noOutputs': 'No format on air.',
    'live.stats.bitrate': 'Bitrate',
    'live.stats.target': 'target {kbps}',
    'live.stats.lag': 'Dropped (lag)',
    'live.stats.encoded': 'Encoded',
    'live.stats.keyFrames': 'Key frames',
    'live.stats.queue': 'Queue',
    'live.stats.size': 'Size',
    'live.stats.state.ok': 'Running',
    'live.stats.state.reduced': 'Reduced',
    'live.stats.state.stopped': 'Stopped',
    'live.stats.state.idle': 'Not encoding',
    'live.stats.destinations': 'Destinations',
    'live.stats.noDestinations': 'Not on air.',
    'live.stats.network': 'Dropped (network)',
    'live.stats.reconnects': 'Reconnects',
    'live.stats.sent': 'Sent',
    'live.stats.uptime': 'Time',
    'live.stats.recording': 'Recording',
    'live.stats.recordRate': 'Average bitrate',
    'live.stats.recordSize': 'Size',
    'live.stats.recordFree': 'Free',
    'live.stats.recordGaps': 'Gaps',
    'live.stats.transition': 'Transition: {ms} per frame (max {max})',
    'live.stats.level.ok': 'good',
    'live.stats.level.warn': 'tight',
    'live.stats.level.bad': 'too high',
    'live.stats.level.idle': 'not measured',
  },
  pl: {
    'live.stats.title': 'Statystyki',
    'live.stats.cpu': 'CPU',
    'live.stats.cpuHint': 'Obciążenie całego komputera ({cores|rdzeń|rdzenie|rdzeni})',
    'live.stats.fps': 'Klatki/s',
    'live.stats.fpsOf': 'z {fps}',
    'live.stats.frame': 'Czas klatki',
    'live.stats.frameOf': 'budżet {ms}, maks. {max}',
    'live.stats.dropped': 'Pominięte',
    'live.stats.droppedOf': '{n|klatka|klatki|klatek} (kodowanie)',
    'live.stats.notMeasured': '–',
    'live.stats.outputs': 'Wyjścia',
    'live.stats.noOutputs': 'Żaden format nie jest na antenie.',
    'live.stats.bitrate': 'Przepływność',
    'live.stats.target': 'cel {kbps}',
    'live.stats.lag': 'Pominięte (opóźnienie)',
    'live.stats.encoded': 'Zakodowane',
    'live.stats.keyFrames': 'Klatki kluczowe',
    'live.stats.queue': 'Kolejka',
    'live.stats.size': 'Rozmiar',
    'live.stats.state.ok': 'Działa',
    'live.stats.state.reduced': 'Zmniejszone',
    'live.stats.state.stopped': 'Zatrzymane',
    'live.stats.state.idle': 'Nie kodowane',
    'live.stats.destinations': 'Cele',
    'live.stats.noDestinations': 'Nie na antenie.',
    'live.stats.network': 'Pominięte (sieć)',
    'live.stats.reconnects': 'Ponowne połączenia',
    'live.stats.sent': 'Wysłano',
    'live.stats.uptime': 'Czas',
    'live.stats.recording': 'Nagrywanie',
    'live.stats.recordRate': 'Średnia przepływność',
    'live.stats.recordSize': 'Rozmiar',
    'live.stats.recordFree': 'Wolne',
    'live.stats.recordGaps': 'Luki',
    'live.stats.transition': 'Przejście: {ms} na klatkę (maks. {max})',
    'live.stats.level.ok': 'dobrze',
    'live.stats.level.warn': 'na granicy',
    'live.stats.level.bad': 'za wysoko',
    'live.stats.level.idle': 'nie mierzono',
  },
});

/** CPU polling while the dock is on screen. */
const CPU_POLL_MS = 1000;
const SPARK_W = 120;
const SPARK_H = 28;

function Spark({ values, max, level }: { values: readonly number[]; max: number; level: Level }) {
  const d = sparkPath(values, SPARK_W, SPARK_H, max);
  return (
    <svg className="live-stats-spark" data-level={level} viewBox={`0 0 ${SPARK_W} ${SPARK_H}`} preserveAspectRatio="none" aria-hidden="true">
      {d && <path className="live-stats-spark-area" d={sparkArea(values, SPARK_W, SPARK_H, max)} />}
      {d && <path className="live-stats-spark-line" d={d} />}
    </svg>
  );
}

function Tile({ icon, label, value, sub, level, children }: { icon: ReactNode; label: string; value: string; sub?: string; level: Level; children?: ReactNode }) {
  const t = useT();
  return (
    <div className="live-stats-tile" data-level={level}>
      <div className="live-stats-tile-head">
        {icon}
        <span>{label}</span>
        <span className="live-stats-dot" role="img" aria-label={t(`live.stats.level.${level}`)} />
      </div>
      <div className="live-stats-value">{value}</div>
      {sub && <div className="live-stats-sub">{sub}</div>}
      {children}
    </div>
  );
}

function Figure({ label, value }: { label: string; value: string }) {
  return (
    <div className="live-stats-figure">
      <dt>{label}</dt>
      <dd>{value}</dd>
    </div>
  );
}

export function StatsPanel() {
  const t = useT();
  const lang = useSettings((s) => s.uiLang);
  const shown = useDockShown('stats');
  const stats = useLive((s) => s.stats);
  const liveStatus = useLive((s) => s.status);
  const phase = useLive((s) => s.phase);
  const show = useLive((s) => s.show);
  const config = useLive((s) => s.settings.config.destinations);
  const recording = useLive((s) => s.recording);
  const [cpu, setCpu] = useState<{ percent: number | null; cores: number } | null>(null);
  const [cpuHistory, setCpuHistory] = useState<number[]>([]);
  const [frameHistory, setFrameHistory] = useState<number[]>([]);
  const [ownStatus, setOwnStatus] = useState<LiveSessionStatus | null>(null);
  const lastStats = useRef(stats);

  // CPU: only while someone sees the dock.
  useEffect(() => {
    if (!shown) return;
    let gone = false;
    const poll = () =>
      void liveStatsApi.cpu().then(
        (c) => {
          if (gone) return;
          setCpu(c);
          if (c.percent !== null) setCpuHistory((h) => pushSample(h, c.percent!));
        },
        () => !gone && setCpu(null),
      );
    poll();
    const timer = window.setInterval(poll, CPU_POLL_MS);
    return () => {
      gone = true;
      clearInterval(timer);
    };
  }, [shown]);

  // Frame time history: one sample per engine stats report.
  useEffect(() => {
    if (stats === lastStats.current) return;
    lastStats.current = stats;
    if (stats?.frameMs !== undefined) setFrameHistory((h) => pushSample(h, stats.frameMs!));
  }, [stats]);

  // A recording off air has a session but no status poll of its own (the status line polls while live).
  useEffect(() => {
    setOwnStatus(null);
    if (!shown || phase !== 'recording') return;
    let gone = false;
    const poll = () => void liveApi.status().then((s) => !gone && setOwnStatus(s), () => undefined);
    poll();
    const timer = window.setInterval(poll, CPU_POLL_MS);
    return () => {
      gone = true;
      clearInterval(timer);
    };
  }, [shown, phase]);

  const status = phase === 'live' || phase === 'stopping' ? liveStatus : ownStatus;
  const formats = show.formats;
  const fps = Math.max(...activeFormats(show).map((f) => f.fps), 0) || 30;
  const budget = frameBudgetMs(fps);
  const frameMs = stats?.frameMs ?? null;
  const encoding = !!stats?.encoding;
  const share = dropShare(stats?.encoded ?? 0, stats?.dropped ?? 0);
  const outputs = outputRows(formats, stats, status, (f) => formatName(f, formats));
  const dests = destRows(status, config);
  const rec = recording?.status ?? null;
  const recRate = recordKbps(rec);
  const none = t('live.stats.notMeasured');
  const transition = stats?.transition;

  return (
    <section className="live-section live-stats" aria-labelledby="live-stats-title">
      <h2 id="live-stats-title">{t('live.stats.title')}</h2>
      <div className="live-stats-tiles">
        <Tile
          icon={<Cpu size={13} aria-hidden="true" />}
          label={t('live.stats.cpu')}
          value={cpu?.percent != null ? `${formatCount(Math.round(cpu.percent), lang)} %` : none}
          sub={cpu ? t('live.stats.cpuHint', { cores: cpu.cores }) : undefined}
          level={cpuLevel(cpu?.percent ?? null)}
        >
          <Spark values={cpuHistory} max={100} level={cpuLevel(cpu?.percent ?? null)} />
        </Tile>
        <Tile
          icon={<Timer size={13} aria-hidden="true" />}
          label={t('live.stats.frame')}
          value={frameMs !== null ? formatMs(frameMs, lang) : none}
          sub={t('live.stats.frameOf', { ms: formatMs(budget, lang), max: stats?.frameMsMax !== undefined ? formatMs(stats.frameMsMax, lang) : none })}
          level={frameLevel(frameMs, fps)}
        >
          <Spark values={frameHistory} max={budget} level={frameLevel(frameMs, fps)} />
        </Tile>
        <Tile
          icon={<Activity size={13} aria-hidden="true" />}
          label={t('live.stats.fps')}
          value={stats ? formatCount(Math.round(stats.fps), lang) : none}
          sub={t('live.stats.fpsOf', { fps })}
          level={!stats ? 'idle' : stats.fps >= fps * 0.95 ? 'ok' : stats.fps >= fps * 0.8 ? 'warn' : 'bad'}
        />
        <Tile
          icon={<Gauge size={13} aria-hidden="true" />}
          label={t('live.stats.dropped')}
          value={encoding ? formatPercent(share, lang) : none}
          sub={encoding ? t('live.stats.droppedOf', { n: formatCount(stats?.dropped ?? 0, lang) }) : undefined}
          level={dropLevel(share, encoding)}
        />
      </div>
      {transition && <p className="live-note live-stats-transition">{t('live.stats.transition', { ms: formatMs(transition.frameMs, lang), max: formatMs(transition.frameMsMax, lang) })}</p>}

      <h3 className="live-stats-head">{t('live.stats.outputs')}</h3>
      {outputs.length === 0 ? (
        <p className="live-note">{t('live.stats.noOutputs')}</p>
      ) : (
        <ul className="live-stats-cards">
          {outputs.map((o) => (
            <li key={o.id} className="live-stats-card" data-level={o.level}>
              <div className="live-stats-card-head">
                <span className="live-stats-name">{o.name}</span>
                <span className="live-stats-chip" data-level={o.level}>
                  {t(`live.stats.state.${o.state}`)}
                </span>
              </div>
              <dl className="live-stats-figures">
                <Figure label={t('live.stats.bitrate')} value={o.kbps !== null ? formatKbps(o.kbps, lang) : t('live.stats.target', { kbps: formatKbps(o.targetKbps, lang) })} />
                <Figure label={t('live.stats.lag')} value={o.encoding ? `${formatCount(o.dropped, lang)} · ${formatPercent(o.share, lang)}` : none} />
                <Figure label={t('live.stats.size')} value={`${o.width}×${o.height} · ${o.fps}`} />
                <Figure label={t('live.stats.encoded')} value={o.encoding ? formatCount(o.encoded, lang) : none} />
                <Figure label={t('live.stats.keyFrames')} value={o.encoding ? formatCount(o.keyFrames, lang) : none} />
                <Figure label={t('live.stats.queue')} value={o.encoding ? formatCount(o.queue, lang) : none} />
              </dl>
            </li>
          ))}
        </ul>
      )}

      <h3 className="live-stats-head">{t('live.stats.destinations')}</h3>
      {dests.length === 0 ? (
        <p className="live-note">{t('live.stats.noDestinations')}</p>
      ) : (
        <ul className="live-stats-cards">
          {dests.map((d) => {
            const f = formats.find((x) => x.id === d.output);
            return (
              <li key={d.id} className="live-stats-card" data-level={d.level}>
                <div className="live-stats-card-head">
                  <span className="live-stats-name">{d.name}</span>
                  {f && <span className="live-stats-route">{formatName(f, formats)}</span>}
                  <span className="live-stats-chip" data-level={d.level}>
                    {t(`live.state.${d.state}`)}
                  </span>
                </div>
                <dl className="live-stats-figures">
                  <Figure label={t('live.stats.bitrate')} value={formatKbps(d.kbps, lang)} />
                  <Figure label={t('live.stats.network')} value={formatCount(d.dropped, lang)} />
                  <Figure label={t('live.stats.reconnects')} value={formatCount(d.reconnects, lang)} />
                  <Figure label={t('live.stats.queue')} value={formatMs(d.queueMs, lang)} />
                  <Figure label={t('live.stats.sent')} value={formatSize(d.bytesSent, lang)} />
                  <Figure label={t('live.stats.uptime')} value={formatUptime(d.uptimeS)} />
                </dl>
                {d.error && d.state !== 'live' && d.state !== 'off' && <p className="live-note live-warn">{liveErrorText(d.error, t)}</p>}
              </li>
            );
          })}
        </ul>
      )}

      {recording && (
        <>
          <h3 className="live-stats-head">{t('live.stats.recording')}</h3>
          <div className="live-stats-card" data-level={rec?.droppedFragments ? 'warn' : rec ? 'ok' : 'idle'}>
            <dl className="live-stats-figures">
              <Figure label={t('live.stats.uptime')} value={formatUptime((rec?.elapsedMs ?? 0) / 1000)} />
              <Figure label={t('live.stats.recordRate')} value={recRate !== null ? formatKbps(recRate, lang) : none} />
              <Figure label={t('live.stats.recordSize')} value={rec ? formatSize(rec.bytes, lang) : none} />
              <Figure label={t('live.stats.recordFree')} value={rec?.freeBytes != null ? formatSize(rec.freeBytes, lang) : none} />
              <Figure label={t('live.stats.recordGaps')} value={formatCount(rec?.droppedFragments ?? 0, lang)} />
            </dl>
          </div>
        </>
      )}
    </section>
  );
}
