import { describe, expect, it } from 'vitest';
import type { LiveDestination, LiveRecordStatus, LiveSessionStatus } from '../ipc/api';
import type { EngineStats } from './engine/protocol';
import type { CanvasFormat } from './scene/model';
import {
  cpuLevel,
  destLevel,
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
  HISTORY,
  outputRows,
  pushSample,
  recordKbps,
  sparkArea,
  sparkPath,
  worst,
} from './stats';

const format = (id: string, active: boolean, w = 1280, h = 720): CanvasFormat => ({ id, name: id, base: { w, h }, output: { w, h }, fps: 30, videoKbps: 4500, active });

const engineStats = (patch: Partial<EngineStats> = {}): EngineStats => ({
  fps: 30,
  encoding: true,
  encoded: 1000,
  dropped: 10,
  keyFrames: 5,
  encodeQueue: 0,
  levelDb: -60,
  trackInWorker: false,
  ...patch,
});

const session = (patch: Partial<LiveSessionStatus> = {}): LiveSessionStatus =>
  ({
    destinations: [],
    outputs: [],
    ...patch,
  }) as unknown as LiveSessionStatus;

describe('stats levels', () => {
  it('rates the computer load, the frame time and dropped frames', () => {
    expect([cpuLevel(null), cpuLevel(20), cpuLevel(75), cpuLevel(95)]).toEqual(['idle', 'ok', 'warn', 'bad']);
    expect(frameBudgetMs(30)).toBeCloseTo(33.33, 1);
    expect(frameBudgetMs(0)).toBeCloseTo(33.33, 1);
    expect([frameLevel(undefined, 30), frameLevel(10, 30), frameLevel(25, 30), frameLevel(40, 30), frameLevel(12, 60)]).toEqual(['idle', 'ok', 'warn', 'bad', 'warn']);
    expect(dropShare(0, 0)).toBe(0);
    expect(dropShare(990, 10)).toBeCloseTo(1, 5);
    expect([dropLevel(5, false), dropLevel(0.1, true), dropLevel(1, true), dropLevel(3, true)]).toEqual(['idle', 'ok', 'warn', 'bad']);
    expect([destLevel('live'), destLevel('reconnecting'), destLevel('off'), destLevel('stopped')]).toEqual(['ok', 'warn', 'idle', 'bad']);
    expect(worst([])).toBe('idle');
    expect(worst(['ok', 'idle', 'warn'])).toBe('warn');
    expect(worst(['warn', 'bad', 'ok'])).toBe('bad');
  });

  it('keeps the last minute of samples', () => {
    let list: number[] = [];
    for (let i = 0; i < HISTORY + 5; i++) list = pushSample(list, i);
    expect(list).toHaveLength(HISTORY);
    expect(list[0]).toBe(5);
    expect(pushSample([1, 2, 3], 4, 3)).toEqual([2, 3, 4]);
  });
});

