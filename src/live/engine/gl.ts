/**
 * WebGL2 compositor of the Live Studio worker: textured or coloured quads (`fit.ts` `layerQuad`:
 * placed, cropped, mirrored, rotated) with opacity and smoothed edges, drawn into one region of the
 * canvas per output. Premultiplied alpha throughout. Nothing here allocates per frame.
 */
import { QUAD_SIZE, QUAD_UV, QUAD_X, QUAD_Y, type Region } from './fit';
import type { Rgba } from './protocol';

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

  constructor(canvas: OffscreenCanvas) {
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
    const buffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]), gl.STATIC_DRAW);
    const pos = gl.getAttribLocation(program, 'a_pos');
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

  /** Draws into `region` of the canvas (pixels, y down) from now on. */
  target(region: Region): void {
    const gl = this.gl;
    const y = gl.drawingBufferHeight - region.y - region.h;
    gl.viewport(region.x, y, region.w, region.h);
    gl.scissor(region.x, y, region.w, region.h);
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
