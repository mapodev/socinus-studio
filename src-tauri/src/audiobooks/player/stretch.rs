//! Time stretch for speech with the pitch kept (ADR 0011 point 6), after the algorithm of Sonic by
//! Bill Cox (Apache-2.0): find the pitch period with AMDF (on a downsampled mix, then refined), then
//! drop (faster) or repeat (slower) whole pitch periods with a linear cross-fade. Interleaved f32 at
//! the source rate; measured in AB0 within 0.2 % of the asked speed at 0.5–3.0×, F0 kept.

const MIN_PITCH: u32 = 65;
const MAX_PITCH: u32 = 400;
const AMDF_FREQ: u32 = 4_000;

pub struct Stretcher {
    channels: usize,
    rate: u32,
    speed: f32,
    min_period: usize,
    max_period: usize,
    max_required: usize,
    input: Vec<f32>,
    output: Vec<f32>,
    down: Vec<f32>,
    remaining_to_copy: usize,
    prev_period: usize,
    prev_min_diff: f32,
}

impl Stretcher {
    pub fn new(rate: u32, channels: usize) -> Stretcher {
        let rate = rate.max(8_000);
        let min_period = (rate / MAX_PITCH) as usize;
        let max_period = (rate / MIN_PITCH) as usize;
        Stretcher {
            channels: channels.max(1),
            rate,
            speed: 1.0,
            min_period,
            max_period,
            max_required: 2 * max_period,
            input: Vec::new(),
            output: Vec::new(),
            down: vec![0.0; 2 * max_period],
            remaining_to_copy: 0,
            prev_period: 0,
            prev_min_diff: 0.0,
        }
    }

    pub fn rate(&self) -> u32 {
        self.rate
    }

    pub fn channels(&self) -> usize {
        self.channels
    }

    pub fn speed(&self) -> f32 {
        self.speed
    }

    pub fn set_speed(&mut self, speed: f32) {
        self.speed = speed.clamp(0.25, 4.0);
    }

    fn unity(&self) -> bool {
        (self.speed - 1.0).abs() < 1e-5
    }

    /// Input frames taken but not yet turned into output.
    pub fn pending_frames(&self) -> usize {
        self.input.len() / self.channels
    }

    /// Feeds interleaved samples.
    pub fn write(&mut self, samples: &[f32]) {
        self.input.extend_from_slice(samples);
        if self.unity() {
            self.output.append(&mut self.input);
            self.remaining_to_copy = 0;
            return;
        }
        self.change_speed();
    }

    /// Moves the output produced so far to the end of `out`.
    pub fn drain_into(&mut self, out: &mut Vec<f32>) {
        out.append(&mut self.output);
    }

    /// Emits what is left at the end of a stream (too little for a pitch period: played as is).
    pub fn flush(&mut self) {
        self.output.append(&mut self.input);
        self.remaining_to_copy = 0;
    }

    /// Drops everything (after a seek).
    pub fn clear(&mut self) {
        self.input.clear();
        self.output.clear();
        self.remaining_to_copy = 0;
        self.prev_period = 0;
        self.prev_min_diff = 0.0;
    }

    /// Mixes the channels and downsamples by `skip` into `down`; returns the frame count.
    fn downsample(&mut self, at: usize, frames: usize, skip: usize) -> usize {
        let ch = self.channels;
        let n = frames / skip;
        if self.down.len() < n {
            self.down.resize(n, 0.0);
        }
        for i in 0..n {
            let base = (at + i * skip) * ch;
            let v: f32 = self.input[base..base + skip * ch].iter().sum();
            self.down[i] = v / (skip * ch) as f32;
        }
        n
    }

    /// Best and worst period between `min_p` and `max_p`, with their normalised differences.
    fn amdf(samples: &[f32], min_p: usize, max_p: usize) -> (usize, f32, f32) {
        let (mut best, mut worst) = (0usize, 0usize);
        let (mut min_diff, mut max_diff) = (1.0f32, 0.0f32);
        for p in min_p..=max_p {
            let diff: f32 = (0..p).map(|i| (samples[i] - samples[i + p]).abs()).sum();
            if best == 0 || diff * (best as f32) < min_diff * (p as f32) {
                min_diff = diff;
                best = p;
            }
            if worst == 0 || diff * (worst as f32) > max_diff * (p as f32) {
                max_diff = diff;
                worst = p;
            }
        }
        (best.max(1), min_diff / best.max(1) as f32, max_diff / worst.max(1) as f32)
    }

    fn find_pitch_period(&mut self, at: usize) -> usize {
        let skip = ((self.rate / AMDF_FREQ) as usize).max(1);
        let frames = self.max_required;
        let n = self.downsample(at, frames, skip);
        let hi = (self.max_period / skip).min(n / 2 - 1);
        let (mut period, _, _) = Self::amdf(&self.down[..n], (self.min_period / skip).min(hi), hi);
        let (min_diff, max_diff);
        if skip > 1 {
            period *= skip;
            let n = self.downsample(at, frames, 1);
            let hi = (period + skip * 4).min(self.max_period).min(n / 2 - 1);
            let lo = period.saturating_sub(skip * 4).max(self.min_period).min(hi);
            let (p, mi, ma) = Self::amdf(&self.down[..n], lo, hi);
            period = p;
            min_diff = mi;
            max_diff = ma;
        } else {
            let (p, mi, ma) = Self::amdf(&self.down[..n], self.min_period.min(hi), hi);
            period = p;
            min_diff = mi;
            max_diff = ma;
        }
        // Keep the previous period unless the new one matches clearly better.
        let prev_better = !(min_diff == 0.0 || self.prev_period == 0 || max_diff > min_diff * 3.0 || min_diff * 2.0 <= self.prev_min_diff * 3.0);
        let ret = if prev_better { self.prev_period } else { period };
        self.prev_min_diff = min_diff;
        self.prev_period = period;
        ret
    }

