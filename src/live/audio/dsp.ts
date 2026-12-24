/**
 * Signal processing of the audio mixer (package H), run in the AudioWorklet (`worklet.ts`), never
 * on the main thread. Pure classes over `Float32Array` blocks, so the tests drive them with
 * synthetic signals.
 *
 * A channel strip: input gain → filters in their order (noise suppression, noise gate,
 * compressor, limiter, gain, 3-band EQ) → stereo (mono inputs on both sides, optional mono
 * downmix) → sync delay → balance and fader → meter → program and monitor sends (mute, monitoring
 * mode, solo). The master: fader → limiter → meter.
 */
import { dbToGain, type AudioFilter, type FilterOf } from './model';

/** One noise-suppression state (RNNoise: 480 samples at 48 kHz, values in the int16 range). */
export interface DenoiseState {
  /** Denoises `frame` in place; returns the voice probability 0…1. */
  process(frame: Float32Array): number;
  destroy(): void;
}

/** Makes denoise states; null while the engine is not loaded (the filter passes audio through). */
export type DenoiseFactory = () => DenoiseState | null;

export const DENOISE_FRAME = 480;

// ---------------------------------------------------------------------------------------------
// Meter.

export interface MeterReading {
  /** Linear peak per side (0…; above 1 clips). */
  peak: [number, number];
  /** Linear RMS per side. */
  rms: [number, number];
  /** A sample at or above full scale since the last reading. */
  clip: boolean;
}

/** Collects peak, RMS and clipping of a stereo signal between two readings. */
export class MeterAccumulator {
  private peak: [number, number] = [0, 0];
  private sum: [number, number] = [0, 0];
  private count = 0;
  private clip = false;

  add(l: Float32Array, r: Float32Array, n: number): void {
    let pl = this.peak[0];
    let pr = this.peak[1];
    let sl = 0;
    let sr = 0;
    for (let i = 0; i < n; i++) {
      const a = l[i]!;
      const b = r[i]!;
      const aa = a < 0 ? -a : a;
      const bb = b < 0 ? -b : b;
      if (aa > pl) pl = aa;
      if (bb > pr) pr = bb;
      sl += a * a;
      sr += b * b;
    }
    this.peak = [pl, pr];
    this.sum[0] += sl;
    this.sum[1] += sr;
    this.count += n;
    if (pl >= 0.999 || pr >= 0.999) this.clip = true;
  }

  get samples(): number {
    return this.count;
  }

  take(): MeterReading {
    const n = Math.max(1, this.count);
    const r: MeterReading = { peak: this.peak, rms: [Math.sqrt(this.sum[0] / n), Math.sqrt(this.sum[1] / n)], clip: this.clip };
    this.peak = [0, 0];
    this.sum = [0, 0];
    this.count = 0;
    this.clip = false;
    return r;
  }
}

// ---------------------------------------------------------------------------------------------
// Filters. Each processes `count` channels of `n` samples in place; detection is linked over all
// channels (a stereo signal is never pulled apart).

export interface Stage {
  readonly kind: AudioFilter['kind'];
  /** Gain reduction right now in dB (≤ 0; a closed gate −Infinity), for the settings view. */
  readonly reduction: number;
  set(f: AudioFilter): void;
  process(ch: Float32Array[], count: number, n: number): void;
  dispose?(): void;
}

const coef = (ms: number, fs: number) => (ms <= 0 ? 0 : Math.exp(-1 / ((ms / 1000) * fs)));

/** Peak of sample `i` over the channels. */
function linkedLevel(ch: Float32Array[], count: number, i: number): number {
  let lvl = 0;
  for (let c = 0; c < count; c++) {
    const v = ch[c]![i]!;
    const a = v < 0 ? -v : v;
    if (a > lvl) lvl = a;
  }
  return lvl;
}

/**
 * Noise gate like OBS's: opens when the level rises above `openDb`, closes when it falls below
 * `closeDb`; fades in over `attackMs`, holds for `holdMs`, then fades out over `releaseMs`.
 * The level is a peak envelope with a 10 ms decay, so a gate does not chatter on a waveform.
 */
