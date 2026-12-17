/**
 * Texture coordinates for placing a source picture on the output (pure, unit-tested): `cover`
 * fills the frame and crops the overflow centred, `contain` letterboxes. Mirroring swaps u.
 */

export interface UvRect {
  u0: number;
  v0: number;
  u1: number;
  v1: number;
}

/** Destination in output pixels. */
export interface DstRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** UVs that crop a `sw`×`sh` source so it covers a `dw`×`dh` frame without distortion. */
export function coverUv(sw: number, sh: number, dw: number, dh: number, mirror = false): UvRect {
  const uv: UvRect = { u0: 0, v0: 0, u1: 1, v1: 1 };
  if (sw > 0 && sh > 0 && dw > 0 && dh > 0) {
    const src = sw / sh;
    const dst = dw / dh;
    if (src > dst) {
      const keep = dst / src;
      uv.u0 = (1 - keep) / 2;
      uv.u1 = 1 - uv.u0;
    } else if (src < dst) {
      const keep = src / dst;
      uv.v0 = (1 - keep) / 2;
      uv.v1 = 1 - uv.v0;
    }
  }
  return mirror ? { ...uv, u0: uv.u1, u1: uv.u0 } : uv;
}

/** Centred rectangle of a `sw`×`sh` source letterboxed into a `dw`×`dh` frame. */
export function containRect(sw: number, sh: number, dw: number, dh: number): DstRect {
  if (sw <= 0 || sh <= 0) return { x: 0, y: 0, w: dw, h: dh };
  const scale = Math.min(dw / sw, dh / sh);
  const w = sw * scale;
  const h = sh * scale;
  return { x: (dw - w) / 2, y: (dh - h) / 2, w, h };
}

/** Opacity of a fade from `from` to `to` that started at `startMs` and lasts `durationMs`. */
export function fadeAlpha(from: number, to: number, startMs: number, durationMs: number, now: number): number {
  if (durationMs <= 0 || now >= startMs + durationMs) return to;
  if (now <= startMs) return from;
  const t = (now - startMs) / durationMs;
  const eased = t * t * (3 - 2 * t);
  return from + (to - from) * eased;
}
