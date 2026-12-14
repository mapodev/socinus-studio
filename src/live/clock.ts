/**
 * Session clock of the compositor (docs/livestream/PLAN.md §6.2 "Clock and sync"). The worker owns
 * the frame clock: `setTimeout`, corrected against the origin at every frame (not
 * `requestAnimationFrame`, which stops in hidden windows). Frames that are already late are
 * skipped and counted, so video timestamps stay on the wall clock. Audio timestamps come from
 * sample counts, anchored once to the wall clock. Times are absolute milliseconds
 * (`performance.timeOrigin + performance.now()`), the same in window and worker.
 */

/** Absolute time in milliseconds, comparable between the window and its workers. */
export function nowMs(): number {
  return performance.timeOrigin + performance.now();
}

/** Timestamp of frame `index` in microseconds since the origin. */
export function frameTimestampUs(index: number, fps: number): number {
  return Math.round((index * 1_000_000) / fps);
}

/** Milliseconds from `now` until frame `index` is due (0 when it is due or late). */
export function frameDelay(now: number, origin: number, fps: number, index: number): number {
  return Math.max(0, origin + (index * 1000) / fps - now);
}

export interface Due {
  /** Frame to render now. */
  index: number;
  /** Frames skipped because the clock is past them. */
  skipped: number;
}

/** The frame to render at `now` when frame `next` was scheduled. */
export function dueFrame(now: number, origin: number, fps: number, next: number): Due {
  const due = Math.floor(((now - origin) * fps) / 1000);
  if (due > next) return { index: due, skipped: due - next };
  return { index: next, skipped: 0 };
}

/** If samples and the wall clock disagree by more than this, the audio clock re-anchors. */
export const AUDIO_RESYNC_MS = 250;

/**
 * Audio timestamps from sample counts. The first block anchors the clock: it was captured one block
 * duration before it arrived. A gap (device change, dropout) larger than `AUDIO_RESYNC_MS` moves
 * the anchor, so audio never drifts away from the video.
 */
export class AudioClock {
  private anchorUs: number | null = null;
  private samples = 0;
  resyncs = 0;

  constructor(
    readonly sampleRate: number,
    private readonly originMs: number,
  ) {}

  /** Timestamp (µs since the origin) of a block of `frames` samples that arrived at `arrivalMs`. */
  stamp(arrivalMs: number, frames: number): number {
    const blockUs = (frames * 1_000_000) / this.sampleRate;
    const wallUs = (arrivalMs - this.originMs) * 1000 - blockUs;
    if (this.anchorUs === null) {
      this.anchorUs = wallUs;
      this.samples = 0;
    }
    let ts = this.anchorUs + (this.samples * 1_000_000) / this.sampleRate;
    if (Math.abs(ts - wallUs) > AUDIO_RESYNC_MS * 1000) {
      this.anchorUs = wallUs;
      this.samples = 0;
      this.resyncs += 1;
      ts = wallUs;
    }
    this.samples += frames;
    return Math.max(0, Math.round(ts));
  }
}
