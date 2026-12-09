/**
 * Reading appearance (FEATURES N55): text font, line height, line width, paragraph and letter
 * spacing of the Bible reader, the work reader and the compare views. Pure data and the mapping to
 * the CSS variables the views read (`--reader-font`, `--reader-leading`, `--reader-measure`,
 * `--reader-para`, `--reader-tracking`). A variable that is not set lets each view keep its own
 * designed value, so the defaults change nothing.
 */

export type ReaderFont = 'inter' | 'atkinson' | 'system';
export const READER_FONTS: readonly ReaderFont[] = ['inter', 'atkinson', 'system'];

/**
 * Maximum line width: `null` = each view's own width (the default), `'off'` = no limit (the text
 * fills the panel), a number = characters per line.
 */
export type Measure = number | 'off' | null;

export interface ReadingAppearance {
  readerFont: ReaderFont;
  /** Line height (unitless); `LEADING_DEFAULT` = each view's own. */
  leading: number;
  measure: Measure;
  /** Factor on each view's paragraph spacing; 1 = unchanged. */
  paraSpacing: number;
  /** Extra letter spacing in em (helps some readers with dyslexia); 0 = none. */
  letterSpacing: number;
  /** Focus mode also puts the window in full screen. */
  focusFullscreen: boolean;
}

export const LEADING_MIN = 1.3;
export const LEADING_MAX = 2.2;
export const LEADING_STEP = 0.05;
export const LEADING_DEFAULT = 1.7;
export const MEASURE_MIN = 45;
export const MEASURE_MAX = 90;
/** Shown when the user turns the limit on (close to the reader's designed width). */
export const MEASURE_DEFAULT = 70;
export const PARA_MIN = 0;
export const PARA_MAX = 3;
export const PARA_STEP = 0.25;
export const TRACKING_MIN = 0;
export const TRACKING_MAX = 0.08;
export const TRACKING_STEP = 0.01;
/** Width of one character for the line width: the average lower-case letter of a sans text face. */
export const EM_PER_CHAR = 0.5;

export const APPEARANCE_DEFAULTS: ReadingAppearance = {
  readerFont: 'inter',
  leading: LEADING_DEFAULT,
  measure: null,
  paraSpacing: 1,
  letterSpacing: 0,
  focusFullscreen: false,
};

/** Font stacks; Atkinson has no Greek, so Inter Text takes over those glyphs. `null` = the app font. */
export const FONT_STACKS: Record<ReaderFont, string | null> = {
  inter: null,
  atkinson: "'Atkinson Hyperlegible Next', 'Inter Text', system-ui, sans-serif",
  system: "system-ui, -apple-system, 'Segoe UI', Roboto, 'Noto Sans', sans-serif",
};

const clamp = (v: unknown, min: number, max: number, fallback: number): number => {
  const n = typeof v === 'number' && Number.isFinite(v) ? v : fallback;
  return Math.min(max, Math.max(min, n));
};
/** Rounds away float noise of range inputs (1.7500000002 → 1.75). */
const tidy = (v: number) => Math.round(v * 1000) / 1000;

/** Valid values for every field (persisted settings may be old, partial or edited by hand). */
export function sanitizeAppearance(p: Partial<Record<keyof ReadingAppearance, unknown>>): ReadingAppearance {
  const d = APPEARANCE_DEFAULTS;
  const m = p.measure;
  return {
    readerFont: READER_FONTS.includes(p.readerFont as ReaderFont) ? (p.readerFont as ReaderFont) : d.readerFont,
    leading: tidy(clamp(p.leading, LEADING_MIN, LEADING_MAX, d.leading)),
    measure: m === 'off' ? 'off' : typeof m === 'number' && Number.isFinite(m) ? Math.round(clamp(m, MEASURE_MIN, MEASURE_MAX, MEASURE_DEFAULT)) : null,
    paraSpacing: tidy(clamp(p.paraSpacing, PARA_MIN, PARA_MAX, d.paraSpacing)),
    letterSpacing: tidy(clamp(p.letterSpacing, TRACKING_MIN, TRACKING_MAX, d.letterSpacing)),
    focusFullscreen: typeof p.focusFullscreen === 'boolean' ? p.focusFullscreen : d.focusFullscreen,
  };
}

export type ReaderVar = '--reader-font' | '--reader-leading' | '--reader-measure' | '--reader-para' | '--reader-tracking';

/**
 * CSS variables for the settings; `null` removes the variable (the view's own value applies).
 * "No limit" is a width no panel reaches, so the views need no extra rule for it.
 */
export function readingVars(a: Pick<ReadingAppearance, 'readerFont' | 'leading' | 'measure' | 'paraSpacing' | 'letterSpacing'>): Record<ReaderVar, string | null> {
  const s = sanitizeAppearance(a);
  return {
    '--reader-font': FONT_STACKS[s.readerFont],
    '--reader-leading': s.leading === LEADING_DEFAULT ? null : String(s.leading),
    '--reader-measure': s.measure === null ? null : s.measure === 'off' ? '1000em' : `${tidy(s.measure * EM_PER_CHAR)}em`,
    '--reader-para': s.paraSpacing === 1 ? null : String(s.paraSpacing),
    '--reader-tracking': s.letterSpacing === 0 ? null : `${s.letterSpacing}em`,
  };
}

/** Sets or removes the variables on `el` (the document root). */
export function applyReadingVars(vars: Record<ReaderVar, string | null>, el: HTMLElement): void {
  for (const [k, v] of Object.entries(vars)) {
    if (v === null) el.style.removeProperty(k);
    else el.style.setProperty(k, v);
  }
}
