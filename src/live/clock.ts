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

/**
 * Samples that lie this far behind the wall clock for `AUDIO_LAG_WINDOW_MS` of arrivals (a source
 * that stopped and came back, a device clock running slow) move the audio clock forward.
 */
export const AUDIO_RESYNC_MS = 250;
/**
 * How long a lag must last before the clock moves forward: a burst of blocks held back by a stalled
 * window arrives at once and lags only until its last block, so it never moves the clock.
 */
export const AUDIO_LAG_WINDOW_MS = 300;
/**
 * Counted samples that run this far ahead of the wall clock (a device clock running fast) are
 * dropped until the wall clock caught up; the timestamps never step back.
 */
export const AUDIO_AHEAD_MS = 40;
/** Holes in the audio track shorter than this many samples are left (rounding); longer ones get silence. */
const MIN_GAP_FRAMES = 64;
/**
 * Holes up to this long are filled with silence (a recording gives the sample before a hole its
 * whole length); a longer one (the machine slept) stays a hole and only its last second is filled.
 */
const MAX_FILL_US = 10_000_000;

/** Samples to encode: the timestamp of the first one (µs since the origin) and how many. */
export interface AudioSpan {
  tsUs: number;
  frames: number;
}

/** Where a block of real samples goes on the audio track (`AudioClock.place`). */
export interface AudioPlacement {
  /** Leading samples of the block to leave out: their time is covered already (inserted silence, a clock that ran ahead). */
  skip: number;
  /** Timestamp of the first sample kept (µs since the origin). */
  tsUs: number;
  /** Silence to encode before the block so the track has no hole; null when none. */
  gap: AudioSpan | null;
}

/**
 * Audio timestamps from sample counts, on one track that never goes backwards (QA1 #2). The first
 * block of a source anchors the clock: it was captured one block duration before it arrived at the
 * latest. Later blocks follow by their sample count, so late arrivals (a window that stalled and
 * then delivered its blocks at once) keep their true place. Silence inserted for a gap
 * (`silence`) covers its time: real blocks that arrive later for the same time are trimmed or
 * dropped instead of being laid over it. A clock running ahead of the wall clock goes back by
 * dropping the samples it overlaps; a lasting lag moves it forward (the hole gets silence).
 */
export class AudioClock {
  /** Time (µs since the origin) of counted sample 0 of the current source; null until its first block. */
  private anchorUs: number | null = null;
  /** Counted position of the next real block. */
  private samples = 0;
  /** End (µs) of everything handed out so far, real samples and silence. */
  private endUs: number;
  /** Arrival (ms) since which every block lagged more than `AUDIO_RESYNC_MS`, and the smallest lag since (µs). */
  private lagSince: number | null = null;
  private lagMinUs = Infinity;
  /** Times the clock moved: forward after a lasting lag, back after running ahead. */
  resyncs = 0;
  /** Real samples left out because their time was covered already. */
  dropped = 0;

  constructor(
    readonly sampleRate: number,
    private readonly originMs: number,
    /** Nothing is handed out before this time (a session's clock continued by a new engine). */
    startMs: number = originMs,
  ) {
    this.endUs = Math.max(0, (startMs - originMs) * 1000);
  }

  private usOf(frames: number): number {
    return (frames * 1_000_000) / this.sampleRate;
  }

  /** The next block starts a new source (the microphone was switched on): it anchors the clock again. */
  restart(): void {
    this.anchorUs = null;
    this.samples = 0;
    this.lagSince = null;
  }

  /** Where a block of `frames` real samples that arrived at `arrivalMs` goes; null when its whole time is covered already. */
  place(arrivalMs: number, frames: number): AudioPlacement | null {
    const wallUs = (arrivalMs - this.originMs) * 1000 - this.usOf(frames);
    if (this.anchorUs === null) {
      this.anchorUs = wallUs;
      this.samples = 0;
    }
    let ts = this.anchorUs + this.usOf(this.samples);
    const lag = wallUs - ts;
    if (lag < -AUDIO_AHEAD_MS * 1000) {
      // Counted ahead of the latest possible capture time: back to the wall clock. What this block
      // overlaps of the track is dropped below, so the timestamps never step back.
      this.anchorUs += lag;
      ts = wallUs;
      this.resyncs += 1;
      this.lagSince = null;
    } else if (lag > AUDIO_RESYNC_MS * 1000) {
      if (this.lagSince === null) {
        this.lagSince = arrivalMs;
        this.lagMinUs = lag;
      } else this.lagMinUs = Math.min(this.lagMinUs, lag);
      if (arrivalMs - this.lagSince >= AUDIO_LAG_WINDOW_MS) {
        this.anchorUs += this.lagMinUs;
        ts += this.lagMinUs;
        this.resyncs += 1;
        this.lagSince = null;
      }
    } else this.lagSince = null;
    this.samples += frames;
    let skip = 0;
    if (ts < this.endUs) {
      skip = Math.ceil(((this.endUs - ts) * this.sampleRate) / 1_000_000 - 1e-6);
      if (skip >= frames) {
        this.dropped += frames;
        return null;
      }
      this.dropped += skip;
    }
    const startUs = ts + this.usOf(skip);
    const gap = this.span(this.endUs, startUs, MIN_GAP_FRAMES);
    this.endUs = startUs + this.usOf(frames - skip);
    return { skip, tsUs: Math.max(0, Math.round(startUs)), gap };
  }

  /**
   * Silence from the end of the track up to `nowMs` (the stream without a microphone, or a gap in
   * its samples); null when that is less than `minFrames`.
   */
  silence(nowMs: number, minFrames = 256): AudioSpan | null {
    const s = this.span(this.endUs, (nowMs - this.originMs) * 1000, minFrames);
    if (s) this.endUs = s.tsUs + this.usOf(s.frames);
    return s;
  }

  /** Samples from `fromUs` to `toUs` (see `MAX_FILL_US`); null below `minFrames`. */
  private span(fromUs: number, toUs: number, minFrames: number): AudioSpan | null {
    const from = toUs - fromUs > MAX_FILL_US ? toUs - 1_000_000 : fromUs;
    const frames = Math.round(((toUs - from) * this.sampleRate) / 1_000_000);
    if (frames < minFrames) return null;
    return { tsUs: Math.max(0, Math.round(from)), frames };
  }
}
