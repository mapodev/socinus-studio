/**
 * Video filters in the compositor's WebGL2 context (1.0.0 package O). A source's filter chain runs
 * over one of its pictures (a camera frame, a painted bitmap) at the picture's own size and leaves
 * the result in a render target of the picture's `FilterState`; the compositor then draws that
 * texture like the picture itself on every output (both formats, the preview, transitions). So a
 * chain runs once per new picture (and per frame only for a scroll), however many outputs show it.
 *
 * One full-target pass per filter (a blur two: horizontal, vertical), ping-ponging between two
 * targets; programs are compiled on first use. Colours are premultiplied in textures; filters that
 * look at colours unpremultiply first. Shapes and formulas follow OBS's filters (chroma key v2,
 * colour key v2, colour correction, apply LUT, sharpness, image mask/blend, scroll).
 *
 * `filters/maths.ts` prepared the numbers (`WorkerFilter`); this module only feeds them to shaders.
 * Nothing here allocates per frame apart from what a new picture size needs.
 */
import { blurTaps, maskRect, scrollOffset } from '../filters/maths';
import type { RenderTarget } from './gl';
import type { MaskMode, WorkerFilter } from './protocol';

/** Longest side a chain runs at: larger pictures are filtered scaled down (outputs are at most 3840). */
export const MAX_FILTER_SIDE = 4096;

/** The render targets a picture's filter chain writes into (made on first use, resized with the picture). */
export interface FilterState {
  a: RenderTarget | null;
  b: RenderTarget | null;
}

const VERTEX = `#version 300 es
in vec2 a_pos;
out vec2 v_uv;
void main() {
  gl_Position = vec4(a_pos * 2.0 - 1.0, 0.0, 1.0);
  v_uv = a_pos;
}`;

const HEAD = `#version 300 es
precision highp float;
precision highp sampler3D;
in vec2 v_uv;
uniform sampler2D u_tex;
uniform vec2 u_texel;
out vec4 outColor;
vec4 unpremul(vec4 c) { return c.a > 0.0 ? vec4(c.rgb / c.a, c.a) : vec4(0.0); }
vec4 premul(vec4 c) { return vec4(c.rgb * c.a, c.a); }
`;