    fn overlap_add(&mut self, n: usize, down_at: usize, up_at: usize) {
        let ch = self.channels;
        let start = self.output.len();
        self.output.resize(start + n * ch, 0.0);
        for t in 0..n {
            let w_up = t as f32 / n as f32;
            for c in 0..ch {
                let d = self.input[(down_at + t) * ch + c];
                let u = self.input[(up_at + t) * ch + c];
                self.output[start + t * ch + c] = d * (1.0 - w_up) + u * w_up;
            }
        }
    }

    fn change_speed(&mut self) {
        let speed = self.speed;
        let ch = self.channels;
        let total = self.pending_frames();
        if total < self.max_required {
            return;
        }
        let mut pos = 0usize;
        loop {
            if self.remaining_to_copy > 0 {
                let n = self.remaining_to_copy.min(self.max_required);
                self.output.extend_from_slice(&self.input[pos * ch..(pos + n) * ch]);
                self.remaining_to_copy -= n;
                pos += n;
            } else {
                let period = self.find_pitch_period(pos);
                if speed > 1.0 {
                    let new = if speed >= 2.0 {
                        (period as f32 / (speed - 1.0)) as usize
                    } else {
                        self.remaining_to_copy = (period as f32 * (2.0 - speed) / (speed - 1.0)) as usize;
                        period
                    };
                    self.overlap_add(new, pos, pos + period);
                    pos += period + new;
                } else {
                    let new = if speed < 0.5 {
                        (period as f32 * speed / (1.0 - speed)) as usize
                    } else {
                        self.remaining_to_copy = (period as f32 * (2.0 * speed - 1.0) / (1.0 - speed)) as usize;
                        period
                    };
                    self.output.extend_from_slice(&self.input[pos * ch..(pos + period) * ch]);
                    self.overlap_add(new, pos + period, pos);
                    pos += new;
                }
            }
            if pos + self.max_required > total {
                break;
            }
        }
        self.input.drain(..pos * ch);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A voiced test signal: 120 Hz with harmonics, stereo, `secs` long.
    fn voice(rate: u32, secs: f32) -> Vec<f32> {
        let n = (rate as f32 * secs) as usize;
        let mut out = Vec::with_capacity(n * 2);
        for i in 0..n {
            let t = i as f32 / rate as f32;
            let v = 0.4 * (2.0 * std::f32::consts::PI * 120.0 * t).sin() + 0.2 * (2.0 * std::f32::consts::PI * 240.0 * t).sin() + 0.1 * (2.0 * std::f32::consts::PI * 360.0 * t).sin();
            out.push(v);
            out.push(v);
        }
        out
    }

    /// Zero crossings per second of the left channel (twice the fundamental for this signal).
    fn crossings(x: &[f32], rate: u32) -> f32 {
        let left: Vec<f32> = x.chunks(2).map(|c| c[0]).collect();
        let n = left.windows(2).filter(|w| w[0] < 0.0 && w[1] >= 0.0).count();
        n as f32 / (left.len() as f32 / rate as f32)
    }

    #[test]
    fn speeds_are_kept_and_the_pitch_stays() {
        let rate = 44_100;
        let input = voice(rate, 6.0);
        let f_in = crossings(&input, rate);
        for speed in [0.5f32, 0.75, 1.0, 1.5, 2.0, 2.5, 3.0] {
            let mut s = Stretcher::new(rate, 2);
            s.set_speed(speed);
            let mut out = Vec::new();
            for chunk in input.chunks(4096 * 2) {
                s.write(chunk);
                s.drain_into(&mut out);
            }
            s.flush();
            s.drain_into(&mut out);
            let achieved = input.len() as f32 / out.len() as f32;
            assert!((achieved / speed - 1.0).abs() < 0.01, "speed {speed}: achieved {achieved}");
            let f_out = crossings(&out, rate);
            assert!((f_out / f_in - 1.0).abs() < 0.03, "speed {speed}: pitch {f_in} → {f_out}");
        }
    }

    #[test]
    fn unity_passes_through_and_clear_drops_everything() {
        let mut s = Stretcher::new(48_000, 1);
        s.write(&[0.1, 0.2, 0.3]);
        let mut out = Vec::new();
        s.drain_into(&mut out);
        assert_eq!(out, vec![0.1, 0.2, 0.3]);
        s.set_speed(2.0);
        s.write(&[0.5; 100]);
        assert_eq!(s.pending_frames(), 100);
        s.clear();
        assert_eq!(s.pending_frames(), 0);
        s.set_speed(9.0);
        assert_eq!(s.speed(), 4.0);
    }
}
