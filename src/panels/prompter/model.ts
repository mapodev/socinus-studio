/**
 * Teleprompter model (FEATURES A5): the sermon as big text in cue blocks, auto-scroll with an
 * adjustable speed, mirroring, keys a presenter remote or foot pedal sends, the cue under the
 * reading line, and elapsed against planned time per cue. Pure: no React, no IPC; the clock is
 * passed in.
 */
import type { CanonRange } from '../../app/docTitle';
import type { SermonDoc } from '../sermon/model';
import { PASSAGE_SRC, cueItems, type Cue, type CueKind, type RunSheet } from '../sermon/runsheet';

// -------------------------------------------------------------------------------------------------
// Settings and scrolling
// -------------------------------------------------------------------------------------------------

export interface PrompterSettings {
  /** Speed level 1 … 20 (scroll distance scales with the font size). */
  speed: number;
  /** Mirrored horizontally (for a beam-splitter glass). */
  mirror: boolean;
  /** Font size of the text in CSS pixels. */
  fontPx: number;
}

export const SPEED_MIN = 1;
export const SPEED_MAX = 20;
export const FONT_MIN = 24;
export const FONT_MAX = 120;
export const FONT_STEP = 8;
export const DEFAULT_SETTINGS: PrompterSettings = { speed: 5, mirror: false, fontPx: 56 };

/** Share of the font size scrolled per second and speed level: level 5 at 56 px ≈ 28 px/s. */
const SPEED_FACTOR = 0.1;

export function cleanSettings(v: Partial<PrompterSettings> | null | undefined): PrompterSettings {
  const num = (x: unknown, lo: number, hi: number, d: number) => (typeof x === 'number' && Number.isFinite(x) ? Math.max(lo, Math.min(hi, Math.round(x))) : d);
  return {
    speed: num(v?.speed, SPEED_MIN, SPEED_MAX, DEFAULT_SETTINGS.speed),
    mirror: v?.mirror === true,
    fontPx: num(v?.fontPx, FONT_MIN, FONT_MAX, DEFAULT_SETTINGS.fontPx),
  };
}

/** Scroll speed in pixels per second. */
export function pxPerSecond(s: Pick<PrompterSettings, 'speed' | 'fontPx'>): number {
  return s.speed * s.fontPx * SPEED_FACTOR;
}

/** The scroll offset `dtMs` later, within 0 … `max`. */
export function scrollStep(offset: number, s: Pick<PrompterSettings, 'speed' | 'fontPx'>, dtMs: number, max: number): number {
  const dt = Math.max(0, Math.min(dtMs, 250)); // a stalled frame does not jump
  return Math.max(0, Math.min(max, offset + (pxPerSecond(s) * dt) / 1000));
}

export type PrompterAction = 'toggle' | 'faster' | 'slower' | 'nextCue' | 'prevCue' | 'top' | 'mirror' | 'bigger' | 'smaller' | 'pause';

/**
 * Keys of the prompter: Space plays/pauses, ↑/↓ change the speed, PageDown/PageUp and →/←
 * (presenter remotes, foot pedals) go to the next/previous cue, Home to the top, M mirrors,
 * +/− change the font size, Escape pauses.
 */
export function prompterKey(key: string): PrompterAction | null {
  switch (key) {
    case ' ':
    case 'Spacebar':
      return 'toggle';
    case 'ArrowDown':
      return 'faster';
    case 'ArrowUp':
      return 'slower';
    case 'PageDown':
    case 'ArrowRight':
      return 'nextCue';
    case 'PageUp':
    case 'ArrowLeft':
      return 'prevCue';
    case 'Home':
      return 'top';
    case 'm':
    case 'M':
      return 'mirror';
    case '+':
    case '=':
      return 'bigger';
    case '-':
    case '_':
      return 'smaller';
    case 'Escape':
      return 'pause';
    default:
      return null;
  }
}

/** Settings after a settings action (others leave them as they are). */
export function applySetting(s: PrompterSettings, action: PrompterAction): PrompterSettings {
  switch (action) {
    case 'faster':
      return { ...s, speed: Math.min(SPEED_MAX, s.speed + 1) };
    case 'slower':
      return { ...s, speed: Math.max(SPEED_MIN, s.speed - 1) };
    case 'mirror':
      return { ...s, mirror: !s.mirror };
    case 'bigger':
      return { ...s, fontPx: Math.min(FONT_MAX, s.fontPx + FONT_STEP) };
    case 'smaller':
      return { ...s, fontPx: Math.max(FONT_MIN, s.fontPx - FONT_STEP) };
    default:
      return s;
  }
}

/** Index of the cue block under the reading line `y` (block tops in scroll coordinates, ascending). */
export function cueAt(tops: readonly number[], y: number): number {
  let index = 0;
  for (let i = 0; i < tops.length; i += 1) if (tops[i]! <= y) index = i;
  return index;
}

/** Where the reading line sits: this share of the visible height from the top. */
export const READING_LINE = 0.3;

// -------------------------------------------------------------------------------------------------
// Time per cue
// -------------------------------------------------------------------------------------------------

export type TimeStatus = 'none' | 'ok' | 'near' | 'over';
/** From this share of the planned time on the clock turns gently warm. */
export const NEAR_RATIO = 0.85;

