/**
 * Text setting on Canvas 2D: wrapping by `measureText`, letter spacing, font switching (Hebrew in
 * Noto Sans Hebrew, 19/18 the size), runs in rubric color, left, centered or right (rtl) alignment.
 *
 * Everything is in pixels of the finished image. No character-width tables of its own: measuring
 * uses the bundled fonts (`ensureFonts`), which must be loaded beforehand.
 */
import { HEBREW_SCALE } from './cardTheme';
import { quoteRuns } from './hebrew';

export interface FontDef {
  family: string;
  weight: number;
}

/** A piece of text in one font and color. */
export interface Span {
  text: string;
  font: FontDef;
  color: string;
  /** Own letter spacing in pixels (otherwise that of the paragraph). */
  letterSpacing?: number;
}

export interface TextStyle {
  fontSize: number;
  lineHeight: number;
  letterSpacing: number;
  hebrew: FontDef;
}

interface Piece {
  text: string;
  font: FontDef;
  size: number;
  color: string;
  ls: number;
  hebrew: boolean;
  width: number;
  space: boolean;
}

export interface Line {
  pieces: Piece[];
  width: number;
  /** Line is the last of its paragraph (irrelevant for justified text, kept for later use). */
  baseline: number;
}

export interface TextLayout {
  lines: Line[];
  height: number;
  lineHeight: number;
}

function fontString(font: FontDef, size: number): string {
  return `${font.weight} ${size}px "${font.family}"`;
}

function hasNativeSpacing(ctx: CanvasRenderingContext2D): boolean {
  return 'letterSpacing' in ctx;
}

function measurePiece(ctx: CanvasRenderingContext2D, text: string, font: FontDef, size: number, ls: number): number {
  ctx.font = fontString(font, size);
  if (hasNativeSpacing(ctx)) ctx.letterSpacing = '0px';
  return ctx.measureText(text).width + ls * [...text].length;
}

/** Distance from the line middle to the baseline for the font (fontBoundingBox, otherwise an estimate). */
function baselineOffset(ctx: CanvasRenderingContext2D, font: FontDef, size: number): number {
  ctx.font = fontString(font, size);
  const m = ctx.measureText('Hxg');
  const ascent = m.fontBoundingBoxAscent;
  const descent = m.fontBoundingBoxDescent;
  if (typeof ascent === 'number' && typeof descent === 'number' && ascent + descent > 0) return (ascent - descent) / 2;
  return size * 0.35;
}

/**
 * Sets spans into lines of width `width`. `rtl`: the logical order runs from right to left
 * (entirely Hebrew text); otherwise contiguous Hebrew words of a line are reversed.
 */
export function layoutSpans(ctx: CanvasRenderingContext2D, spans: readonly Span[], style: TextStyle, width: number, rtl: boolean): TextLayout {
  const items: (Piece | 'break')[] = [];
  for (const span of spans) {
    for (const run of quoteRuns(span.text)) {
      const hebrew = run.hebrew;
      const font = hebrew ? style.hebrew : span.font;
      const size = hebrew ? style.fontSize * HEBREW_SCALE : style.fontSize;
      const ls = hebrew ? 0 : (span.letterSpacing ?? style.letterSpacing);
      for (const part of run.text.split(/(\s+)/)) {
        if (part === '') continue;
        if (/^\s+$/.test(part)) {
          if (part.includes('\n')) {
            for (let i = 0; i < part.split('\n').length - 1; i += 1) items.push('break');
          } else {
            const text = ' ';
            items.push({ text, font, size, color: span.color, ls, hebrew, width: measurePiece(ctx, text, font, size, ls), space: true });
          }
          continue;
        }
        items.push({ text: part, font, size, color: span.color, ls, hebrew, width: measurePiece(ctx, part, font, size, ls), space: false });
      }
    }
  }

  const lines: Line[] = [];
  let current: Piece[] = [];
  let currentWidth = 0;
  let pendingSpace: Piece | null = null;
  const baseOffset = (pieces: Piece[]): number => {
    const ref = pieces.find((p) => !p.hebrew && !p.space) ?? pieces[0];
    return ref === undefined ? 0 : baselineOffset(ctx, ref.font, ref.size);
  };
  const flush = () => {
    while (current.length > 0 && (current[current.length - 1] as Piece).space) {
      const last = current.pop() as Piece;
      currentWidth -= last.width;
    }
    const pieces = rtl ? current : reverseHebrewGroups(current);
    lines.push({ pieces, width: currentWidth, baseline: baseOffset(current) });
    current = [];
    currentWidth = 0;
    pendingSpace = null;
  };

  for (const item of items) {
    if (item === 'break') {
      flush();
      continue;
    }
    if (item.space) {
      pendingSpace = item;
      continue;
    }
    const spaceWidth = pendingSpace !== null && current.length > 0 ? pendingSpace.width : 0;
    if (current.length > 0 && currentWidth + spaceWidth + item.width > width + 0.01) {
      flush();
    } else if (pendingSpace !== null && current.length > 0) {
      current.push(pendingSpace);
      currentWidth += pendingSpace.width;
    }
    pendingSpace = null;
    current.push(item);
    currentWidth += item.width;
  }
  if (current.length > 0 || lines.length === 0) flush();
  return { lines, height: lines.length * style.lineHeight, lineHeight: style.lineHeight };
}

