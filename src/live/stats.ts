/**
 * Figures of the stats dock (1.0.0 package P, `ui/StatsPanel.tsx`, `docs/livestream/STUDIO.md`
 * "Stats"): levels, drop shares, the rows per output and per destination, history for the small
 * curves and number formats. Pure, so the dock only renders.
 */
import type { LiveDestination, LiveDestState, LiveDestStatus, LiveRecordStatus, LiveSessionStatus } from '../ipc/api';
import type { EngineStats } from './engine/protocol';
import type { CanvasFormat } from './scene/model';

/** Seconds of history in the curves of the tiles. */
export const HISTORY = 60;

/** Appends a sample and keeps the last `max`. */
export function pushSample(list: readonly number[], value: number, max: number = HISTORY): number[] {
  const out = [...list, value];
  return out.length > max ? out.slice(out.length - max) : out;
}

/** `ok` green, `warn` amber, `bad` red, `idle` grey (nothing measured). */
export type Level = 'ok' | 'warn' | 'bad' | 'idle';

/** Computer load: above 70 % a broadcast loses headroom, above 90 % frames start to drop. */
export function cpuLevel(percent: number | null): Level {
  if (percent === null) return 'idle';
  return percent < 70 ? 'ok' : percent < 90 ? 'warn' : 'bad';
}

/** Milliseconds a frame may take at `fps` (the compositor's budget). */
export function frameBudgetMs(fps: number): number {
  return fps > 0 ? 1000 / fps : 1000 / 30;
}

/** Frame time against the budget: up to 60 % fine, up to 90 % tight, beyond that frames drop. */
export function frameLevel(ms: number | null | undefined, fps: number): Level {
  if (ms === null || ms === undefined) return 'idle';
  const share = ms / frameBudgetMs(fps);
  return share <= 0.6 ? 'ok' : share <= 0.9 ? 'warn' : 'bad';
}

/** Dropped frames as a percentage of all frames (encoded and dropped). */
export function dropShare(encoded: number, dropped: number): number {
  const all = encoded + dropped;
  return all > 0 ? (dropped * 100) / all : 0;
}

/** Dropped frames: under 0.5 % fine (the dual-output acceptance is < 1 %), under 2 % noticeable. */
export function dropLevel(share: number, encoding: boolean): Level {
  if (!encoding) return 'idle';
  return share < 0.5 ? 'ok' : share < 2 ? 'warn' : 'bad';
}

export function destLevel(state: LiveDestState): Level {
  if (state === 'live') return 'ok';
  if (state === 'connecting' || state === 'reconnecting') return 'warn';
  if (state === 'off') return 'idle';
  return 'bad';
}

/** The worst of some levels (`idle` counts least). */
export function worst(levels: readonly Level[]): Level {
  const rank: Record<Level, number> = { idle: 0, ok: 1, warn: 2, bad: 3 };
  return levels.reduce<Level>((a, l) => (rank[l] > rank[a] ? l : a), 'idle');
}

/** One output (canvas format) in the dock. */
export interface OutputRow {
  id: string;
  name: string;
  /** Size encoded now (smaller after the lag fallback), else the format's own. */
  width: number;
  height: number;
  fps: number;
  /** The format's target video bitrate. */
  targetKbps: number;
  /** Measured video bitrate (Rust, while a session runs); null when not measured. */
  kbps: number | null;
  encoding: boolean;
  encoded: number;
  dropped: number;
  share: number;
  keyFrames: number;
  queue: number;
  /** `idle`: not encoded now. */
  state: 'ok' | 'reduced' | 'stopped' | 'idle';
  level: Level;
}

/**
 * The outputs: every active format and every format the worker encodes (in the show's order).
 * `name` names a format as the formats panel does.
 */
export function outputRows(formats: readonly CanvasFormat[], stats: EngineStats | null, status: LiveSessionStatus | null, name: (f: CanvasFormat) => string): OutputRow[] {
  const encodedNow = stats?.outputs ?? {};
  return formats
    .filter((f) => f.active || f.id in encodedNow)
    .map((f) => {
      const o = encodedNow[f.id];
      const rate = status?.outputs?.find((r) => r.format === f.id);
      const encoding = !!o && !!stats?.encoding;
      const encoded = o?.encoded ?? 0;
      const dropped = o?.dropped ?? 0;
      const share = dropShare(encoded, dropped);
      const state = !encoding ? 'idle' : (o?.state ?? 'ok');
      const level = state === 'stopped' ? 'bad' : state === 'reduced' ? worst(['warn', dropLevel(share, true)]) : dropLevel(share, encoding);
      return {
        id: f.id,
        name: name(f),
        width: o?.width ?? f.output.w,
        height: o?.height ?? f.output.h,
        fps: f.fps,
        targetKbps: f.videoKbps,
        kbps: encoding && rate ? rate.kbps : null,
        encoding,
        encoded,
        dropped,
        share,
        keyFrames: o?.keyFrames ?? 0,
        queue: o?.encodeQueue ?? 0,
        state,
        level,
      };
    });
}

