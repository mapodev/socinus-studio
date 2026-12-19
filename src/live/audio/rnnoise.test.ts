/**
 * The pinned RNNoise build (`@jitsi/rnnoise-wasm` 0.2.1) loads through `loadRnnoise` without the
 * Emscripten glue and suppresses stationary noise; a module of another shape is refused.
 */
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';
import { DENOISE_FRAME, Suppressor } from './dsp';
import { isRnnoiseModule, loadRnnoise } from './rnnoise';

const require = createRequire(import.meta.url);
const bytes = readFileSync(require.resolve('@jitsi/rnnoise-wasm/dist/rnnoise.wasm'));

/** A fixed pseudo-random sequence (tests stay reproducible). */
function noise(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 2 ** 31 - 1;
  };
}

describe('RNNoise', () => {
  it('has the shape of the pinned build', () => {
    expect(isRnnoiseModule(new WebAssembly.Module(bytes))).toBe(true);
  });

  it('refuses a module of another shape', async () => {
    // The smallest valid module: no imports, no exports.
    const empty = new Uint8Array([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]);
    expect(isRnnoiseModule(new WebAssembly.Module(empty))).toBe(false);
    await expect(loadRnnoise(empty)).rejects.toThrow(/unexpected RNNoise build/);
  });

  it('takes steady white noise down by more than 20 dB once it has adapted (a few seconds), in the filter stage', async () => {
    const rnn = await loadRnnoise(bytes);
    const s = new Suppressor(() => rnn.create());
    const rand = noise(7);
    let inE = 0;
    let outE = 0;
    const seconds = 8;
    for (let at = 0; at < seconds * 48_000; at += 128) {
      const block = new Float32Array(128);
      for (let i = 0; i < 128; i++) block[i] = rand() * 0.05;
      const counted = at > (seconds - 1) * 48_000;
      if (counted) for (const v of block) inE += v * v;
      s.process([block], 1, 128);
      if (counted) for (const v of block) outE += v * v;
    }
    expect(s.running).toBe(true);
    expect(10 * Math.log10(inE / outE)).toBeGreaterThan(20);
    s.dispose();
  });

  it('keeps several states apart and frees them', async () => {
    const rnn = await loadRnnoise(bytes);
    const a = rnn.create();
    const b = rnn.create();
    const frame = new Float32Array(DENOISE_FRAME).fill(100);
    expect(a.process(frame)).toBeGreaterThanOrEqual(0);
    expect(b.process(new Float32Array(DENOISE_FRAME))).toBeGreaterThanOrEqual(0);
    a.destroy();
    a.destroy();
    expect(a.process(frame)).toBe(0);
    b.destroy();
  });
});
