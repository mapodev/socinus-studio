/**
 * WebGL2 compositor of the Live Studio worker: textured quads with opacity on the program canvas
 * (camera or test picture, then overlays). Premultiplied alpha throughout.
 */
import type { UvRect } from './fit';

const VERTEX = `#version 300 es
in vec2 a_pos;
uniform vec4 u_rect;
uniform vec4 u_uv;
out vec2 v_uv;
void main() {
  vec2 p = u_rect.xy + a_pos * u_rect.zw;
  gl_Position = vec4(p.x * 2.0 - 1.0, 1.0 - p.y * 2.0, 0.0, 1.0);
  v_uv = mix(u_uv.xy, u_uv.zw, a_pos);
}`;

const FRAGMENT = `#version 300 es
precision mediump float;
in vec2 v_uv;
uniform sampler2D u_tex;
uniform float u_alpha;
out vec4 outColor;
void main() {
  outColor = texture(u_tex, v_uv) * u_alpha;
}`;

export type TexSource = TexImageSource | VideoFrame;

const FULL: UvRect = { u0: 0, v0: 0, u1: 1, v1: 1 };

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
  private readonly rect: WebGLUniformLocation | null;
  private readonly uv: WebGLUniformLocation | null;
  private readonly alpha: WebGLUniformLocation | null;
  private readonly textures = new Map<string, WebGLTexture>();
  /** Sources the WebGL implementation refused directly are uploaded as bitmaps from then on. */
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
    this.rect = gl.getUniformLocation(program, 'u_rect');
    this.uv = gl.getUniformLocation(program, 'u_uv');
    this.alpha = gl.getUniformLocation(program, 'u_alpha');
    gl.uniform1i(gl.getUniformLocation(program, 'u_tex'), 0);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
  }

  private texture(name: string): WebGLTexture {
    const gl = this.gl;
    let tex = this.textures.get(name);
    if (!tex) {
      const created = gl.createTexture();
      if (!created) throw new Error('WebGL2: no texture');
      tex = created;
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      this.textures.set(name, tex);
    }
    return tex;
  }

  /** Uploads `source` into texture `name`. VideoFrames go in directly where WebGL accepts them,
   *  otherwise through an ImageBitmap (slower, same picture). */
  async upload(name: string, source: TexSource): Promise<void> {
    const gl = this.gl;
    gl.bindTexture(gl.TEXTURE_2D, this.texture(name));
    if (typeof VideoFrame !== 'undefined' && source instanceof VideoFrame) {
      if (!this.viaBitmap) {
        try {
          gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source as unknown as TexImageSource);
          return;
        } catch {
          this.viaBitmap = true;
        }
      }
      const bitmap = await createImageBitmap(source);
      gl.bindTexture(gl.TEXTURE_2D, this.texture(name));
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, bitmap);
      bitmap.close();
      return;
    }
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source as TexImageSource);
  }

  has(name: string): boolean {
    return this.textures.has(name);
  }

  forget(name: string): void {
    const tex = this.textures.get(name);
    if (tex) this.gl.deleteTexture(tex);
    this.textures.delete(name);
  }

  clear(r: number, g: number, b: number): void {
    const gl = this.gl;
    gl.viewport(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight);
    gl.clearColor(r, g, b, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
  }

  /** Draws texture `name` into the normalised rectangle (0..1 of the frame). */
  draw(name: string, alpha = 1, uv: UvRect = FULL, x = 0, y = 0, w = 1, h = 1): void {
    const tex = this.textures.get(name);
    if (!tex || alpha <= 0) return;
    const gl = this.gl;
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.uniform4f(this.rect, x, y, w, h);
    gl.uniform4f(this.uv, uv.u0, uv.v0, uv.u1, uv.v1);
    gl.uniform1f(this.alpha, alpha);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }
}