/** Fragment shaders by pass. `blur` runs twice (direction per pass). */
const FRAGMENTS = {
  chromaKey: `${HEAD}
uniform vec2 u_key;
uniform float u_similarity;
uniform float u_smoothness;
uniform float u_spill;
vec2 cbcr(vec3 rgb) {
  return vec2(dot(rgb, vec3(-0.100644, -0.338572, 0.439216)) + 0.501961, dot(rgb, vec3(0.439216, -0.398942, -0.040274)) + 0.501961);
}
float keyDistance(vec2 uv) { return distance(u_key, cbcr(unpremul(texture(u_tex, uv)).rgb)); }
void main() {
  vec4 c = unpremul(texture(u_tex, v_uv));
  // OBS's box filter: the distance averaged over the 3x3 neighbourhood (camera noise).
  float d = 0.0;
  for (int y = -1; y <= 1; y++) {
    for (int x = -1; x <= 1; x++) d += keyDistance(v_uv + vec2(float(x), float(y)) * u_texel);
  }
  float base = d / 9.0 - u_similarity;
  float mask = pow(clamp(base / u_smoothness, 0.0, 1.0), 1.5);
  float spill = pow(clamp(base / u_spill, 0.0, 1.0), 1.5);
  float grey = dot(c.rgb, vec3(0.2126, 0.7152, 0.0722));
  c.rgb = mix(vec3(grey), c.rgb, spill);
  c.a *= mask;
  outColor = premul(c);
}`,
  colourKey: `${HEAD}
uniform vec3 u_key;
uniform float u_similarity;
uniform float u_smoothness;
void main() {
  vec4 c = unpremul(texture(u_tex, v_uv));
  float base = distance(c.rgb, u_key) - u_similarity;
  c.a *= clamp(max(base, 0.0) / u_smoothness, 0.0, 1.0);
  outColor = premul(c);
}`,
  correction: `${HEAD}
uniform mat4 u_matrix;
uniform float u_gamma;
uniform float u_opacity;
void main() {
  vec4 c = unpremul(texture(u_tex, v_uv));
  vec3 rgb = pow(max(c.rgb, vec3(0.0)), vec3(u_gamma));
  c.rgb = clamp((u_matrix * vec4(rgb, 1.0)).rgb, 0.0, 1.0);
  c.a *= u_opacity;
  outColor = premul(c);
}`,
  lut: `${HEAD}
uniform sampler3D u_lut;
uniform float u_size;
uniform float u_amount;
void main() {
  vec4 c = unpremul(texture(u_tex, v_uv));
  // Texel centres of the cube: 0 maps to the first entry, 1 to the last.
  vec3 uvw = clamp(c.rgb, 0.0, 1.0) * ((u_size - 1.0) / u_size) + 0.5 / u_size;
  c.rgb = mix(c.rgb, texture(u_lut, uvw).rgb, u_amount);
  outColor = premul(c);
}`,
  sharpen: `${HEAD}
uniform float u_amount;
void main() {
  // On premultiplied colours (no halo at transparent edges): the centre against its four neighbours.
  vec4 c = texture(u_tex, v_uv);
  vec4 n = texture(u_tex, v_uv + vec2(0.0, -u_texel.y)) + texture(u_tex, v_uv + vec2(0.0, u_texel.y))
         + texture(u_tex, v_uv + vec2(-u_texel.x, 0.0)) + texture(u_tex, v_uv + vec2(u_texel.x, 0.0));
  vec4 s = c + (4.0 * c - n) * u_amount;
  float a = clamp(s.a, 0.0, 1.0);
  outColor = vec4(clamp(s.rgb, 0.0, a), a);
}`,
  blur: `${HEAD}
uniform vec2 u_step;
uniform int u_taps;
uniform float u_sigma;
void main() {
  // One direction of a separable Gaussian, on premultiplied colours.
  vec4 sum = texture(u_tex, v_uv);
  float total = 1.0;
  for (int i = 1; i <= 24; i++) {
    if (i > u_taps) break;
    float w = exp(-float(i * i) / (2.0 * u_sigma * u_sigma));
    vec2 o = u_step * float(i);
    sum += (texture(u_tex, v_uv + o) + texture(u_tex, v_uv - o)) * w;
    total += 2.0 * w;
  }
  outColor = sum / total;
}`,
  mask: `${HEAD}
uniform sampler2D u_mask;
uniform int u_mode;
uniform float u_opacity;
uniform vec4 u_rect;
void main() {
  vec4 c = texture(u_tex, v_uv);
  vec2 m = (v_uv - u_rect.xy) / u_rect.zw;
  bool inside = m.x >= 0.0 && m.y >= 0.0 && m.x <= 1.0 && m.y <= 1.0;
  vec4 k = inside ? texture(u_mask, m) : vec4(0.0);
  if (u_mode == 0) {
    // Alpha mask: the picture's alpha (outside the picture: nothing of the source).
    outColor = c * mix(1.0, k.a, u_opacity);
  } else if (u_mode == 1) {
    // Luma mask: the picture's brightness (its premultiplied colour already holds its alpha).
    outColor = c * mix(1.0, dot(k.rgb, vec3(0.2126, 0.7152, 0.0722)), u_opacity);
  } else {
    vec4 u = unpremul(c);
    vec3 kc = k.a > 0.0 ? k.rgb / k.a : vec3(0.0);
    vec3 r = u_mode == 2 ? u.rgb * kc : u_mode == 3 ? u.rgb + kc : u.rgb - kc;
    // Blends act where the picture is (by its alpha); elsewhere the source stays.
    u.rgb = mix(u.rgb, clamp(r, 0.0, 1.0), k.a * u_opacity);
    outColor = premul(u);
  }
}`,
  scroll: `${HEAD}
uniform vec2 u_offset;
uniform int u_loop;
void main() {
  vec2 uv = v_uv + u_offset;
  if (u_loop == 1) uv = fract(uv);
  else if (uv.x < 0.0 || uv.y < 0.0 || uv.x > 1.0 || uv.y > 1.0) {
    outColor = vec4(0.0);
    return;
  }
  outColor = texture(u_tex, uv);
}`,
} as const;

