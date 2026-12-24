/**
 * Text sources of the Live Studio (1.0.0 package D): the text the user typed, painted into the
 * item's box at the displayed output's pixels with an app font (`--font-*`), size in base pixels,
 * colour, optional outline, drop shadow and background, aligned and wrapped at the box width; or,
 * as a ticker, one line running from right to left through the box.
 *
 * A static text is painted once per change (text, style, box size, font loaded). A ticker paints a
 * frame per step while its scene is on air (at the output's frame rate, at most 30 per second),
 * measuring and laying out only when the text or box changes; off air it rests at its start.
 * A countdown (package N) shows the time left where the text says `{time}` and paints again once a
 * second (`formatCountdown`). A duration starts when its scene goes to program (the preview of
 * studio mode shows its full time) and again when the broadcast, or a recording alone, starts.
 * The text never enters the DOM of the stream; it is only what the user typed (no protected works).
 */
import { COUNTDOWN_MARK, type TextAlign, type TextCountdown, type TextSource } from '../scene/model';
import type { Size } from '../scene/transform';
import { serial, type PaintDeps, type Painter, type PaintEnv, type Sink } from './paint';

/** Line height in font sizes. */
export const LINE_HEIGHT = 1.25;
/** Inner margin of the box in font sizes (room for the shadow and the outline's round joins). */
export const PADDING = 0.3;
/** Space between two runs of a ticker, in font sizes. */
export const TICKER_GAP = 2;
/** A ticker paints at most this many frames per second. */
export const TICKER_MAX_FPS = 30;
/** Paragraphs of a ticker are joined by this. */
export const TICKER_JOIN = '   •   ';

export type Measure = (text: string) => number;

// ---------------------------------------------------------------------------------------------
// Countdowns (package N): `{time}` in the text shows the time left.