export class Gate implements Stage {
  readonly kind = 'gate';
  private open = 0;
  private close = 0;
  private attackStep = 1;
  private releaseStep = 1;
  private holdSamples = 0;
  private readonly envDecay: number;
  private env = 0;
  private gain = 0;
  private held = 0;
  private isOpen = false;

  constructor(private readonly fs: number) {
    this.envDecay = coef(10, fs);
  }

  get reduction(): number {
    return this.gain > 0 ? 20 * Math.log10(this.gain) : -Infinity;
  }

  set(f: AudioFilter): void {
    const g = f as FilterOf<'gate'>;
    this.open = dbToGain(g.openDb);
    this.close = Math.min(this.open, dbToGain(g.closeDb));
    this.attackStep = 1 / Math.max(1, (g.attackMs / 1000) * this.fs);
    this.releaseStep = 1 / Math.max(1, (g.releaseMs / 1000) * this.fs);
    this.holdSamples = (g.holdMs / 1000) * this.fs;
  }

  process(ch: Float32Array[], count: number, n: number): void {
    for (let i = 0; i < n; i++) {
      const lvl = linkedLevel(ch, count, i);
      this.env = lvl > this.env ? lvl : this.env * this.envDecay;
      if (!this.isOpen && this.env >= this.open) this.isOpen = true;
      else if (this.isOpen && this.env < this.close) {
        this.isOpen = false;
        this.held = 0;
      }
      if (this.isOpen) this.gain = Math.min(1, this.gain + this.attackStep);
      else if (this.held < this.holdSamples) this.held += 1;
      else this.gain = Math.max(0, this.gain - this.releaseStep);
      const g = this.gain;
      if (g !== 1) for (let c = 0; c < count; c++) ch[c]![i]! *= g;
    }
  }
}

/** Feed-forward compressor: peak envelope with attack/release, ratio above the threshold, make-up gain. */
export class Compressor implements Stage {
  readonly kind = 'compressor';
  private threshold = 0;
  private slope = 0;
  private attack = 0;
  private release = 0;
  private makeup = 1;
  private env = 0;
  private gr = 0;

  constructor(private readonly fs: number) {}

  get reduction(): number {
    return this.gr;
  }

  set(f: AudioFilter): void {
    const c = f as FilterOf<'compressor'>;
    this.threshold = c.thresholdDb;
    this.slope = 1 - 1 / Math.max(1, c.ratio);
    this.attack = coef(c.attackMs, this.fs);
    this.release = coef(c.releaseMs, this.fs);
    this.makeup = dbToGain(c.outputDb);
  }

  process(ch: Float32Array[], count: number, n: number): void {
    let deepest = 0;
    for (let i = 0; i < n; i++) {
      const lvl = linkedLevel(ch, count, i);
      const k = lvl > this.env ? this.attack : this.release;
      this.env = k * this.env + (1 - k) * lvl;
      let g = this.makeup;
      if (this.env > 1e-6) {
        const over = 20 * Math.log10(this.env) - this.threshold;
        if (over > 0) {
          const gr = -over * this.slope;
          if (gr < deepest) deepest = gr;
          g *= Math.pow(10, gr / 20);
        }
      }
      if (g !== 1) for (let c = 0; c < count; c++) ch[c]![i]! *= g;
    }
    this.gr = deepest;
  }
}

/**
 * Peak limiter without look-ahead: the envelope follows a rising peak at once, so no sample ever
 * leaves above the ceiling (|x| ≤ envelope ⇒ |x|·ceiling/envelope ≤ ceiling); it recovers over
 * `releaseMs`.
 */
export class Limiter implements Stage {
  readonly kind = 'limiter';
  private ceiling = 1;
  private release = 0;
  private env = 0;
  private gr = 0;

  constructor(private readonly fs: number) {}

