/**
 * Filter passes of the compositor (package O, `filters.ts` through `gl.ts`) against a recording
 * stand-in for WebGL2 (the test environment has no GPU; the real shaders are compiled in the QA
 * build, docs/livestream/TESTING.md): shader sources, one pass per filter (two for a blur)
 * ping-ponging between two targets at the picture's (capped) size, filters without their file
 * skipped, the compositor's state put back, LUT uploads, the colour matrix layout and a shader that
 * does not compile.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { FILTER_SHADERS, FILTER_VERTEX, filterSize, MAX_FILTER_SIDE } from './filters';
import { Compositor } from './gl';
import type { WorkerFilter } from './protocol';

type Rec = { fn: string; args: unknown[] };

/** A WebGL2 context that records every call; constants are their own names. */
function fakeGl(opts: { failCompile?: (source: string) => boolean } = {}) {
  const calls: Rec[] = [];
  let n = 0;
  const sources = new Map<unknown, string>();
  const make = (kind: string) => ({ kind, n: ++n });
  const handlers: Record<string, (...a: unknown[]) => unknown> = {
    createShader: () => make('shader'),
    createProgram: () => make('program'),
    createTexture: () => make('texture'),
    createFramebuffer: () => make('framebuffer'),
    createBuffer: () => make('buffer'),
    shaderSource: (s, src) => void sources.set(s, src as string),
    getShaderParameter: (s) => !opts.failCompile?.(sources.get(s) ?? ''),
    getShaderInfoLog: () => 'ERROR: 0:1: broken',
    getProgramParameter: () => true,
    getUniformLocation: (_p, name) => ({ uniform: name }),
    getAttribLocation: () => 0,
    checkFramebufferStatus: () => 'FRAMEBUFFER_COMPLETE',
    getExtension: () => null,
  };
  const gl = new Proxy(
    { drawingBufferHeight: 720 } as Record<string | symbol, unknown>,
    {
      get(target, key) {
        if (key in target) return target[key];
        if (typeof key === 'string' && /^[A-Z0-9_]+$/.test(key)) return key;
        return (...args: unknown[]) => {
          calls.push({ fn: String(key), args });
          return handlers[String(key)]?.(...args);
        };
      },
    },
  );
  return { gl, calls };
}

function compositor(opts?: Parameters<typeof fakeGl>[0]) {
  const { gl, calls } = fakeGl(opts);
  const errors: string[] = [];
  const canvas = { getContext: () => gl } as unknown as OffscreenCanvas;
  const comp = new Compositor(canvas, (m) => errors.push(m));
  return { comp, calls, errors };
}

const since = (calls: Rec[], at: number, fn: string) => calls.slice(at).filter((c) => c.fn === fn);

describe('filter shaders', () => {
  it('are GLSL ES 3.00 and declare the uniforms the passes set', () => {
    expect(FILTER_VERTEX.startsWith('#version 300 es\n')).toBe(true);
    for (const [kind, source] of Object.entries(FILTER_SHADERS)) {
      expect(source.startsWith('#version 300 es\n'), kind).toBe(true);
      expect(source, kind).toContain('uniform sampler2D u_tex;');
      expect(source, kind).toContain('void main()');
    }
    expect(FILTER_SHADERS.lut).toContain('uniform sampler3D u_lut;');
    expect(FILTER_SHADERS.mask).toContain('uniform sampler2D u_mask;');
    expect(FILTER_SHADERS.chromaKey).toMatch(/uniform vec2 u_key;[\s\S]*uniform float u_spill;/);
    // The blur loop is bounded by a constant (GLSL ES) and by the taps uniform.
    expect(FILTER_SHADERS.blur).toMatch(/for \(int i = 1; i <= 24; i\+\+\)/);
  });

  it('caps the size a chain runs at, keeping the aspect', () => {
    expect(filterSize(1920, 1080)).toEqual({ w: 1920, h: 1080 });
    expect(filterSize(8000, 2000)).toEqual({ w: MAX_FILTER_SIDE, h: 1024 });
    expect(filterSize(0.4, 3)).toEqual({ w: 1, h: 3 });
  });
});