/** "4:59", "1:05:00"; never below 0:00. */
export function formatCountdown(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = String(s % 60).padStart(2, '0');
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${sec}` : `${m}:${sec}`;
}

/**
 * Seconds until the next `at` ("HH:MM") after `now`, local time; a time up to an hour ago counts
 * as passed (0), an earlier one as tomorrow's.
 */
export function secondsUntil(at: string, now: Date): number {
  const [h, m] = at.split(':').map(Number);
  const target = new Date(now);
  target.setHours(h ?? 0, m ?? 0, 0, 0);
  let left = (target.getTime() - now.getTime()) / 1000;
  if (left < -3600) left += 86_400;
  return Math.max(0, Math.ceil(left));
}

/** The time a countdown shows: `onAirFor` = seconds it has been running (null: not running). */
export function countdownLabel(cd: TextCountdown, onAirFor: number | null, now: Date): string {
  if (cd.mode === 'until') return formatCountdown(secondsUntil(cd.at, now));
  return formatCountdown(cd.seconds - Math.floor(onAirFor ?? 0));
}

/** A text that shows a countdown (it has one and says where). */
export function hasCountdown(source: TextSource): source is TextSource & { countdown: TextCountdown } {
  return source.countdown != null && source.text.includes(COUNTDOWN_MARK);
}

/**
 * The run of a countdown: `false` while it stands still. A duration runs in the program and starts
 * again with every new value (the next broadcast); a time of day runs in the preview too.
 */
function countdownRun(source: TextSource & { countdown: TextCountdown }, env: PaintEnv): number | null | false {
  if (source.countdown.mode === 'until') return env.onAir ? null : false;
  return env.inProgram ? env.starts : false;
}

export interface TextLine {
  text: string;
  x: number;
  /** Middle of the line (`textBaseline` 'middle'). */
  y: number;
}

export interface TextLayout {
  /** CSS font. */
  font: string;
  /** Font size in output pixels. */
  px: number;
  align: CanvasTextAlign;
  lines: TextLine[];
}

const ALIGN: Record<TextAlign, CanvasTextAlign> = { start: 'left', centre: 'center', end: 'right' };

export function cssFontOf(source: TextSource, scale: number, family: string): string {
  return `${source.bold ? 700 : 400} ${Math.max(1, source.size * scale).toFixed(2)}px ${family}`;
}

/** Splits a word wider than `max` into pieces that fit (at least one character each). */
function breakWord(word: string, max: number, measure: Measure): string[] {
  const out: string[] = [];
  let cur = '';
  for (const ch of Array.from(word)) {
    if (cur && measure(cur + ch) > max) {
      out.push(cur);
      cur = ch;
    } else cur += ch;
  }
  if (cur) out.push(cur);
  return out;
}

/** Lines of one paragraph wrapped at `max` (words wider than a line are broken). */
export function wrapParagraph(para: string, max: number, measure: Measure): string[] {
  const lines: string[] = [];
  let cur = '';
  for (const word of para.split(/\s+/).filter(Boolean)) {
    const pieces = measure(word) > max ? breakWord(word, max, measure) : [word];
    for (const piece of pieces) {
      const next = cur ? `${cur} ${piece}` : piece;
      if (!cur || measure(next) <= max) cur = next;
      else {
        lines.push(cur);
        cur = piece;
      }
    }
  }
  lines.push(cur);
  return lines;
}

/** Room around the text: padding plus the outline. */
function marginOf(source: TextSource, px: number, scale: number): number {
  return px * PADDING + (source.outline ? source.outlineWidth * scale : 0);
}

/**
 * Lines of a static text in a `box` of output pixels: wrapped at the inner width (or one line per
 * paragraph), aligned, and centred vertically (from the top when they do not fit).
 */
export function layoutText(source: TextSource, box: Size, scale: number, family: string, measure: Measure): TextLayout {
  const px = Math.max(1, source.size * scale);
  const margin = marginOf(source, px, scale);
  const inner = Math.max(1, box.w - 2 * margin);
  const paras = source.text.split('\n');
  const texts = source.wrap ? paras.flatMap((p) => wrapParagraph(p, inner, measure)) : paras;
  const lh = px * LINE_HEIGHT;
  const top = Math.max(margin, (box.h - texts.length * lh) / 2);
  const align = ALIGN[source.align];
  const x = align === 'left' ? margin : align === 'center' ? box.w / 2 : box.w - margin;
  return { font: cssFontOf(source, scale, family), px, align, lines: texts.map((text, i) => ({ text, x, y: top + (i + 0.5) * lh })) };
}

/** The ticker's line: the paragraphs joined, without empty ones. */
export function tickerLine(text: string): string {
  return text
    .split('\n')
    .map((p) => p.trim())
    .filter(Boolean)
    .join(TICKER_JOIN);
}

/**
 * Left edges of the ticker runs visible after it moved `distance` pixels: the first run enters at
 * the right edge, the next follow `width + gap` apart.
 */
export function tickerRuns(distance: number, boxW: number, width: number, gap: number): number[] {
  const cycle = Math.max(1, width + gap);
  const out: number[] = [];
  let k = Math.max(0, Math.floor((distance - boxW - width) / cycle));
  for (let x = boxW - distance + k * cycle; x < boxW && out.length < 1000; x = boxW - distance + ++k * cycle) {
    if (x + width > 0) out.push(x);
  }
  return out;
}

type Ctx2D = OffscreenCanvasRenderingContext2D;

/** One line with shadow, outline (stroked under the fill) and fill. */
function drawLine(ctx: Ctx2D, source: TextSource, text: string, x: number, y: number, px: number, scale: number): void {
  const outline = source.outline && source.outlineWidth > 0 ? source.outlineWidth * scale : 0;
  const shadow = (on: boolean) => {
    ctx.shadowColor = on && source.shadow ? source.shadow : 'transparent';
    ctx.shadowBlur = on && source.shadow ? px * 0.12 : 0;
    ctx.shadowOffsetX = on && source.shadow ? px * 0.05 : 0;
    ctx.shadowOffsetY = on && source.shadow ? px * 0.05 : 0;
  };
  shadow(true);
  if (outline > 0) {
    ctx.strokeStyle = source.outline!;
    ctx.lineWidth = outline * 2;
    ctx.lineJoin = 'round';
    ctx.strokeText(text, x, y);
    shadow(false);
  }
  ctx.fillStyle = source.colour;
  ctx.fillText(text, x, y);
  shadow(false);
}

function prepare(ctx: Ctx2D, source: TextSource, box: Size, font: string, align: CanvasTextAlign): void {
  ctx.clearRect(0, 0, box.w, box.h);
  if (source.background) {
    ctx.fillStyle = source.background;
    ctx.fillRect(0, 0, box.w, box.h);
  }
  ctx.font = font;
  ctx.textAlign = align;
  ctx.textBaseline = 'middle';
}

/** Paints a static text layout over the whole canvas. */
export function drawText(ctx: Ctx2D, source: TextSource, box: Size, scale: number, layout: TextLayout): void {
  prepare(ctx, source, box, layout.font, layout.align);
  for (const l of layout.lines) drawLine(ctx, source, l.text, l.x, l.y, layout.px, scale);
}

/** Paints the ticker runs at `xs` (left edges), one line through the middle of the box. */
export function drawTicker(ctx: Ctx2D, source: TextSource, box: Size, scale: number, font: string, line: string, xs: readonly number[]): void {
  prepare(ctx, source, box, font, 'left');
  const px = Math.max(1, source.size * scale);
  for (const x of xs) drawLine(ctx, source, line, x, box.h / 2, px, scale);
}

interface Want {
  source: TextSource;
  env: PaintEnv;
}

export function textPainter(sink: Sink, deps: Pick<PaintDeps, 'canvas' | 'fontReady' | 'family' | 'now'>, onError: (e: unknown) => void, wall: () => Date = () => new Date()): Painter<TextSource> {
  let want: Want | null = null;
  let key = '';
  let canvas: OffscreenCanvas | null = null;
  let ctx: Ctx2D | null = null;
  let disposed = false;
  /** Running ticker: its timer, start time, and the line as measured for the current key. */
  let ticker: { timer: ReturnType<typeof setInterval>; start: number; line: string; width: number; ms: number } | null = null;
  /** Whether the compositor holds a picture of this source (an empty text takes it off). */
  let has = false;

  const surface = (box: Size): Ctx2D | null => {
    if (!canvas || canvas.width !== box.w || canvas.height !== box.h) {
      canvas = deps.canvas(box.w, box.h);
      ctx = canvas.getContext('2d');
    }
    return ctx;
  };
  const send = () => {
    if (!canvas) return;
    sink(canvas.transferToImageBitmap(), 0);
    has = true;
  };

  const stopTicker = () => {
    if (ticker) clearInterval(ticker.timer);
    ticker = null;
  };

  /** A running countdown: when it started, the start of the broadcast it belongs to, and the time last painted. */
  let countdown: { timer: ReturnType<typeof setInterval>; start: number; run: number | null; label: string } | null = null;
  const stopCountdown = () => {
    if (countdown) clearInterval(countdown.timer);
    countdown = null;
  };
  const labelOf = (source: TextSource & { countdown: TextCountdown }) => countdownLabel(source.countdown, countdown ? (deps.now() - countdown.start) / 1000 : null, wall());
  /** Paints again when the time shown changes (checked four times a second). */
  const checkCountdown = () => {
    const w = want;
    if (!w || !countdown || !hasCountdown(w.source)) return;
    if (labelOf(w.source) !== countdown.label) paint();
  };

  const tick = () => {
    const w = want;
    const c = w && ticker ? surface(w.env.box) : null;
    if (!w || !ticker || !c) return;
    const { source, env } = w;
    const px = Math.max(1, source.size * env.scale);
    const distance = ((deps.now() - ticker.start) / 1000) * source.tickerSpeed * env.scale;
    drawTicker(c, source, env.box, env.scale, cssFontOf(source, env.scale, deps.family(source.font)), ticker.line, tickerRuns(distance, env.box.w, ticker.width, px * TICKER_GAP));
    send();
  };

  const paint = serial(async () => {
    const w = want;
    if (!w || disposed) return;
    const { source, env } = w;
    if (!source.text.trim()) {
      // Nothing to read: the layer shows nothing (no background band), without waiting for a font.
      stopTicker();
      stopCountdown();
      if (has) sink(null, 0);
      has = false;
      return;
    }
    try {
      const font = cssFontOf(source, env.scale, deps.family(source.font));
      await deps.fontReady(font);
      if (disposed || want !== w) return;
      const c = surface(env.box);
      if (!c) throw new Error('no 2D canvas');
      c.font = font;
      const measure: Measure = (t) => c.measureText(t).width;
      if (source.ticker && env.onAir && source.text.trim()) {
        const line = tickerLine(source.text);
        const ms = 1000 / Math.min(TICKER_MAX_FPS, Math.max(1, env.fps));
        if (ticker && ticker.ms !== ms) stopTicker();
        if (ticker) Object.assign(ticker, { line, width: measure(line) });
        else ticker = { timer: setInterval(tick, ms), start: deps.now(), line, width: measure(line), ms };
        tick();
        return;
      }
      stopTicker();
      // Not running, it shows its full time (or the time left until its time of day, as of this paint).
      let timed: TextSource = source;
      if (hasCountdown(source)) {
        const run = countdownRun(source, env);
        if (run === false) stopCountdown();
        else if (!countdown) countdown = { timer: setInterval(checkCountdown, 250), start: deps.now(), run, label: '' };
        else if (countdown.run !== run) Object.assign(countdown, { start: deps.now(), run });
        const label = labelOf(source);
        if (countdown) countdown.label = label;
        timed = { ...source, text: source.text.replaceAll(COUNTDOWN_MARK, label) };
      } else stopCountdown();
      // Off air a ticker rests at its start: one line from the left.
      const shown: TextSource = timed.ticker ? { ...timed, wrap: false, align: 'start', text: tickerLine(timed.text) } : timed;
      if (!shown.text.trim()) {
        // Nothing to read: the layer shows nothing, not an empty background band.
        if (has) sink(null, 0);
        has = false;
        return;
      }
      drawText(c, source, env.box, env.scale, layoutText(shown, env.box, env.scale, deps.family(source.font), measure));
      send();
    } catch (e) {
      stopTicker();
      stopCountdown();
      onError(e);
    }
  });

  return {
    update(source: TextSource, env: PaintEnv) {
      // A running ticker keeps its place when its speed changes: its clock is moved to match.
      const before = want?.source;
      if (ticker && before && before.tickerSpeed !== source.tickerSpeed) {
        const now = deps.now();
        ticker.start = now - ((now - ticker.start) * before.tickerSpeed) / source.tickerSpeed;
      }
      // The name and the ticker's speed do not change the picture (the speed is read every step).
      const next = JSON.stringify([{ ...source, name: '', tickerSpeed: 0 }, env.box, env.scale, env.onAir && source.ticker, hasCountdown(source) && countdownRun(source, env), env.fps]);
      want = { source, env };
      if (next === key) return;
      key = next;
      paint();
    },
    repaint: () => {
      // A new compositor holds nothing yet.
      has = false;
      paint();
    },
    dispose() {
      disposed = true;
      stopTicker();
      stopCountdown();
      want = null;
    },
  };
}