/** One destination in the dock. */
export interface DestRow {
  id: string;
  name: string;
  /** The format id it takes. */
  output: string;
  state: LiveDestState;
  kbps: number;
  dropped: number;
  reconnects: number;
  queueMs: number;
  bytesSent: number;
  uptimeS: number;
  error: string | null;
  level: Level;
}

/** The destinations of the running session (with their names), in the session's order. */
export function destRows(status: LiveSessionStatus | null, config: readonly LiveDestination[]): DestRow[] {
  return (status?.destinations ?? []).map((d: LiveDestStatus) => {
    const c = config.find((x) => x.id === d.id);
    return {
      id: d.id,
      name: c?.name || d.id,
      output: c?.output ?? '',
      state: d.state,
      kbps: d.kbps,
      dropped: d.dropped,
      reconnects: d.reconnects,
      queueMs: d.queueMs,
      bytesSent: d.bytesSent,
      uptimeS: d.uptimeS,
      error: d.error,
      level: destLevel(d.state),
    };
  });
}

/** Average bitrate of a running recording (all its files together), or null before any data. */
export function recordKbps(status: LiveRecordStatus | null): number | null {
  if (!status || status.elapsedMs < 1000 || status.bytes <= 0) return null;
  return Math.round((status.bytes * 8) / status.elapsedMs);
}

// ---------------------------------------------------------------------------------------------
// Numbers.

const formats = new Map<string, Intl.NumberFormat>();

/** A number format of the UI language with `digits` decimals (`null`: the default), made once. */
function numberFormat(lang: string, digits: number | null): Intl.NumberFormat {
  const key = `${lang}|${digits}`;
  let f = formats.get(key);
  if (!f) {
    f = new Intl.NumberFormat(lang, digits === null ? undefined : { minimumFractionDigits: digits, maximumFractionDigits: digits });
    formats.set(key, f);
  }
  return f;
}

/** "4.5 Mbit/s", "820 kbit/s" in the UI language. */
export function formatKbps(kbps: number, lang: string): string {
  if (kbps >= 1000) return `${numberFormat(lang, 1).format(kbps / 1000)} Mbit/s`;
  return `${numberFormat(lang, 0).format(kbps)} kbit/s`;
}

/** "0.02 %", "12 %" (two decimals below one percent, one below ten, none above). */
export function formatPercent(value: number, lang: string): string {
  const digits = value === 0 ? 0 : value < 1 ? 2 : value < 10 ? 1 : 0;
  return `${numberFormat(lang, digits).format(value)} %`;
}

export function formatMs(ms: number, lang: string): string {
  return `${numberFormat(lang, 1).format(ms)} ms`;
}

export function formatCount(n: number, lang: string): string {
  return numberFormat(lang, null).format(n);
}

/** "1:02:03", "02:03". */
export function formatUptime(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  const pad = (n: number) => String(n).padStart(2, '0');
  const h = Math.floor(s / 3600);
  return `${h > 0 ? `${h}:` : ''}${pad(Math.floor((s % 3600) / 60))}:${pad(s % 60)}`;
}

/**
 * The SVG path of a curve through `values` in a `w` × `h` box, scaled to `max` (values above are
 * cut at the top); `''` with fewer than two values.
 */
export function sparkPath(values: readonly number[], w: number, h: number, max: number): string {
  if (values.length < 2 || max <= 0) return '';
  const step = w / (HISTORY - 1);
  const x0 = w - step * (values.length - 1);
  return values
    .map((v, i) => {
      const y = h - (Math.min(Math.max(v, 0), max) / max) * h;
      return `${i === 0 ? 'M' : 'L'}${(x0 + step * i).toFixed(1)} ${y.toFixed(1)}`;
    })
    .join(' ');
}

/** The area under the curve of `sparkPath` (closed along the bottom); `''` with fewer than two values. */
export function sparkArea(values: readonly number[], w: number, h: number, max: number): string {
  const line = sparkPath(values, w, h, max);
  if (!line) return '';
  const x0 = w - (w / (HISTORY - 1)) * (values.length - 1);
  return `${line} L${w.toFixed(1)} ${h.toFixed(1)} L${x0.toFixed(1)} ${h.toFixed(1)} Z`;
}