describe('Compositor.runFilters', () => {
  let t: ReturnType<typeof compositor>;
  beforeEach(() => {
    t = compositor();
    t.comp.target({ x: 10, y: 20, w: 640, h: 360 });
  });

  it('runs one pass per filter, two for a blur, ping-ponging between two targets', () => {
    const state = t.comp.createFilterState();
    const tex = t.comp.createTexture();
    const at = t.calls.length;
    const chain: WorkerFilter[] = [
      { kind: 'correction', matrix: [1, 0, 0, 0.1, 0, 1, 0, 0.2, 0, 0, 1, 0.3], gamma: 1, opacity: 1 },
      { kind: 'blur', radius: 4 },
    ];
    const out = t.comp.runFilters(state, tex, 800, 600, chain, 0);
    expect(since(t.calls, at, 'drawArrays')).toHaveLength(3);
    // Targets at the picture's size, both made once.
    const sizes = since(t.calls, at, 'texImage2D').map((c) => [c.args[3], c.args[4]]);
    expect(sizes).toEqual([
      [800, 600],
      [800, 600],
    ]);
    expect(state.a && state.b).toBeTruthy();
    // Third pass writes into `a` again: that is the result.
    expect(out).toBe(state.a!.tex);
    // The blur's steps are in source pixels: horizontal, then vertical.
    const steps = since(t.calls, at, 'uniform2f').filter((c) => (c.args[0] as { uniform: string }).uniform === 'u_step');
    expect(steps.map((c) => c.args.slice(1))).toEqual([
      [1 / 800, 0],
      [0, 1 / 600],
    ]);
    // The same targets serve the next picture of that size.
    const again = t.calls.length;
    t.comp.runFilters(state, tex, 800, 600, chain, 0);
    expect(since(t.calls, again, 'createFramebuffer')).toHaveLength(0);
  });

  it('puts the compositor state back: program, target, blending, scissor and region', () => {
    const state = t.comp.createFilterState();
    const tex = t.comp.createTexture();
    const at = t.calls.length;
    t.comp.runFilters(state, tex, 320, 180, [{ kind: 'sharpen', amount: 0.3 }], 0);
    const tail = t.calls.slice(at).map((c) => c.fn);
    const restored = tail.slice(tail.lastIndexOf('drawArrays') + 1);
    expect(restored).toEqual(expect.arrayContaining(['useProgram', 'bindFramebuffer', 'enable', 'viewport', 'scissor']));
    const last = (fn: string) => t.calls.filter((c) => c.fn === fn).at(-1)!.args;
    expect(last('bindFramebuffer')).toEqual(['FRAMEBUFFER', null]);
    // The region of `target` (y flipped against the 720-pixel canvas).
    expect(last('viewport')).toEqual([10, 720 - 20 - 360, 640, 360]);
    expect(last('scissor')).toEqual([10, 720 - 20 - 360, 640, 360]);
    expect(
      t.calls
        .slice(at)
        .filter((c) => c.fn === 'enable')
        .map((c) => c.args[0]),
    ).toEqual(['BLEND', 'SCISSOR_TEST']);
    // The first program made is the compositor's own; filter programs come later.
    const programs = t.calls.filter((c) => c.fn === 'useProgram').map((c) => c.args[0]);
    expect(programs.at(-1)).toBe(programs[0]);
  });

  it('passes the picture through when no filter of the chain can draw', () => {
    const state = t.comp.createFilterState();
    const tex = t.comp.createTexture();
    const at = t.calls.length;
    const out = t.comp.runFilters(state, tex, 320, 180, [{ kind: 'lut', lut: 'missing', amount: 1 }, { kind: 'mask', image: 'missing', mode: 'alpha', opacity: 1, stretch: false }, { kind: 'blur', radius: 0.2 }], 0);
    expect(out).toBe(tex);
    expect(since(t.calls, at, 'drawArrays')).toHaveLength(0);
    expect(state.a).toBeNull();
  });

  it('uploads a LUT as a 3D texture without premultiplying, and uses it', () => {
    const at = t.calls.length;
    t.comp.setFilterLut('warm', 2, new Uint8Array(2 * 2 * 2 * 4));
    const upload = since(t.calls, at, 'texImage3D');
    expect(upload).toHaveLength(1);
    expect(upload[0]!.args.slice(0, 6)).toEqual(['TEXTURE_3D', 0, 'RGBA8', 2, 2, 2]);
    expect(since(t.calls, at, 'pixelStorei').map((c) => c.args)).toEqual([
      ['UNPACK_PREMULTIPLY_ALPHA_WEBGL', false],
      ['UNPACK_PREMULTIPLY_ALPHA_WEBGL', true],
    ]);
    // A table of the wrong length is refused.
    const bad = t.calls.length;
    t.comp.setFilterLut('broken', 3, new Uint8Array(5));
    expect(since(t.calls, bad, 'texImage3D')).toHaveLength(0);
    const state = t.comp.createFilterState();
    const draw = t.calls.length;
    t.comp.runFilters(state, t.comp.createTexture(), 64, 64, [{ kind: 'lut', lut: 'warm', amount: 0.5 }], 0);
    expect(since(t.calls, draw, 'drawArrays')).toHaveLength(1);
    const size = since(t.calls, draw, 'uniform1f').find((c) => (c.args[0] as { uniform: string }).uniform === 'u_size');
    expect(size?.args[1]).toBe(2);
  });

  it('hands the colour matrix to GLSL column by column', () => {
    const state = t.comp.createFilterState();
    const at = t.calls.length;
    t.comp.runFilters(state, t.comp.createTexture(), 64, 64, [{ kind: 'correction', matrix: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12], gamma: 0.5, opacity: 0.25 }], 0);
    const m = since(t.calls, at, 'uniformMatrix4fv')[0]!.args[2] as Float32Array;
    expect(Array.from(m)).toEqual([1, 5, 9, 0, 2, 6, 10, 0, 3, 7, 11, 0, 4, 8, 12, 1]);
  });

  it('reports a filter shader that does not compile once and leaves the picture as it is', () => {
    const broken = compositor({ failCompile: (src) => src.includes('u_spill') });
    const state = broken.comp.createFilterState();
    const tex = broken.comp.createTexture();
    const key: WorkerFilter = { kind: 'chromaKey', key: [0.2, 0.1], similarity: 0.4, smoothness: 0.08, spill: 0.1 };
    expect(broken.comp.runFilters(state, tex, 64, 64, [key], 0)).toBe(tex);
    expect(broken.comp.runFilters(state, tex, 64, 64, [key], 0)).toBe(tex);
    expect(broken.errors).toEqual(['WebGL2: filter chromaKey: ERROR: 0:1: broken']);
    // The other filters still work.
    expect(broken.comp.runFilters(state, tex, 64, 64, [key, { kind: 'sharpen', amount: 1 }], 0)).toBe(state.a!.tex);
  });

  it('frees the targets of a picture', () => {
    const state = t.comp.createFilterState();
    t.comp.runFilters(state, t.comp.createTexture(), 64, 64, [{ kind: 'blur', radius: 2 }], 0);
    const at = t.calls.length;
    t.comp.deleteFilterState(state);
    expect(since(t.calls, at, 'deleteFramebuffer')).toHaveLength(2);
    expect(state).toEqual({ a: null, b: null });
  });
});
