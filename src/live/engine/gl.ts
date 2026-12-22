/**
 * WebGL2 compositor of the Live Studio worker: textured or coloured quads (`fit.ts` `layerQuad`:
 * placed, cropped, mirrored, rotated) with opacity and smoothed edges, drawn into one region of the
 * canvas per output. Premultiplied alpha throughout. Nothing here allocates per frame.
 *
 * Transitions (package I): a scene can be drawn into an offscreen render target (`createTarget`,
 * `renderTo`) and that picture drawn over a region with an opacity (`drawTarget`, the cross-fade),
 * and a region can be drawn shifted (`targetShifted`, the slide) without leaving the region.
 *
 * Video filters (package O): `runFilters` runs a source's filter chain over one of its pictures
 * (`filters.ts`) and puts the compositor's own state back (program, bound target, blending,
 * scissor, viewport), so it may run in the middle of drawing an output or a render target.
 */
import { FilterGl, type FilterState } from './filters';
import { QUAD_SIZE, QUAD_UV, QUAD_X, QUAD_Y, type Region } from './fit';
import type { Rgba, WorkerFilter } from './protocol';

const VERTEX = `#version 300 es
in vec2 a_pos;
uniform vec3 u_qx;
uniform vec3 u_qy;
uniform vec4 u_uv;
out vec2 v_uv;
out vec2 v_st;
void main() {
  vec3 p = vec3(a_pos, 1.0);
  gl_Position = vec4(dot(u_qx, p), dot(u_qy, p), 0.0, 1.0);
  v_uv = mix(u_uv.xy, u_uv.zw, a_pos);
  v_st = a_pos;
}`;

// highp: pixel distances up to 3840 need more than mediump's 10-bit mantissa.
const FRAGMENT = `#version 300 es
precision highp float;
in vec2 v_uv;
in vec2 v_st;
uniform sampler2D u_tex;
uniform float u_alpha;
uniform vec2 u_size;
uniform int u_mode;
uniform vec4 u_c1;
uniform vec4 u_c2;
uniform vec2 u_dir;
out vec4 outColor;
void main() {
  vec2 px = v_st * u_size;
  // Pixels whose centre lies within half a pixel of an edge fade out: smooth edges when rotated.
  float edge = clamp(min(min(px.x, u_size.x - px.x), min(px.y, u_size.y - px.y)) + 0.5, 0.0, 1.0);
  vec4 c;
  if (u_mode == 0) {
    c = texture(u_tex, v_uv);
  } else {
    float len = abs(u_size.x * u_dir.x) + abs(u_size.y * u_dir.y);
    float t = len > 0.0 ? clamp(dot(px - 0.5 * u_size, u_dir) / len + 0.5, 0.0, 1.0) : 0.0;
    c = mix(vec4(u_c1.rgb * u_c1.a, u_c1.a), vec4(u_c2.rgb * u_c2.a, u_c2.a), t);
  }
  outColor = c * (u_alpha * edge);
}`;

export type TexSource = TexImageSource | VideoFrame;

/** An offscreen picture to draw a scene into (a texture with its framebuffer). */
export interface RenderTarget {
  tex: WebGLTexture;
  fb: WebGLFramebuffer;
  w: number;
  h: number;
}

/** Quad of a whole render target over the current region: rows flipped (GL keeps row 0 at the bottom). */
const TARGET_QUAD = new Float32Array([2, 0, -1, 0, -2, 1, 0, 1, 1, 0, 0, 0]);

function compile(gl: WebGL2RenderingContext, type: number, source: string): WebGLShader {
  const shader = gl.createShader(type);
  if (!shader) throw new Error('WebGL2: no shader');
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error(`WebGL2: ${gl.getShaderInfoLog(shader) ?? 'shader error'}`);
  return shader;
}