type PassKind = keyof typeof FRAGMENTS;
export const FILTER_SHADERS: Readonly<Record<PassKind, string>> = FRAGMENTS;
export const FILTER_VERTEX = VERTEX;

const MASK_MODE: Record<MaskMode, number> = { alpha: 0, luma: 1, multiply: 2, add: 3, subtract: 4 };

interface Program {
  program: WebGLProgram;
  u: Record<string, WebGLUniformLocation | null>;
}

const UNIFORMS: Record<PassKind, readonly string[]> = {
  chromaKey: ['u_key', 'u_similarity', 'u_smoothness', 'u_spill'],
  colourKey: ['u_key', 'u_similarity', 'u_smoothness'],
  correction: ['u_matrix', 'u_gamma', 'u_opacity'],
  lut: ['u_size', 'u_amount'],
  sharpen: ['u_amount'],
  blur: ['u_step', 'u_taps', 'u_sigma'],
  mask: ['u_mode', 'u_opacity', 'u_rect'],
  scroll: ['u_offset', 'u_loop'],
};

interface Lut {
  tex: WebGLTexture;
  size: number;
}
interface MaskImage {
  tex: WebGLTexture;
  w: number;
  h: number;
}

/** Capped size of a filtered picture (aspect kept). */
export function filterSize(w: number, h: number): { w: number; h: number } {
  const side = Math.max(w, h);
  if (side <= MAX_FILTER_SIDE) return { w: Math.max(1, Math.round(w)), h: Math.max(1, Math.round(h)) };
  const k = MAX_FILTER_SIDE / side;
  return { w: Math.max(1, Math.round(w * k)), h: Math.max(1, Math.round(h * k)) };
}

/**
 * The filter programs and filter assets (LUT cubes, mask pictures) of one GL context. Leaves the
 * context's program, framebuffer, blending, scissor and viewport changed: the caller
 * (`Compositor.runFilters`) restores its own.
 */
export class FilterGl {
  private readonly programs = new Map<PassKind, Program | null>();
  private vertex: WebGLShader | null = null;
  private readonly luts = new Map<string, Lut>();
  private readonly masks = new Map<string, MaskImage>();
  private readonly matrix = new Float32Array(16);

  constructor(
    private readonly gl: WebGL2RenderingContext,
    /** Attribute location of the unit quad (`a_pos`) the compositor's buffer feeds. */
    private readonly pos: number,
    private readonly createTarget: (w: number, h: number) => RenderTarget,
    private readonly deleteTarget: (t: RenderTarget) => void,
    /** A shader that does not compile (reported once per kind; the filter then passes the picture through). */
    private readonly onError: (message: string) => void,
  ) {}

