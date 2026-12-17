/**
 * AudioWorklet of the Live Studio microphone: collects 1024-sample blocks per channel (mono input
 * is doubled to stereo) and posts them to the window, which forwards them to the compositor
 * worker. Timestamps come from these sample counts (docs/livestream/PLAN.md §6.2).
 * Loaded with `?worker&url` so it is bundled as its own file (CSP `'self'`).
 */

const BLOCK = 1024;

class LiveCapture extends AudioWorkletProcessor {
  private left = new Float32Array(BLOCK);
  private right = new Float32Array(BLOCK);
  private pos = 0;

  process(inputs: Float32Array[][]): boolean {
    const input = inputs[0];
    const l = input?.[0];
    if (!l) return true;
    const r = input[1] ?? l;
    let i = 0;
    while (i < l.length) {
      const n = Math.min(BLOCK - this.pos, l.length - i);
      this.left.set(l.subarray(i, i + n), this.pos);
      this.right.set(r.subarray(i, i + n), this.pos);
      this.pos += n;
      i += n;
      if (this.pos === BLOCK) {
        this.port.postMessage([this.left, this.right], [this.left.buffer, this.right.buffer]);
        this.left = new Float32Array(BLOCK);
        this.right = new Float32Array(BLOCK);
        this.pos = 0;
      }
    }
    return true;
  }
}

registerProcessor('live-capture', LiveCapture);