export class Compositor {
  private readonly gl: WebGL2RenderingContext;
  private readonly qx: WebGLUniformLocation | null;
  private readonly qy: WebGLUniformLocation | null;
  private readonly uv: WebGLUniformLocation | null;
  private readonly alpha: WebGLUniformLocation | null;
  private readonly size: WebGLUniformLocation | null;
  private readonly mode: WebGLUniformLocation | null;
  private readonly c1: WebGLUniformLocation | null;
  private readonly c2: WebGLUniformLocation | null;
  private readonly dir: WebGLUniformLocation | null;
  /** WebGL refused a VideoFrame once: frames are uploaded as bitmaps from then on. */
  private viaBitmap = false;
  /** The render target drawn into (null: the canvas), for the row flip of `target`. */
  private bound: RenderTarget | null = null;
  private readonly program: WebGLProgram;
  /** Attribute location of the unit quad, shared with the filter programs. */
  private readonly pos: number;
  /** Viewport and scissor as last set (x, y, w, h each), put back after filter passes. */
  private readonly view = new Int32Array(8);
  /** Filter programs and assets, made on first use (package O). */
  private filterGl: FilterGl | null = null;

  /** `onFilterError`: a filter shader that does not compile (once per kind; that filter is skipped). */
  constructor(
    canvas: OffscreenCanvas,
    private readonly onFilterError: (message: string) => void = () => undefined,
  ) {
    const gl = canvas.getContext('webgl2', { alpha: false, antialias: false, premultipliedAlpha: true, preserveDrawingBuffer: true, desynchronized: true });
    if (!gl) throw new Error('WebGL2 is not available');
    this.gl = gl;
    const program = gl.createProgram();
    if (!program) throw new Error('WebGL2: no program');
    gl.attachShader(program, compile(gl, gl.VERTEX_SHADER, VERTEX));
    gl.attachShader(program, compile(gl, gl.FRAGMENT_SHADER, FRAGMENT));
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(`WebGL2: ${gl.getProgramInfoLog(program) ?? 'link error'}`);
    gl.useProgram(program);
    this.program = program;
    const buffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]), gl.STATIC_DRAW);
    const pos = gl.getAttribLocation(program, 'a_pos');
    this.pos = pos;
    gl.enableVertexAttribArray(pos);
    gl.vertexAttribPointer(pos, 2, gl.FLOAT, false, 0, 0);
    const at = (name: string) => gl.getUniformLocation(program, name);
    this.qx = at('u_qx');
    this.qy = at('u_qy');
    this.uv = at('u_uv');
    this.alpha = at('u_alpha');
    this.size = at('u_size');
    this.mode = at('u_mode');
    this.c1 = at('u_c1');
    this.c2 = at('u_c2');
    this.dir = at('u_dir');
    gl.uniform1i(at('u_tex'), 0);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.enable(gl.SCISSOR_TEST);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
  }

  /** Debug and QA builds only (QA hook): loses the context as a GPU process restart would. */
  qaLoseContext(): void {
    this.gl.getExtension('WEBGL_lose_context')?.loseContext();
  }

  createTexture(): WebGLTexture {
    const gl = this.gl;
    const tex = gl.createTexture();
    if (!tex) throw new Error('WebGL2: no texture');
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return tex;
  }

  deleteTexture(tex: WebGLTexture): void {
    this.gl.deleteTexture(tex);
  }

  /**
   * Uploads `source` into `tex`. False when WebGL refuses VideoFrames on this system: then
   * `uploadViaBitmap` (slower, same picture) is the way for this and every later frame.
   */
  upload(tex: WebGLTexture, source: TexSource): boolean {
    const gl = this.gl;
    const isFrame = typeof VideoFrame !== 'undefined' && source instanceof VideoFrame;
    if (isFrame && this.viaBitmap) return false;
    gl.bindTexture(gl.TEXTURE_2D, tex);
    try {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source as TexImageSource);
    } catch (e) {
      if (!isFrame) throw e;
      this.viaBitmap = true;
      return false;
    }
    return true;
  }

  async uploadViaBitmap(tex: WebGLTexture, frame: VideoFrame): Promise<void> {
    const bitmap = await createImageBitmap(frame);
    try {
      this.upload(tex, bitmap);
    } finally {
      bitmap.close();
    }
  }

  /** Draws into `region` of the canvas or of the bound render target (pixels, y down) from now on. */
  target(region: Region): void {
    const y = this.height() - region.y - region.h;
    this.setView(region.x, y, region.w, region.h, region.x, y, region.w, region.h);
  }

  /**
   * Draws a picture of `region`'s size moved by `dx`, `dy` pixels (y down) from now on: only what
   * stays inside `region` is drawn (a slide transition).
   */
  targetShifted(region: Region, dx: number, dy: number): void {
    const x = Math.round(region.x + dx);
    const top = Math.round(region.y + dy);
    const h = this.height();
    const x0 = Math.max(region.x, x);
    const x1 = Math.min(region.x + region.w, x + region.w);
    const y0 = Math.max(region.y, top);
    const y1 = Math.min(region.y + region.h, top + region.h);
    this.setView(x, h - top - region.h, region.w, region.h, x0, h - y1, Math.max(0, x1 - x0), Math.max(0, y1 - y0));
  }

  private setView(vx: number, vy: number, vw: number, vh: number, sx: number, sy: number, sw: number, sh: number): void {
    const v = this.view;
    v[0] = vx;
    v[1] = vy;
    v[2] = vw;
    v[3] = vh;
    v[4] = sx;
    v[5] = sy;
    v[6] = sw;
    v[7] = sh;
    this.gl.viewport(vx, vy, vw, vh);
    this.gl.scissor(sx, sy, sw, sh);
  }

  private height(): number {
    return this.bound ? this.bound.h : this.gl.drawingBufferHeight;
  }

  /** A render target of `w`×`h` pixels (opaque black until drawn into). */
  createTarget(w: number, h: number): RenderTarget {
    const gl = this.gl;
    const tex = this.createTexture();
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    const fb = gl.createFramebuffer();
    if (!fb) {
      gl.deleteTexture(tex);
      throw new Error('WebGL2: no framebuffer');
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    const status = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.bound?.fb ?? null);
    if (status !== gl.FRAMEBUFFER_COMPLETE) {
      gl.deleteFramebuffer(fb);
      gl.deleteTexture(tex);
      throw new Error(`WebGL2: framebuffer incomplete (${status})`);
    }
    return { tex, fb, w, h };
  }

  deleteTarget(t: RenderTarget): void {
    if (this.bound === t) this.renderTo(null);
    this.gl.deleteFramebuffer(t.fb);
    this.gl.deleteTexture(t.tex);
  }

  /** Draws into render target `t` from now on (`null`: the canvas); call `target` next. */
  renderTo(t: RenderTarget | null): void {
    this.bound = t;
    this.gl.bindFramebuffer(this.gl.FRAMEBUFFER, t?.fb ?? null);
  }

  /** Draws render target `t` over the whole current region with opacity `alpha`. */
  drawTarget(t: RenderTarget, alpha: number): void {
    if (alpha <= 0) return;
    const gl = this.gl;
    TARGET_QUAD[QUAD_SIZE] = t.w;
    TARGET_QUAD[QUAD_SIZE + 1] = t.h;
    gl.bindTexture(gl.TEXTURE_2D, t.tex);
    this.quad(TARGET_QUAD, alpha);
    gl.uniform1i(this.mode, 0);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }

  private filters(): FilterGl {
    this.filterGl ??= new FilterGl(
      this.gl,
      this.pos,
      (w, h) => this.createTarget(w, h),
      (t) => this.deleteTarget(t),
      (message) => this.onFilterError(`WebGL2: ${message}`),
    );
    return this.filterGl;
  }

  /** Empty filter targets for one picture (`runFilters` makes them on first use). */
  createFilterState(): FilterState {
    return { a: null, b: null };
  }

  /** Frees a picture's filter targets. */
  deleteFilterState(state: FilterState): void {
    this.filterGl?.dispose(state);
  }

  /**
   * Runs filter `chain` over `tex` (a `w`×`h` picture) into `state`'s targets and returns the
   * filtered texture (`tex` itself when nothing of the chain draws); `seconds` since the chain was
   * set. Leaves the compositor as it was: drawing goes on where it left off.
   */
  runFilters(state: FilterState, tex: WebGLTexture, w: number, h: number, chain: readonly WorkerFilter[], seconds: number): WebGLTexture {
    try {
      return this.filters().run(state, tex, w, h, chain, seconds);
    } finally {
      const gl = this.gl;
      const v = this.view;
      gl.useProgram(this.program);
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.bound?.fb ?? null);
      gl.enable(gl.BLEND);
      gl.enable(gl.SCISSOR_TEST);
      gl.viewport(v[0]!, v[1]!, v[2]!, v[3]!);
      gl.scissor(v[4]!, v[5]!, v[6]!, v[7]!);
    }
  }

  /** The 3D table of LUT filters `id` (`size`³ RGBA bytes, red fastest); null forgets it. */
  setFilterLut(id: string, size: number, data: Uint8Array | null): void {
    this.filters().setLut(id, size, data);
  }

  /** The picture of mask filters `id` (the caller closes the bitmap); null forgets it. */
  setFilterImage(id: string, bitmap: ImageBitmap | null): void {
    let tex: WebGLTexture | null = null;
    if (bitmap) {
      tex = this.createTexture();
      this.upload(tex, bitmap);
    }
    this.filters().setImage(id, tex, bitmap?.width ?? 0, bitmap?.height ?? 0);
  }

  /** Debug and QA builds: the RGBA bytes of canvas pixel `x`, `y` (y down) of the last frame. */
  readPixel(x: number, y: number): [number, number, number, number] {
    const gl = this.gl;
    const px = new Uint8Array(4);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.readPixels(Math.round(x), gl.drawingBufferHeight - 1 - Math.round(y), 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.bound?.fb ?? null);
    return [px[0]!, px[1]!, px[2]!, px[3]!];
  }

  /** Fills the current region. */
  clear(r: number, g: number, b: number): void {
    const gl = this.gl;
    gl.clearColor(r, g, b, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
  }

  private quad(q: Float32Array, alpha: number): void {
    const gl = this.gl;
    gl.uniform3f(this.qx, q[QUAD_X]!, q[QUAD_X + 1]!, q[QUAD_X + 2]!);
    gl.uniform3f(this.qy, q[QUAD_Y]!, q[QUAD_Y + 1]!, q[QUAD_Y + 2]!);
    gl.uniform4f(this.uv, q[QUAD_UV]!, q[QUAD_UV + 1]!, q[QUAD_UV + 2]!, q[QUAD_UV + 3]!);
    gl.uniform2f(this.size, q[QUAD_SIZE]!, q[QUAD_SIZE + 1]!);
    gl.uniform1f(this.alpha, alpha);
  }

  /** Draws `tex` as quad `q` (`fit.ts` `layerQuad`) with opacity `alpha`. */
  drawTexture(tex: WebGLTexture, q: Float32Array, alpha: number): void {
    if (alpha <= 0) return;
    const gl = this.gl;
    gl.bindTexture(gl.TEXTURE_2D, tex);
    this.quad(q, alpha);
    gl.uniform1i(this.mode, 0);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }

  /** Fills quad `q` with `c1`, or a linear gradient to `c2` along `dir` (unit vector, y down). */
  drawColour(q: Float32Array, c1: Rgba, c2: Rgba, dirX: number, dirY: number, alpha: number): void {
    if (alpha <= 0) return;
    const gl = this.gl;
    this.quad(q, alpha);
    gl.uniform1i(this.mode, 1);
    gl.uniform4f(this.c1, c1[0], c1[1], c1[2], c1[3]);
    gl.uniform4f(this.c2, c2[0], c2[1], c2[2], c2[3]);
    gl.uniform2f(this.dir, dirX, dirY);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }
}