  get reduction(): number {
    return this.gr;
  }

  set(f: AudioFilter): void {
    const l = f as FilterOf<'limiter'>;
    this.configure(l.thresholdDb, l.releaseMs);
  }

  configure(ceilingDb: number, releaseMs: number): void {
    this.ceiling = dbToGain(ceilingDb);
    this.release = coef(releaseMs, this.fs);
  }

  process(ch: Float32Array[], count: number, n: number): void {
    let lowest = 1;
    const ceiling = this.ceiling;
    for (let i = 0; i < n; i++) {
      const lvl = linkedLevel(ch, count, i);
      this.env = lvl > this.env ? lvl : this.release * this.env + (1 - this.release) * lvl;
      if (this.env > ceiling) {
        const g = ceiling / this.env;
        if (g < lowest) lowest = g;
        for (let c = 0; c < count; c++) ch[c]![i]! *= g;
      }
    }
    this.gr = lowest < 1 ? 20 * Math.log10(lowest) : 0;
  }
}

/** A fixed gain. */
export class GainStage implements Stage {
  readonly kind = 'gain';
  readonly reduction = 0;
  private g = 1;

  set(f: AudioFilter): void {
    this.g = dbToGain((f as FilterOf<'gain'>).gainDb);
  }

  process(ch: Float32Array[], count: number, n: number): void {
    const g = this.g;
    if (g === 1) return;
    for (let c = 0; c < count; c++) {
      const x = ch[c]!;
      for (let i = 0; i < n; i++) x[i]! *= g;
    }
  }
}

/** Biquad (RBJ cookbook), one state per channel; transposed direct form II. */
export class Biquad {
  private b0 = 1;
  private b1 = 0;
  private b2 = 0;
  private a1 = 0;
  private a2 = 0;
  private readonly z1 = [0, 0];
  private readonly z2 = [0, 0];

  /** `type` low shelf, peaking or high shelf at `freq` Hz with `gainDb`. */
  configure(type: 'lowshelf' | 'peaking' | 'highshelf', freq: number, gainDb: number, q: number, fs: number): void {
    const A = Math.pow(10, gainDb / 40);
    const w = (2 * Math.PI * Math.min(freq, fs * 0.45)) / fs;
    const cos = Math.cos(w);
    const sin = Math.sin(w);
    let b0: number, b1: number, b2: number, a0: number, a1: number, a2: number;
    if (type === 'peaking') {
      const alpha = sin / (2 * q);
      b0 = 1 + alpha * A;
      b1 = -2 * cos;
      b2 = 1 - alpha * A;
      a0 = 1 + alpha / A;
      a1 = -2 * cos;
      a2 = 1 - alpha / A;
    } else {
      // Shelf slope S = 1.
      const alpha = (sin / 2) * Math.SQRT2;
      const sq = 2 * Math.sqrt(A) * alpha;
      if (type === 'lowshelf') {
        b0 = A * (A + 1 - (A - 1) * cos + sq);
        b1 = 2 * A * (A - 1 - (A + 1) * cos);
        b2 = A * (A + 1 - (A - 1) * cos - sq);
        a0 = A + 1 + (A - 1) * cos + sq;
        a1 = -2 * (A - 1 + (A + 1) * cos);
        a2 = A + 1 + (A - 1) * cos - sq;
      } else {
        b0 = A * (A + 1 + (A - 1) * cos + sq);
        b1 = -2 * A * (A - 1 + (A + 1) * cos);
        b2 = A * (A + 1 + (A - 1) * cos - sq);
        a0 = A + 1 - (A - 1) * cos + sq;
        a1 = 2 * (A - 1 - (A + 1) * cos);
        a2 = A + 1 - (A - 1) * cos - sq;
      }
    }
    this.b0 = b0 / a0;
    this.b1 = b1 / a0;
    this.b2 = b2 / a0;
    this.a1 = a1 / a0;
    this.a2 = a2 / a0;
  }