/** Reverse contiguous Hebrew pieces (including the spaces between them) in a line. */
function reverseHebrewGroups(pieces: Piece[]): Piece[] {
  const out: Piece[] = [];
  let i = 0;
  while (i < pieces.length) {
    const piece = pieces[i] as Piece;
    if (!piece.hebrew) {
      out.push(piece);
      i += 1;
      continue;
    }
    let j = i;
    while (j + 1 < pieces.length) {
      const next = pieces[j + 1] as Piece;
      const after = pieces[j + 2];
      if (next.hebrew) j += 1;
      else if (next.space && after?.hebrew === true) j += 1;
      else break;
    }
    out.push(...pieces.slice(i, j + 1).reverse());
    i = j + 1;
  }
  return out;
}

export type Align = 'left' | 'center' | 'right';

/** Draws a set piece of text; `x` is the left, middle or right edge depending on `align`. */
export function drawLayout(ctx: CanvasRenderingContext2D, layout: TextLayout, x: number, y: number, boxWidth: number, align: Align): void {
  layout.lines.forEach((line, index) => {
    const top = y + index * layout.lineHeight;
    const baseline = top + layout.lineHeight / 2 + line.baseline;
    let cursor = x;
    if (align === 'right') cursor = x + boxWidth;
    else if (align === 'center') cursor = x + (boxWidth - line.width) / 2;
    const rightToLeft = align === 'right';
    for (const piece of line.pieces) {
      const left = rightToLeft ? cursor - piece.width : cursor;
      drawPiece(ctx, piece, left, baseline);
      cursor = rightToLeft ? left : cursor + piece.width;
    }
  });
}

function drawPiece(ctx: CanvasRenderingContext2D, piece: Piece, x: number, baseline: number): void {
  if (piece.space) return;
  ctx.font = fontString(piece.font, piece.size);
  ctx.fillStyle = piece.color;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'alphabetic';
  ctx.direction = piece.hebrew ? 'rtl' : 'ltr';
  if (piece.ls === 0) {
    if (hasNativeSpacing(ctx)) ctx.letterSpacing = '0px';
    ctx.fillText(piece.text, x, baseline);
    return;
  }
  if (hasNativeSpacing(ctx)) {
    ctx.letterSpacing = `${piece.ls}px`;
    ctx.fillText(piece.text, x, baseline);
    ctx.letterSpacing = '0px';
    return;
  }
  // Without native letter spacing: characters one by one, kerning via the width of the prefix.
  const chars = [...piece.text];
  let prefix = '';
  chars.forEach((char, index) => {
    ctx.fillText(char, x + ctx.measureText(prefix).width + index * piece.ls, baseline);
    prefix += char;
  });
}

/** Draws a single text in one font (wordmark, app hint); returns the width. */
export function drawSingle(
  ctx: CanvasRenderingContext2D,
  text: string,
  font: FontDef,
  size: number,
  ls: number,
  color: string,
  x: number,
  baselineY: number,
): number {
  const width = measurePiece(ctx, text, font, size, ls);
  drawPiece(ctx, { text, font, size, color, ls, hebrew: false, width, space: false }, x, baselineY);
  return width;
}

export function singleBaseline(ctx: CanvasRenderingContext2D, font: FontDef, size: number): number {
  return baselineOffset(ctx, font, size);
}

export function singleWidth(ctx: CanvasRenderingContext2D, text: string, font: FontDef, size: number, ls: number): number {
  return measurePiece(ctx, text, font, size, ls);
}