describe('stats rows', () => {
  const formats = [format('landscape', true), format('portrait', true, 720, 1280), format('square', false, 1080, 1080)];

  it('lists the active outputs with what the worker encodes and the bitrate Rust measured', () => {
    const stats = engineStats({
      outputs: {
        landscape: { encoded: 990, dropped: 10, keyFrames: 4, encodeQueue: 1, width: 1280, height: 720, state: 'ok' },
        portrait: { encoded: 500, dropped: 0, keyFrames: 2, encodeQueue: 0, width: 540, height: 960, state: 'reduced' },
      },
    });
    const status = session({ outputs: [{ format: 'landscape', kbps: 4380 }] });
    const rows = outputRows(formats, stats, status, (f) => `N:${f.id}`);
    expect(rows.map((r) => r.id)).toEqual(['landscape', 'portrait']);
    expect(rows[0]).toMatchObject({ name: 'N:landscape', kbps: 4380, targetKbps: 4500, encoding: true, dropped: 10, keyFrames: 4, queue: 1, state: 'ok', level: 'warn' });
    expect(rows[0]!.share).toBeCloseTo(1, 5);
    // Lag fallback: the smaller size encoded now, "reduced" at least amber.
    expect(rows[1]).toMatchObject({ width: 540, height: 960, kbps: null, state: 'reduced', level: 'warn' });
  });

  it('shows the outputs idle off air, and a stopped output red', () => {
    const idle = outputRows(formats, engineStats({ encoding: false }), null, (f) => f.id);
    expect(idle.map((r) => [r.id, r.state, r.level, r.kbps])).toEqual([
      ['landscape', 'idle', 'idle', null],
      ['portrait', 'idle', 'idle', null],
    ]);
    const stopped = outputRows(formats, engineStats({ outputs: { square: { encoded: 1, dropped: 0, keyFrames: 1, encodeQueue: 0, state: 'stopped' } } }), null, (f) => f.id);
    expect(stopped.find((r) => r.id === 'square')).toMatchObject({ state: 'stopped', level: 'bad', width: 1080 });
  });

  it('names the destinations of the session from the settings', () => {
    const config = [{ id: 'yt', name: 'YouTube', output: 'landscape' }] as LiveDestination[];
    const status = session({
      destinations: [
        { id: 'yt', state: 'live', error: null, kbps: 4600, bytesSent: 1e6, queueMs: 120, dropped: 0, reconnects: 1, uptimeS: 65 },
        { id: 'gone', state: 'reconnecting', error: 'network', kbps: 0, bytesSent: 0, queueMs: 0, dropped: 3, reconnects: 2, uptimeS: 0 },
      ],
    });
    const rows = destRows(status, config);
    expect(rows[0]).toMatchObject({ name: 'YouTube', output: 'landscape', kbps: 4600, reconnects: 1, level: 'ok' });
    expect(rows[1]).toMatchObject({ name: 'gone', output: '', error: 'network', level: 'warn' });
    expect(destRows(null, config)).toEqual([]);
  });

  it('averages the recording bitrate once there is a second of data', () => {
    const rec = (elapsedMs: number, bytes: number) => ({ elapsedMs, bytes }) as LiveRecordStatus;
    expect(recordKbps(null)).toBeNull();
    expect(recordKbps(rec(500, 1000))).toBeNull();
    expect(recordKbps(rec(2000, 0))).toBeNull();
    expect(recordKbps(rec(2000, 1_250_000))).toBe(5000);
  });
});

describe('stats numbers', () => {
  it('formats rates, shares, times and counts in the UI language', () => {
    expect(formatKbps(820, 'en')).toBe('820 kbit/s');
    expect(formatKbps(4500, 'en')).toBe('4.5 Mbit/s');
    expect(formatKbps(4500, 'de')).toBe('4,5 Mbit/s');
    expect([formatPercent(0, 'en'), formatPercent(0.123, 'en'), formatPercent(4.56, 'en'), formatPercent(42.4, 'en')]).toEqual(['0 %', '0.12 %', '4.6 %', '42 %']);
    expect(formatMs(16.666, 'pl')).toBe('16,7 ms');
    expect(formatCount(12345, 'en')).toBe('12,345');
    expect([formatUptime(5), formatUptime(65), formatUptime(3723), formatUptime(-3)]).toEqual(['00:05', '01:05', '1:02:03', '00:00']);
  });

  it('draws the curve right-aligned, cut at the maximum', () => {
    expect(sparkPath([1], 59, 10, 10)).toBe('');
    expect(sparkPath([1, 2], 59, 10, 0)).toBe('');
    expect(sparkPath([0, 10, 20], 59, 10, 10)).toBe('M57.0 10.0 L58.0 0.0 L59.0 0.0');
    expect(sparkArea([0, 10], 59, 10, 10)).toBe('M58.0 10.0 L59.0 0.0 L59.0 10.0 L58.0 10.0 Z');
    expect(sparkArea([3], 59, 10, 10)).toBe('');
  });
});