  process(x: Float32Array, c: number, n: number): void {
    let z1 = this.z1[c]!;
    let z2 = this.z2[c]!;
    const { b0, b1, b2, a1, a2 } = this;
    for (let i = 0; i < n; i++) {
      const v = x[i]!;
      const y = b0 * v + z1;
      z1 = b1 * v - a1 * y + z2;
      z2 = b2 * v - a2 * y;
      x[i] = y;
    }
    // Denormals would slow the audio thread down on silence.
    this.z1[c] = Math.abs(z1) < 1e-20 ? 0 : z1;
    this.z2[c] = Math.abs(z2) < 1e-20 ? 0 : z2;
  }
}

/** 3-band EQ: low shelf at 200 Hz, peaking at 1 kHz (Q 0.9), high shelf at 5 kHz. */
export class Eq3 implements Stage {
  readonly kind = 'eq';
  readonly reduction = 0;
  private readonly bands = [new Biquad(), new Biquad(), new Biquad()];
  private active = [false, false, false];

  constructor(private readonly fs: number) {}

  set(f: AudioFilter): void {
    const e = f as FilterOf<'eq'>;
    this.bands[0]!.configure('lowshelf', 200, e.lowDb, 0.7, this.fs);
    this.bands[1]!.configure('peaking', 1000, e.midDb, 0.9, this.fs);
    this.bands[2]!.configure('highshelf', 5000, e.highDb, 0.7, this.fs);
    this.active = [e.lowDb !== 0, e.midDb !== 0, e.highDb !== 0];
  }

  process(ch: Float32Array[], count: number, n: number): void {
    for (let b = 0; b < 3; b++) {
      if (!this.active[b]) continue;
      for (let c = 0; c < count; c++) this.bands[b]!.process(ch[c]!, c, n);
    }
  }
}

/**
 * Noise suppression with RNNoise: 480-sample frames per channel, so the filter delays by 10 ms.
 * Until the engine is loaded (or where it cannot load) audio passes unchanged and undelayed.
 */
export class Suppressor implements Stage {
  readonly kind = 'suppress';
  readonly reduction = 0;
  private states: (DenoiseState | null)[] = [];
  private readonly inFrames: Float32Array[] = [];
  private readonly outFrames: Float32Array[] = [];
  private pos = 0;
  /** Voice probability of the last frame (0…1). */
  voice = 0;

  constructor(private readonly factory: DenoiseFactory) {}

  set(): void {}

  /** Whether the engine runs (false: passing through). */
  get running(): boolean {
    return this.states.length > 0 && this.states.every((s) => s !== null);
  }

  private ensure(count: number): boolean {
    while (this.states.length < count) {
      const s = this.factory();
      if (!s) return false;
      this.states.push(s);
      this.inFrames.push(new Float32Array(DENOISE_FRAME));
      this.outFrames.push(new Float32Array(DENOISE_FRAME));
    }
    return true;
  }

  process(ch: Float32Array[], count: number, n: number): void {
    if (!this.ensure(count)) return;
    let pos = this.pos;
    for (let i = 0; i < n; i++) {
      for (let c = 0; c < count; c++) {
        const x = ch[c]!;
        const y = this.outFrames[c]![pos]!;
        this.inFrames[c]![pos] = x[i]! * 32768;
        x[i] = y / 32768;
      }
      pos += 1;
      if (pos === DENOISE_FRAME) {
        pos = 0;
        for (let c = 0; c < count; c++) {
          const frame = this.inFrames[c]!;
          this.voice = this.states[c]!.process(frame);
          this.outFrames[c]!.set(frame);
        }
      }
    }
    this.pos = pos;
  }

  dispose(): void {
    for (const s of this.states) s?.destroy();
    this.states = [];
  }
}

export function makeStage(f: AudioFilter, fs: number, denoise: DenoiseFactory): Stage {
  switch (f.kind) {
    case 'gate':
      return new Gate(fs);
    case 'compressor':
      return new Compressor(fs);
    case 'limiter':
      return new Limiter(fs);
    case 'gain':
      return new GainStage();
    case 'eq':
      return new Eq3(fs);
    case 'suppress':
      return new Suppressor(denoise);
  }
}