/** Elapsed against planned: `near` from 85 %, `over` past the planned time; `none` without a plan. */
export function timeStatus(elapsedS: number, plannedS: number): TimeStatus {
  if (!(plannedS > 0)) return 'none';
  if (elapsedS > plannedS) return 'over';
  return elapsedS >= plannedS * NEAR_RATIO ? 'near' : 'ok';
}

/** Run timing: when the run started, the cue on now since when, and time already spent per cue. */
export interface RunClock {
  startedAt: number | null;
  /** Id of the current cue. */
  cue: string | null;
  /** Since when the current cue runs (null while stopped). */
  since: number | null;
  /** Milliseconds spent in each cue before (a cue may be visited twice). */
  spent: Record<string, number>;
}

export const IDLE_CLOCK: RunClock = { startedAt: null, cue: null, since: null, spent: {} };

/** Starts (or resumes) the run at `cue`. */
export function startClock(c: RunClock, cue: string | null, now: number): RunClock {
  if (c.since != null) return c;
  return { ...c, startedAt: c.startedAt ?? now, cue, since: now };
}

/** Moves to `cue`; the time of the cue left is kept. */
export function switchClock(c: RunClock, cue: string | null, now: number): RunClock {
  if (c.cue === cue) return c;
  if (c.since == null || c.cue == null) return { ...c, cue };
  return { ...c, cue, since: now, spent: { ...c.spent, [c.cue]: (c.spent[c.cue] ?? 0) + Math.max(0, now - c.since) } };
}

/** Stops the run; the time of the current cue is kept. */
export function stopClock(c: RunClock, now: number): RunClock {
  if (c.since == null) return c;
  const spent = c.cue == null ? c.spent : { ...c.spent, [c.cue]: (c.spent[c.cue] ?? 0) + Math.max(0, now - c.since) };
  return { ...c, since: null, spent };
}

/** Seconds spent in `cue` up to `now`. */
export function elapsedS(c: RunClock, cue: string, now: number): number {
  const live = c.cue === cue && c.since != null ? Math.max(0, now - c.since) : 0;
  return Math.floor(((c.spent[cue] ?? 0) + live) / 1000);
}

/** Seconds since the run started (0 before). */
export function runS(c: RunClock, now: number): number {
  return c.startedAt == null ? 0 : Math.max(0, Math.floor((now - c.startedAt) / 1000));
}

// -------------------------------------------------------------------------------------------------
// Text blocks
// -------------------------------------------------------------------------------------------------

export type ParagraphKind = 'point' | 'sub' | 'passage' | 'verse' | 'illustration' | 'note' | 'cue';

export interface Paragraph {
  kind: ParagraphKind;
  text: string;
  /** Reference of a verse paragraph. */
  ref?: string;
}

export interface PrompterBlock {
  cueId: string;
  kind: CueKind;
  title: string;
  plannedS: number;
  main: boolean;
  paragraphs: Paragraph[];
}

/**
 * The prompter text: one block per cue with the sermon items that belong to it (points, sub-points,
 * transitions, illustrations, notes to self) and the text of the passages read (`passageText` by
 * canon range; missing: only the reference). Own cues show their notes.
 */
export function prompterBlocks(
  doc: SermonDoc,
  sheet: RunSheet,
  passageText: (r: CanonRange) => string | undefined,
  refLabel: (r: CanonRange) => string,
): PrompterBlock[] {
  const items = cueItems(doc, sheet);
  const verse = (r: CanonRange): Paragraph => ({ kind: 'verse', text: passageText(r) ?? '', ref: refLabel(r) });
  return sheet.cues.map((c: Cue) => {
    const paragraphs: Paragraph[] = [];
    if (!c.src || c.src === PASSAGE_SRC) paragraphs.push(...(c.refs ?? []).map(verse));
    if (c.notes?.trim()) paragraphs.push(...c.notes.split(/\n\s*\n|\n/).filter((p) => p.trim()).map((text) => ({ kind: 'cue' as const, text: text.trim() })));
    for (const it of items.get(c.id) ?? []) {
      const text = it.text.trim();
      if (it.kind === 'passage') {
        if (text) paragraphs.push({ kind: 'passage', text });
        paragraphs.push(...it.refs.map(verse));
        continue;
      }
      if (!text) continue;
      // a point that is the cue's title is its heading
      if (it.id === c.src && it.kind === 'point' && text === c.title.trim()) continue;
      const kind: ParagraphKind = it.kind === 'point' ? (it.level === 0 ? 'point' : 'sub') : it.kind === 'illustration' ? 'illustration' : 'note';
      paragraphs.push({ kind, text });
    }
    return { cueId: c.id, kind: c.kind, title: c.title, plannedS: c.plannedS, main: !!c.main, paragraphs };
  });
}

/** Passages whose text the prompter shows (each once, in order). */
export function prompterRanges(doc: SermonDoc, sheet: RunSheet): CanonRange[] {
  const out: CanonRange[] = [];
  const seen = new Set<string>();
  const add = (r: CanonRange) => {
    const k = `${r.canonFrom}-${r.canonTo}`;
    if (!seen.has(k)) {
      seen.add(k);
      out.push(r);
    }
  };
  const items = cueItems(doc, sheet);
  for (const c of sheet.cues) {
    if (!c.src || c.src === PASSAGE_SRC) (c.refs ?? []).forEach(add);
    for (const it of items.get(c.id) ?? []) if (it.kind === 'passage') it.refs.forEach(add);
  }
  return out;
}
