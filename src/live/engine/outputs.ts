/**
 * Rules of the encoded outputs (dual output, 1.0.0 package M), pure and allocation-free where the
 * frame loop calls them: which clock frames an output with a lower frame rate takes, the H.264
 * level of a frame size, and the fallback when the encoders cannot keep up (docs/livestream/PLAN.md
 * §12.2 "M acceptance": reduce the secondary output to 720p, then stop it).
 */
import type { VideoSettings } from '../encode';

/** H.264 profile and level for a frame size and rate (Main 3.1 up to 720p30, as the presets of `encode.ts`). */
export function codecFor(width: number, height: number, fps: number): string {
  const frame = Math.ceil(width / 16) * Math.ceil(height / 16);
  const rate = frame * fps;
  if (frame <= 3600 && rate <= 108_000) return 'avc1.4d401f';
  if (frame <= 8192 && rate <= 245_760) return 'avc1.640028';
  if (frame <= 8704 && rate <= 522_240) return 'avc1.64002a';
  return 'avc1.640033';
}

/**
 * The frame of an output running at `outputFps` that clock frame `index` (clock at `clockFps`)
 * falls into. An output encodes a clock frame only when this number moves on, so a 30 fps output
 * next to a 60 fps one takes every second frame, and frames of its own rate that the clock skipped
 * show up as a jump of more than one.
 */
export function outputFrameSlot(index: number, clockFps: number, outputFps: number): number {
  if (outputFps >= clockFps) return index;
  return Math.floor((index * outputFps) / clockFps);
}

/** In one second, an output that drops more than this share of its frames lags … */
export const LAG_RATIO = 0.05;
/** … and at least this many. */
export const LAG_MIN_DROPS = 2;
/**
 * Lagging for this many seconds in a row starts the next fallback step. The seconds are counted
 * by the stats clock, so a stall of just over 2 s can touch three of them; four need a real lag.
 */
export const LAG_SECONDS = 4;
/** Lag within this time after going live or after the previous step does not count. */
export const LAG_GRACE_MS = 5000;
/** The secondary output is first reduced to this shorter side. */
export const REDUCED_SHORT_SIDE = 720;

/** Whether an output lags, from its encoded and dropped frames of the last second. */
export function lagging(encoded: number, dropped: number): boolean {
  return dropped >= LAG_MIN_DROPS && dropped > LAG_RATIO * (encoded + dropped);
}

export interface LagStep {
  /** Index of the output to degrade (never 0: the primary output goes on as it is). */
  index: number;
  action: 'reduce' | 'stop';
}

/**
 * The next fallback step for outputs that keep lagging: the last output still encoded after the
 * primary one is reduced to 720p, or stopped when it is 720p or smaller already. Null when only
 * the primary output is left.
 */
export function lagStep(outputs: readonly { active: boolean; width: number; height: number }[]): LagStep | null {
  for (let i = outputs.length - 1; i > 0; i--) {
    const o = outputs[i]!;
    if (!o.active) continue;
    return { index: i, action: Math.min(o.width, o.height) > REDUCED_SHORT_SIDE ? 'reduce' : 'stop' };
  }
  return null;
}

/**
 * `v` reduced to a shorter side of `REDUCED_SHORT_SIDE` (even sides, same aspect within rounding,
 * same frame rate), the bitrate scaled with the side length; unchanged when it is that small.
 */
export function reducedVideo(v: VideoSettings): VideoSettings {
  const short = Math.min(v.width, v.height);
  if (short <= REDUCED_SHORT_SIDE) return v;
  const scale = REDUCED_SHORT_SIDE / short;
  const even = (n: number) => Math.max(2, 2 * Math.round((n * scale) / 2));
  const width = even(v.width);
  const height = even(v.height);
  return { width, height, fps: v.fps, kbps: Math.max(1000, Math.round((v.kbps * scale) / 100) * 100), codec: codecFor(width, height, v.fps) };
}

/** Rebuilds of one encoder allowed within `RECOVERY_WINDOW_MS` before it counts as failed for good. */
export const MAX_RECOVERIES = 3;
export const RECOVERY_WINDOW_MS = 10 * 60_000;
/** An encoder with a full queue that hands out nothing for this long has stalled: it is rebuilt. */
export const ENCODER_STALL_MS = 3000;

/**
 * Rebuilds left for one encoder (QA1 #4): each encoder (every video output, the audio) has its own,
 * and a rebuild counts only for `RECOVERY_WINDOW_MS`, so a service of hours survives a transient
 * failure now and then while an encoder that keeps failing still gives up.
 */
export class RecoveryBudget {
  private times: number[] = [];

  /** Takes one rebuild at `now`; false when `MAX_RECOVERIES` were taken within the window. */
  take(now: number): boolean {
    this.times = this.times.filter((t) => now - t < RECOVERY_WINDOW_MS);
    if (this.times.length >= MAX_RECOVERIES) return false;
    this.times.push(now);
    return true;
  }

  reset(): void {
    this.times = [];
  }
}