// ---------------------------------------------------------------------------------------------
// Channel strip and master bus.

/** What the window resolves from a channel for its strip (linear gains, routing, samples). */
export interface StripParams {
  /** Input gain × the source's own level, linear. */
  inputGain: number;
  /** Fader, linear. */
  volume: number;
  muted: boolean;
  /** Goes to the stream (not "monitor only"). */
  toProgram: boolean;
  /** Goes to the monitor (monitoring on, or soloed). */
  toMonitor: boolean;
  pan: number;
  mono: boolean;
  delaySamples: number;
  filters: AudioFilter[];
}

export const MAX_BLOCK = 4096;

/** Moves `from` to `to` linearly over the block (no zipper noise when a fader moves). */
function ramp(x: Float32Array, n: number, from: number, to: number): void {
  if (from === to) {
    if (to === 1) return;
    for (let i = 0; i < n; i++) x[i]! *= to;
    return;
  }
  const step = (to - from) / n;
  let g = from;
  for (let i = 0; i < n; i++) {
    g += step;
    x[i]! *= g;
  }
}

export class ChannelStrip {
  private params: StripParams = { inputGain: 1, volume: 1, muted: false, toProgram: true, toMonitor: false, pan: 0, mono: false, delaySamples: 0, filters: [] };
  private stages: { id: string; on: boolean; stage: Stage }[] = [];
  private readonly work = [new Float32Array(MAX_BLOCK), new Float32Array(MAX_BLOCK)];
  private delay: Float32Array[] = [new Float32Array(0), new Float32Array(0)];
  private delayPos = 0;
  private lastProgram = 1;
  private lastMonitor = 0;
  private lastL = 1;
  private lastR = 1;
  readonly meter = new MeterAccumulator();

  constructor(
    private readonly fs: number,
    private readonly denoise: DenoiseFactory = () => null,
  ) {}

  /** New parameters; filters keep their state (envelopes, RNNoise) when only their values change. */
  set(p: StripParams): void {
    const old = new Map(this.stages.map((s) => [s.id, s]));
    this.stages = p.filters.map((f) => {
      const was = old.get(f.id);
      const stage = was && was.stage.kind === f.kind ? was.stage : makeStage(f, this.fs, this.denoise);
      old.delete(f.id);
      stage.set(f);
      return { id: f.id, on: f.on, stage };
    });
    for (const s of old.values()) s.stage.dispose?.();
    if (p.delaySamples !== this.params.delaySamples || this.delay[0]!.length === 0) {
      const size = p.delaySamples + MAX_BLOCK;
      this.delay = [new Float32Array(size), new Float32Array(size)];
      this.delayPos = 0;
    }
    this.params = p;
  }

  /** Gain reduction per filter id (dB, ≤ 0) and the voice probability of noise suppression. */
  activity(): Record<string, number> {
    const out: Record<string, number> = {};
    for (const s of this.stages) if (s.on) out[s.id] = s.stage.kind === 'suppress' ? (s.stage as Suppressor).voice : s.stage.reduction;
    return out;
  }

  /** Whether a noise suppression filter is on but its engine is not running. */
  get suppressionWaiting(): boolean {
    return this.stages.some((s) => s.on && s.stage.kind === 'suppress' && !(s.stage as Suppressor).running);
  }

