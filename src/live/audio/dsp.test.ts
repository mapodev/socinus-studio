/**
 * The mixer's DSP with synthetic signals (PLAN W7 acceptance: levels in dBFS match a reference
 * tone ±1 dB; gate and limiter act; no clipping on the master with the limiter on).
 */
import { describe, expect, it } from 'vitest';
import { ChannelStrip, Compressor, Eq3, Gate, Limiter, MasterStrip, MeterAccumulator, Suppressor, type DenoiseState, type StripParams } from './dsp';
import { dbToGain, gainToDb, newFilter, type AudioFilter } from './model';

const FS = 48_000;
const N = 128;

function sine(freq: number, peakDb: number, seconds: number, phase = 0): Float32Array {
  const a = dbToGain(peakDb);
  const out = new Float32Array(Math.round(seconds * FS));
  for (let i = 0; i < out.length; i++) out[i] = a * Math.sin(phase + (2 * Math.PI * freq * i) / FS);
  return out;
}

/** Runs `signal` (mono) block by block through a filter stage; returns the processed copy. */
function run(stage: { process(ch: Float32Array[], count: number, n: number): void }, signal: Float32Array): Float32Array {
  const out = new Float32Array(signal.length);
  for (let at = 0; at < signal.length; at += N) {
    const block = signal.slice(at, at + N);
    stage.process([block], 1, block.length);
    out.set(block, at);
  }
  return out;
}

const peakDb = (x: Float32Array, from = 0, to = x.length) => {
  let p = 0;
  for (let i = Math.round(from); i < Math.min(x.length, Math.round(to)); i++) p = Math.max(p, Math.abs(x[i]!));
  return gainToDb(p);
};

const rmsDb = (x: Float32Array, from = 0, to = x.length) => {
  let s = 0;
  for (let i = Math.round(from); i < to; i++) s += x[i]! * x[i]!;
  return 10 * Math.log10(s / (to - Math.round(from)));
};

const strip = (p: Partial<StripParams> = {}): StripParams => ({ inputGain: 1, volume: 1, muted: false, toProgram: true, toMonitor: false, pan: 0, mono: false, delaySamples: 0, filters: [], ...p });

/** Runs a mono signal through a channel strip; returns program L, program R, monitor L. */
function runStrip(s: ChannelStrip, signal: Float32Array): { l: Float32Array; r: Float32Array; mon: Float32Array } {
  const l = new Float32Array(signal.length);
  const r = new Float32Array(signal.length);
  const mon = new Float32Array(signal.length);
  for (let at = 0; at < signal.length; at += N) {
    const input = signal.subarray(at, at + N);
    const program = [new Float32Array(N), new Float32Array(N)];
    const monitor = [new Float32Array(N), new Float32Array(N)];
    s.process([input], program, monitor, input.length);
    l.set(program[0]!.subarray(0, input.length), at);
    r.set(program[1]!.subarray(0, input.length), at);
    mon.set(monitor[0]!.subarray(0, input.length), at);
  }
  return { l, r, mon };
}

describe('meter', () => {
  it('reads a −18 dBFS reference tone within ±1 dB (peak −18, RMS −21)', () => {
    const m = new MeterAccumulator();
    const x = sine(1000, -18, 0.05);
    m.add(x, x, x.length);
    const r = m.take();
    expect(Math.abs(gainToDb(r.peak[0]) - -18)).toBeLessThan(0.1);
    expect(Math.abs(gainToDb(r.rms[0]) - -21.01)).toBeLessThan(1);
    expect(r.clip).toBe(false);
    expect(m.samples).toBe(0);
  });

  it('flags full scale as clipping', () => {
    const m = new MeterAccumulator();
    const x = sine(100, 0, 0.02);
    m.add(x, x, x.length);
    expect(m.take().clip).toBe(true);
  });
});

describe('noise gate', () => {
  const gate = (p: Partial<Record<string, number>> = {}) => {
    const g = new Gate(FS);
    g.set({ ...newFilter('gate', 'g'), ...p } as AudioFilter);
    return g;
  };

  it('stays closed below the open level and opens above it (attack 25 ms)', () => {
    expect(peakDb(run(gate(), sine(440, -40, 0.5)))).toBe(-Infinity);
    // After the attack the tone passes unchanged.
    expect(Math.abs(peakDb(run(gate(), sine(440, -12, 0.5)), FS * 0.1) - -12)).toBeLessThan(0.1);
  });

  it('holds 200 ms after the level fell, then releases over 150 ms', () => {
    const g = gate();
    const x = new Float32Array(FS);
    x.set(sine(440, -12, 0.5), 0);
    x.set(sine(440, -45, 0.5), FS / 2);
    const y = run(g, x);
    // Within the hold time the quiet tail still passes; after hold + release it is gone.
    expect(Math.abs(peakDb(y, FS * 0.55, FS * 0.65) - -45)).toBeLessThan(0.5);
    expect(peakDb(y, FS * 0.9, FS)).toBe(-Infinity);
    expect(g.reduction).toBe(-Infinity);
  });
});

describe('compressor', () => {
  it('reduces a level 12 dB over the threshold by 12·(1 − 1/ratio)', () => {
    const c = new Compressor(FS);
    c.set({ ...newFilter('compressor', 'c'), ratio: 4, thresholdDb: -24, attackMs: 1, releaseMs: 50, outputDb: 0 } as AudioFilter);
    const y = run(c, sine(1000, -12, 1));
    // 12 dB over, ratio 4 → 9 dB less (the peak envelope rides slightly below the peak: ±1 dB).
    expect(Math.abs(peakDb(y, FS * 0.5) - -21)).toBeLessThan(1);
    expect(c.reduction).toBeLessThan(-7);
  });

  it('leaves a signal under the threshold alone and adds the output gain', () => {
    const c = new Compressor(FS);
    c.set({ ...newFilter('compressor', 'c'), thresholdDb: -6, outputDb: 3 } as AudioFilter);
    expect(Math.abs(peakDb(run(c, sine(1000, -20, 0.3)), FS * 0.1) - -17)).toBeLessThan(0.1);
  });
});

