/**
 * AudioWorklet processors of the audio mixer (package H), all DSP off the main thread:
 *
 * - `live-mix-channel`: one per input channel — its strip (`ChannelStrip`: gain, filters, delay,
 *   balance, fader, meter); output 0 is the program send (to the master), output 1 the monitor
 *   send (to the speakers or headphones).
 * - `live-mix-master`: the program bus (fader, limiter, meter); collects `BLOCK`-sample stereo
 *   blocks and posts them to the window while capturing (going to the stream's encoder).
 *
 * RNNoise is compiled once per worklet scope from the bytes the window sends (`rnnoise.ts`).
 * Loaded with `?worker&url` so it is bundled as its own file (CSP `'self'`).
 */
import { ChannelStrip, MasterStrip, type DenoiseState } from './dsp';
import { BLOCK, CHANNEL_PROCESSOR, MASTER_PROCESSOR, METER_MS, type FromChannel, type FromMaster, type ToChannel, type ToMaster } from './protocol';
import { loadRnnoise, type Rnnoise } from './rnnoise';

declare const sampleRate: number;

let rnnoise: Rnnoise | null = null;
let rnnoiseLoading: Promise<void> | null = null;
let rnnoiseError: string | null = null;
const waiting = new Set<(ok: boolean) => void>();

function startRnnoise(bytes: ArrayBuffer): void {
  if (rnnoiseLoading || rnnoise) return;
  if (sampleRate !== 48_000) {
    rnnoiseError = `needs 48000 Hz, the mixer runs at ${sampleRate} Hz`;
    for (const w of waiting) w(false);
    waiting.clear();
    return;
  }
  rnnoiseLoading = loadRnnoise(bytes).then(
    (r) => {
      rnnoise = r;
      for (const w of waiting) w(true);
      waiting.clear();
    },
    (e: unknown) => {
      rnnoiseError = e instanceof Error ? e.message : String(e);
      for (const w of waiting) w(false);
      waiting.clear();
    },
  );
}

const meterEvery = () => Math.round((METER_MS / 1000) * sampleRate);

class ChannelProcessor extends AudioWorkletProcessor {
  private readonly strip: ChannelStrip;
  private disposed = false;
  private reported: 'running' | 'unavailable' | null = null;
  /** Waiting for the RNNoise module (asked once, not on every block). */
  private waiting = false;

  constructor() {
    super();
    this.strip = new ChannelStrip(sampleRate, () => this.denoiser());
    this.port.onmessage = (e: MessageEvent<ToChannel>) => {
      const m = e.data;
      if (m.type === 'params') this.strip.set(m.params);
      else if (m.type === 'rnnoise') startRnnoise(m.bytes);
      else if (m.type === 'dispose') {
        this.disposed = true;
        this.strip.dispose();
      }
    };
  }

  private denoiser(): DenoiseState | null {
    if (rnnoise) {
      this.report('running');
      return rnnoise.create();
    }
    if (rnnoiseError) this.report('unavailable', rnnoiseError);
    else if (!this.waiting) {
      this.waiting = true;
      waiting.add((ok) => {
        this.waiting = false;
        if (!ok) this.report('unavailable', rnnoiseError ?? undefined);
      });
    }
    return null;
  }

  private report(state: 'running' | 'unavailable', detail?: string): void {
    if (this.reported === state) return;
    this.reported = state;
    this.post({ type: 'suppression', state, detail });
  }

  private post(m: FromChannel): void {
    this.port.postMessage(m);
  }

  process(inputs: Float32Array[][], outputs: Float32Array[][]): boolean {
    if (this.disposed) return false;
    const program = outputs[0] ?? [];
    const monitor = outputs[1] ?? [];
    const n = program[0]?.length ?? 128;
    this.strip.process(inputs[0] ?? [], program, monitor, n);
    if (this.strip.meter.samples >= meterEvery()) this.post({ type: 'meter', reading: this.strip.meter.take(), activity: this.strip.activity() });
    return true;
  }
}

class MasterProcessor extends AudioWorkletProcessor {
  private readonly strip = new MasterStrip(sampleRate);
  private capture = false;
  private left = new Float32Array(BLOCK);
  private right = new Float32Array(BLOCK);
  private pos = 0;

  constructor() {
    super();
    this.port.onmessage = (e: MessageEvent<ToMaster>) => {
      const m = e.data;
      if (m.type === 'params') this.strip.set(m.params);
      else if (m.type === 'capture') {
        this.capture = m.on;
        this.pos = 0;
      }
    };
  }

  private post(m: FromMaster, transfer: Transferable[] = []): void {
    this.port.postMessage(m, transfer);
  }

  process(inputs: Float32Array[][], outputs: Float32Array[][]): boolean {
    const out = outputs[0]!;
    const n = out[0]?.length ?? 128;
    this.strip.process(inputs[0] ?? [], out, n);
    if (this.strip.meter.samples >= meterEvery()) this.post({ type: 'meter', reading: this.strip.meter.take(), activity: {}, reduction: this.strip.reduction });
    if (this.capture) this.collect(out[0]!, out[1]!, n);
    // The master's own output feeds nothing audible (a zero gain keeps the graph pulling it).
    return true;
  }

  private collect(l: Float32Array, r: Float32Array, n: number): void {
    let i = 0;
    while (i < n) {
      const take = Math.min(BLOCK - this.pos, n - i);
      this.left.set(l.subarray(i, i + take), this.pos);
      this.right.set(r.subarray(i, i + take), this.pos);
      this.pos += take;
      i += take;
      if (this.pos === BLOCK) {
        this.post({ type: 'block', channels: [this.left, this.right] }, [this.left.buffer, this.right.buffer]);
        this.left = new Float32Array(BLOCK);
        this.right = new Float32Array(BLOCK);
        this.pos = 0;
      }
    }
  }
}

registerProcessor(CHANNEL_PROCESSOR, ChannelProcessor);
registerProcessor(MASTER_PROCESSOR, MasterProcessor);