  /**
   * Processes one block: `input` 0 (silence), 1 or 2 channels; `program` and `monitor` stereo
   * outputs of `n` samples (written whole).
   */
  process(input: readonly Float32Array[], program: Float32Array[], monitor: Float32Array[], n: number): void {
    const p = this.params;
    const count = input.length >= 2 ? 2 : 1;
    const [w0, w1] = this.work as [Float32Array, Float32Array];
    if (input.length === 0) w0.fill(0, 0, n);
    else w0.set(input[0]!.subarray(0, n));
    if (count === 2) w1.set(input[1]!.subarray(0, n));
    if (p.inputGain !== 1) for (let c = 0; c < count; c++) for (let i = 0; i < n; i++) this.work[c]![i]! *= p.inputGain;
    for (const s of this.stages) if (s.on) s.stage.process(this.work, count, n);

    // Stereo: a mono input on both sides; optional downmix.
    if (count === 1) w1.set(w0.subarray(0, n));
    else if (p.mono) {
      for (let i = 0; i < n; i++) {
        const m = (w0[i]! + w1[i]!) * 0.5;
        w0[i] = m;
        w1[i] = m;
      }
    }

    if (p.delaySamples > 0) this.applyDelay(n);

    // Balance and fader.
    const gl = p.volume * (p.pan > 0 ? 1 - p.pan : 1);
    const gr = p.volume * (p.pan < 0 ? 1 + p.pan : 1);
    ramp(w0, n, this.lastL, gl);
    ramp(w1, n, this.lastR, gr);
    this.lastL = gl;
    this.lastR = gr;
    this.meter.add(w0, w1, n);

    const toProgram = p.muted || !p.toProgram ? 0 : 1;
    const toMonitor = p.muted || !p.toMonitor ? 0 : 1;
    this.send(program, n, this.lastProgram, toProgram);
    this.send(monitor, n, this.lastMonitor, toMonitor);
    this.lastProgram = toProgram;
    this.lastMonitor = toMonitor;
  }

  private send(out: Float32Array[], n: number, from: number, to: number): void {
    for (let c = 0; c < 2; c++) {
      const o = out[c];
      if (!o) continue;
      if (from === 0 && to === 0) {
        o.fill(0, 0, n);
        continue;
      }
      o.set(this.work[c]!.subarray(0, n));
      ramp(o, n, from, to);
    }
  }

  private applyDelay(n: number): void {
    const d = this.params.delaySamples;
    const size = this.delay[0]!.length;
    for (let c = 0; c < 2; c++) {
      const buf = this.delay[c]!;
      const x = this.work[c]!;
      let w = this.delayPos;
      for (let i = 0; i < n; i++) {
        buf[w] = x[i]!;
        let r = w - d;
        if (r < 0) r += size;
        x[i] = buf[r]!;
        w += 1;
        if (w === size) w = 0;
      }
    }
    this.delayPos = (this.delayPos + n) % size;
  }

  dispose(): void {
    for (const s of this.stages) s.stage.dispose?.();
    this.stages = [];
  }
}

export interface MasterParams {
  volume: number;
  limiter: boolean;
  limitDb: number;
}

/** The program bus: fader, limiter (instant attack, 50 ms release), meter. */
export class MasterStrip {
  private params: MasterParams = { volume: 1, limiter: true, limitDb: -1 };
  private readonly limiter: Limiter;
  private last = 1;
  readonly meter = new MeterAccumulator();

  constructor(fs: number) {
    this.limiter = new Limiter(fs);
    this.limiter.configure(-1, 50);
  }

  get reduction(): number {
    return this.params.limiter ? this.limiter.reduction : 0;
  }

  set(p: MasterParams): void {
    this.params = p;
    this.limiter.configure(p.limitDb, 50);
  }

  /** `input` stereo (or empty: silence) into `out` (stereo, written whole). */
  process(input: readonly Float32Array[], out: Float32Array[], n: number): void {
    const l = out[0]!;
    const r = out[1]!;
    if (input.length === 0) {
      l.fill(0, 0, n);
      r.fill(0, 0, n);
    } else {
      l.set(input[0]!.subarray(0, n));
      r.set((input[1] ?? input[0]!).subarray(0, n));
    }
    ramp(l, n, this.last, this.params.volume);
    ramp(r, n, this.last, this.params.volume);
    this.last = this.params.volume;
    if (this.params.limiter) this.limiter.process(out, 2, n);
    this.meter.add(l, r, n);
  }
}