  setLut(id: string, size: number, data: Uint8Array | null): void {
    const gl = this.gl;
    const old = this.luts.get(id);
    if (old) gl.deleteTexture(old.tex);
    this.luts.delete(id);
    if (!data || size < 2 || data.length !== size * size * size * 4) return;
    const tex = gl.createTexture();
    if (!tex) return;
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_3D, tex);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_R, gl.CLAMP_TO_EDGE);
    // WebGL refuses 3D uploads from arrays while premultiplying is on.
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.texImage3D(gl.TEXTURE_3D, 0, gl.RGBA8, size, size, size, 0, gl.RGBA, gl.UNSIGNED_BYTE, data);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
    gl.bindTexture(gl.TEXTURE_3D, null);
    gl.activeTexture(gl.TEXTURE0);
    this.luts.set(id, { tex, size });
  }

  /** The picture of mask filters `id` (premultiplied like every picture); null forgets it. */
  setImage(id: string, tex: WebGLTexture | null, w: number, h: number): void {
    const old = this.masks.get(id);
    if (old) this.gl.deleteTexture(old.tex);
    this.masks.delete(id);
    if (tex) this.masks.set(id, { tex, w, h });
  }

  /** Whether the chain would draw anything (a LUT or mask whose file has not arrived is skipped). */
  private passes(chain: readonly WorkerFilter[]): number {
    let n = 0;
    for (const f of chain) {
      if (f.kind === 'lut' && !this.luts.has(f.lut)) continue;
      if (f.kind === 'mask' && !this.masks.has(f.image)) continue;
      if (f.kind === 'blur' && !blurTaps(f.radius)) continue;
      n += f.kind === 'blur' ? 2 : 1;
    }
    return n;
  }

  private program(kind: PassKind): Program | null {
    if (this.programs.has(kind)) return this.programs.get(kind) ?? null;
    const gl = this.gl;
    let made: Program | null = null;
    try {
      this.vertex ??= compile(gl, gl.VERTEX_SHADER, VERTEX);
      const fragment = compile(gl, gl.FRAGMENT_SHADER, FRAGMENTS[kind]);
      const program = gl.createProgram();
      if (!program) throw new Error('no program');
      gl.attachShader(program, this.vertex);
      gl.attachShader(program, fragment);
      gl.bindAttribLocation(program, this.pos, 'a_pos');
      gl.linkProgram(program);
      gl.deleteShader(fragment);
      if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program) ?? 'link error');
      gl.useProgram(program);
      gl.uniform1i(gl.getUniformLocation(program, 'u_tex'), 0);
      const extra = gl.getUniformLocation(program, kind === 'lut' ? 'u_lut' : 'u_mask');
      if (extra) gl.uniform1i(extra, 1);
      const u: Record<string, WebGLUniformLocation | null> = { u_texel: gl.getUniformLocation(program, 'u_texel') };
      for (const name of UNIFORMS[kind]) u[name] = gl.getUniformLocation(program, name);
      made = { program, u };
    } catch (e) {
      this.onError(`filter ${kind}: ${e instanceof Error ? e.message : String(e)}`);
    }
    this.programs.set(kind, made);
    return made;
  }

  /** A target of `state` (`a` or `b`) at `w`×`h`, made or resized when needed. */
  private target(state: FilterState, which: 'a' | 'b', w: number, h: number): RenderTarget {
    const t = state[which];
    if (t && t.w === w && t.h === h) return t;
    if (t) this.deleteTarget(t);
    const made = this.createTarget(w, h);
    state[which] = made;
    return made;
  }

  /**
   * Runs `chain` over `tex` (a `w`×`h` premultiplied picture) into `state`'s targets and returns the
   * texture holding the result: `tex` itself when no filter of the chain draws. `seconds` since the
   * chain was set (the scroll).
   */
  run(state: FilterState, tex: WebGLTexture, w: number, h: number, chain: readonly WorkerFilter[], seconds: number): WebGLTexture {
    const total = this.passes(chain);
    if (total === 0) return tex;
    const gl = this.gl;
    const size = filterSize(w, h);
    gl.disable(gl.BLEND);
    gl.disable(gl.SCISSOR_TEST);
    gl.activeTexture(gl.TEXTURE0);
    let input = tex;
    let inW = w;
    let inH = h;
    let pass = 0;
    const draw = (kind: PassKind, set: (p: Program) => void): void => {
      const p = this.program(kind);
      if (!p) return;
      const out = this.target(state, pass % 2 === 0 ? 'a' : 'b', size.w, size.h);
      gl.bindFramebuffer(gl.FRAMEBUFFER, out.fb);
      gl.viewport(0, 0, size.w, size.h);
      gl.useProgram(p.program);
      gl.bindTexture(gl.TEXTURE_2D, input);
      gl.uniform2f(p.u.u_texel!, 1 / inW, 1 / inH);
      set(p);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      input = out.tex;
      inW = size.w;
      inH = size.h;
      pass += 1;
    };
    for (const f of chain) {
      switch (f.kind) {
        case 'chromaKey':
          draw('chromaKey', (p) => {
            gl.uniform2f(p.u.u_key!, f.key[0], f.key[1]);
            gl.uniform1f(p.u.u_similarity!, f.similarity);
            gl.uniform1f(p.u.u_smoothness!, Math.max(1e-4, f.smoothness));
            gl.uniform1f(p.u.u_spill!, Math.max(1e-4, f.spill));
          });
          break;
        case 'colourKey':
          draw('colourKey', (p) => {
            gl.uniform3f(p.u.u_key!, f.key[0], f.key[1], f.key[2]);
            gl.uniform1f(p.u.u_similarity!, f.similarity);
            gl.uniform1f(p.u.u_smoothness!, Math.max(1e-4, f.smoothness));
          });
          break;
        case 'correction':
          draw('correction', (p) => {
            const m = f.matrix;
            const c = this.matrix;
            // Rows of the 3x4 matrix into GLSL's column-major mat4.
            c[0] = m[0]!;
            c[1] = m[4]!;
            c[2] = m[8]!;
            c[3] = 0;
            c[4] = m[1]!;
            c[5] = m[5]!;
            c[6] = m[9]!;
            c[7] = 0;
            c[8] = m[2]!;
            c[9] = m[6]!;
            c[10] = m[10]!;
            c[11] = 0;
            c[12] = m[3]!;
            c[13] = m[7]!;
            c[14] = m[11]!;
            c[15] = 1;
            gl.uniformMatrix4fv(p.u.u_matrix!, false, c);
            gl.uniform1f(p.u.u_gamma!, f.gamma);
            gl.uniform1f(p.u.u_opacity!, f.opacity);
          });
          break;
        case 'lut': {
          const lut = this.luts.get(f.lut);
          if (!lut) break;
          draw('lut', (p) => {
            gl.activeTexture(gl.TEXTURE1);
            gl.bindTexture(gl.TEXTURE_3D, lut.tex);
            gl.activeTexture(gl.TEXTURE0);
            gl.uniform1f(p.u.u_size!, lut.size);
            gl.uniform1f(p.u.u_amount!, f.amount);
          });
          break;
        }
        case 'sharpen':
          draw('sharpen', (p) => gl.uniform1f(p.u.u_amount!, f.amount));
          break;
        case 'blur': {
          const taps = blurTaps(f.radius);
          if (!taps) break;
          // In pixels of the source, whatever size the chain runs at.
          draw('blur', (p) => {
            gl.uniform2f(p.u.u_step!, taps.step / w, 0);
            gl.uniform1i(p.u.u_taps!, taps.taps);
            gl.uniform1f(p.u.u_sigma!, taps.sigma);
          });
          draw('blur', (p) => {
            gl.uniform2f(p.u.u_step!, 0, taps.step / h);
            gl.uniform1i(p.u.u_taps!, taps.taps);
            gl.uniform1f(p.u.u_sigma!, taps.sigma);
          });
          break;
        }
        case 'mask': {
          const image = this.masks.get(f.image);
          if (!image) break;
          const r = maskRect(w, h, image.w, image.h, f.stretch);
          draw('mask', (p) => {
            gl.activeTexture(gl.TEXTURE1);
            gl.bindTexture(gl.TEXTURE_2D, image.tex);
            gl.activeTexture(gl.TEXTURE0);
            gl.uniform1i(p.u.u_mode!, MASK_MODE[f.mode]);
            gl.uniform1f(p.u.u_opacity!, f.opacity);
            gl.uniform4f(p.u.u_rect!, r[0], r[1], r[2], r[3]);
          });
          break;
        }
        case 'scroll': {
          const o = scrollOffset(f.speedX, f.speedY, seconds, w, h, f.loop);
          draw('scroll', (p) => {
            gl.uniform2f(p.u.u_offset!, o[0], o[1]);
            gl.uniform1i(p.u.u_loop!, f.loop ? 1 : 0);
          });
          break;
        }
      }
    }
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, null);
    gl.bindTexture(gl.TEXTURE_3D, null);
    gl.activeTexture(gl.TEXTURE0);
    // Every program failed to compile: the picture as it is.
    return pass === 0 ? tex : input;
  }

  /** Frees the targets of a picture's chain. */
  dispose(state: FilterState): void {
    if (state.a) this.deleteTarget(state.a);
    if (state.b) this.deleteTarget(state.b);
    state.a = null;
    state.b = null;
  }
}

function compile(gl: WebGL2RenderingContext, type: number, source: string): WebGLShader {
  const shader = gl.createShader(type);
  if (!shader) throw new Error('no shader');
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(shader) ?? 'shader error';
    gl.deleteShader(shader);
    throw new Error(log);
  }
  return shader;
}