describe('limiter', () => {
  it('never lets a sample past its ceiling', () => {
    const l = new Limiter(FS);
    l.set({ ...newFilter('limiter', 'l'), thresholdDb: -6, releaseMs: 60 } as AudioFilter);
    // A +6 dBFS burst: 12 dB over the ceiling.
    expect(peakDb(run(l, sine(200, 6, 0.3)))).toBeLessThanOrEqual(-6 + 1e-4);
  });
});

describe('3-band EQ', () => {
  it('lifts the mid band at 1 kHz by its gain and leaves 100 Hz nearly alone', () => {
    const eq = (midDb: number) => {
      const e = new Eq3(FS);
      e.set({ ...newFilter('eq', 'e'), midDb } as AudioFilter);
      return e;
    };
    expect(Math.abs(rmsDb(run(eq(6), sine(1000, -20, 0.5)), FS * 0.1) - (-23.01 + 6))).toBeLessThan(0.5);
    expect(Math.abs(rmsDb(run(eq(6), sine(100, -20, 0.5)), FS * 0.1) - -23.01)).toBeLessThan(1);
  });
});

describe('noise suppression stage', () => {
  it('passes audio unchanged until the engine runs, then processes 480-sample frames with 10 ms delay', () => {
    let ready = false;
    const frames: number[] = [];
    const state: DenoiseState = {
      process(frame) {
        frames.push(frame.length);
        frame.fill(0);
        return 0.25;
      },
      destroy() {},
    };
    const s = new Suppressor(() => (ready ? state : null));
    expect(Math.abs(peakDb(run(s, sine(440, -20, 0.01))) - -20)).toBeLessThan(0.1);
    expect(s.running).toBe(false);
    ready = true;
    const y = run(s, sine(440, -20, 0.05));
    expect(s.running).toBe(true);
    expect(frames.length).toBeGreaterThan(3);
    expect(frames.every((n) => n === 480)).toBe(true);
    // The fake engine silences everything; before it, the first 10 ms are the delay (zeros).
    expect(peakDb(y)).toBe(-Infinity);
    expect(s.voice).toBe(0.25);
  });
});

describe('channel strip', () => {
  it('applies gain, fader, balance and mute; a mono input reaches both sides', () => {
    const s = new ChannelStrip(FS);
    s.set(strip({ inputGain: dbToGain(6), volume: dbToGain(-6) }));
    const x = sine(1000, -20, 0.2);
    let o = runStrip(s, x);
    expect(Math.abs(peakDb(o.l, N * 4) - -20)).toBeLessThan(0.1);
    expect(Math.abs(peakDb(o.r, N * 4) - -20)).toBeLessThan(0.1);
    s.set(strip({ pan: 1 }));
    o = runStrip(s, x);
    expect(peakDb(o.l, N * 4)).toBe(-Infinity);
    expect(Math.abs(peakDb(o.r, N * 4) - -20)).toBeLessThan(0.1);
    s.meter.take();
    s.set(strip({ muted: true }));
    o = runStrip(s, x);
    expect(peakDb(o.l, N)).toBe(-Infinity);
    // The meter still shows the level of a muted channel (greyed in the UI).
    expect(gainToDb(s.meter.take().peak[0])).toBeGreaterThan(-21);
  });

  it('routes by monitoring mode: monitor only leaves the program silent', () => {
    const s = new ChannelStrip(FS);
    s.set(strip({ toProgram: false, toMonitor: true }));
    const o = runStrip(s, sine(500, -10, 0.1));
    expect(peakDb(o.l, N)).toBe(-Infinity);
    expect(Math.abs(peakDb(o.mon, N) - -10)).toBeLessThan(0.1);
  });

  it('delays by the sync offset', () => {
    const s = new ChannelStrip(FS);
    s.set(strip({ delaySamples: 480 }));
    const x = new Float32Array(N * 8);
    x[0] = 0.5;
    expect(runStrip(s, x).l.indexOf(0.5)).toBe(480);
  });

  it('keeps a filter’s state when only its parameters change', () => {
    const s = new ChannelStrip(FS);
    const g = newFilter('gate', 'g1') as AudioFilter;
    s.set(strip({ filters: [g] }));
    runStrip(s, sine(440, -10, 0.2));
    expect(s.activity().g1).toBeCloseTo(0, 3);
    s.set(strip({ filters: [{ ...g, releaseMs: 300 } as AudioFilter] }));
    expect(s.activity().g1).toBeCloseTo(0, 3);
    // A filter turned off stops acting and reports nothing.
    s.set(strip({ filters: [{ ...g, on: false } as AudioFilter] }));
    expect(s.activity().g1).toBeUndefined();
  });
});

describe('master', () => {
  it('limits the summed program to its ceiling (no clipping on air)', () => {
    const m = new MasterStrip(FS);
    m.set({ volume: 1, limiter: true, limitDb: -1 });
    const x = sine(300, 4, 0.3);
    let peak = -Infinity;
    for (let at = 0; at < x.length; at += N) {
      const block = x.subarray(at, at + N);
      const out = [new Float32Array(N), new Float32Array(N)];
      m.process([block, block], out, block.length);
      peak = Math.max(peak, peakDb(out[0]!), peakDb(out[1]!));
    }
    expect(peak).toBeLessThanOrEqual(-1 + 1e-4);
    expect(m.reduction).toBeLessThan(-4);
    expect(m.meter.take().clip).toBe(false);
  });
});
