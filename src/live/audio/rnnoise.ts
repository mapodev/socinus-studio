/**
 * RNNoise for the noise-suppression filter (package H): a minimal loader for the WebAssembly build
 * of `@jitsi/rnnoise-wasm` 0.2.1 (`dist/rnnoise.wasm`, RNNoise 0.1 by Jean-Marc Valin / Xiph.Org,
 * BSD-3-Clause; the build is Apache-2.0 — licence texts: `src/live/audio/RNNOISE-LICENSE.txt`,
 * sources: https://github.com/xiph/rnnoise, https://github.com/jitsi/rnnoise-wasm).
 *
 * Instantiated without the Emscripten glue, so it also runs inside the AudioWorklet scope (no
 * fetch there: the window hands over the bytes). The build is minified: its two imports are
 * `a.a` = `emscripten_resize_heap` and `a.b` = `emscripten_memcpy_big`, its exports `c` memory,
 * `d` constructors, `f` rnnoise_create, `g` malloc, `h` rnnoise_destroy, `i` free and
 * `j` rnnoise_process_frame (from the build's `rnnoise.js`). The version is pinned in
 * `package.json`; a module of any other shape is refused (the filter then passes audio through).
 */
import { DENOISE_FRAME, type DenoiseState } from './dsp';

interface Exports {
  c: WebAssembly.Memory;
  d: () => void;
  f: (model: number) => number;
  g: (bytes: number) => number;
  h: (state: number) => void;
  i: (ptr: number) => void;
  j: (state: number, out: number, input: number) => number;
}

const EXPORTS: Record<keyof Exports, 'function' | 'memory'> = { c: 'memory', d: 'function', f: 'function', g: 'function', h: 'function', i: 'function', j: 'function' };

/** Whether `module` has the imports and exports of the pinned build. */
export function isRnnoiseModule(module: WebAssembly.Module): boolean {
  const imports = WebAssembly.Module.imports(module);
  const exports = new Map(WebAssembly.Module.exports(module).map((e) => [e.name, e.kind]));
  return (
    imports.length === 2 &&
    imports.every((i) => i.module === 'a' && (i.name === 'a' || i.name === 'b') && i.kind === 'function') &&
    Object.entries(EXPORTS).every(([name, kind]) => exports.get(name) === kind)
  );
}

export interface Rnnoise {
  /** A new denoiser state (480-sample frames at 48 kHz, values in the int16 range). */
  create(): DenoiseState;
}

/** Compiles and starts the RNNoise module from its bytes; rejects a module of another shape. */
export async function loadRnnoise(bytes: BufferSource): Promise<Rnnoise> {
  const module = await WebAssembly.compile(bytes);
  if (!isRnnoiseModule(module)) throw new Error('[live] noise suppression: unexpected RNNoise build');
  let memory: WebAssembly.Memory | null = null;
  const imports = {
    a: {
      // emscripten_resize_heap(requested bytes): grow the memory, 1 on success.
      a: (requested: number) => {
        if (!memory) return 0;
        const have = memory.buffer.byteLength;
        if (requested <= have) return 1;
        try {
          memory.grow(Math.ceil((requested - have) / 65536));
          return 1;
        } catch {
          return 0;
        }
      },
      // emscripten_memcpy_big(dest, src, count).
      b: (dest: number, src: number, count: number) => {
        if (memory) new Uint8Array(memory.buffer).copyWithin(dest, src, src + count);
        return dest;
      },
    },
  };
  const instance = await WebAssembly.instantiate(module, imports);
  const x = instance.exports as unknown as Exports;
  memory = x.c;
  x.d();
  return {
    create(): DenoiseState {
      const state = x.f(0);
      const input = x.g(DENOISE_FRAME * 4);
      const output = x.g(DENOISE_FRAME * 4);
      if (!state || !input || !output) throw new Error('[live] noise suppression: out of memory');
      let alive = true;
      return {
        process(frame: Float32Array): number {
          if (!alive) return 0;
          // The memory may have grown (and its buffer changed) since the last frame.
          const heap = new Float32Array(x.c.buffer);
          heap.set(frame, input >> 2);
          const voice = x.j(state, output, input);
          frame.set(heap.subarray(output >> 2, (output >> 2) + DENOISE_FRAME));
          return voice;
        },
        destroy(): void {
          if (!alive) return;
          alive = false;
          x.h(state);
          x.i(input);
          x.i(output);
        },
      };
    },
  };
}
