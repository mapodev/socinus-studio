/**
 * Reading aids of focus mode (FEATURES C6): continuous scroll in the Bible reader, the reading
 * ruler and the typography presets of focus mode. Persisted on their own (`sozzini.focusReading`)
 * so they stay out of the shared settings store; like focus mode itself they are view settings,
 * not undo entries.
 *
 * - Continuous scroll: read mode shows the neighbouring chapters above and below the current one
 *   (panels/reader/continuous.ts). It applies in every reader, not only in focus mode.
 * - Reading ruler: a band over the text that follows the pointer or ↑/↓; the rest is dimmed
 *   (`ruler.ts`, `ReadingRuler.tsx`). Bible and work readers.
 * - Typography presets: line width, text size and line height while focus mode is on; `null`
 *   keeps the values of Settings › Reading.
 *
 * The actions (`reading-ruler`, `continuous-scroll`) are registered by `focusMode.ts`: the readers
 * import this module, and the action registry imports the readers.
 */
import { useMemo, type CSSProperties } from 'react';
import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { translate } from '../i18n';
import { useSettings } from '../store';
import { useUi } from '../ui';
import { RULER_DIM_DEFAULT, RULER_DIM_MAX, RULER_DIM_MIN, RULER_LINES_DEFAULT, RULER_LINES_MAX, RULER_LINES_MIN } from './ruler';
import './texts';

export type FocusWidth = 'narrow' | 'medium' | 'wide';
export type FocusSize = 'small' | 'medium' | 'large';
export type FocusLeading = 'tight' | 'normal' | 'loose';
export const FOCUS_WIDTHS: readonly FocusWidth[] = ['narrow', 'medium', 'wide'];
export const FOCUS_SIZES: readonly FocusSize[] = ['small', 'medium', 'large'];
export const FOCUS_LEADINGS: readonly FocusLeading[] = ['tight', 'normal', 'loose'];

/** Characters per line of each width preset (`EM_PER_CHAR` = 0.5em per character). */
export const WIDTH_CHARS: Record<FocusWidth, number> = { narrow: 55, medium: 66, wide: 80 };
/** Factor on the reader's text size. */
export const SIZE_SCALE: Record<FocusSize, number> = { small: 0.9, medium: 1.1, large: 1.3 };
export const LEADING_VALUE: Record<FocusLeading, number> = { tight: 1.45, normal: 1.7, loose: 2 };

export interface FocusReading {
  continuous: boolean;
  ruler: boolean;
  /** Height of the ruler band in text lines. */
  rulerLines: number;
  /** Opacity of the dimming outside the band (0..1). */
  rulerDim: number;
  width: FocusWidth | null;
  size: FocusSize | null;
  leading: FocusLeading | null;
}

export const FOCUS_READING_DEFAULTS: FocusReading = {
  continuous: false,
  ruler: false,
  rulerLines: RULER_LINES_DEFAULT,
  rulerDim: RULER_DIM_DEFAULT,
  width: null,
  size: null,
  leading: null,
};

const num = (v: unknown, min: number, max: number, fallback: number, step: number): number => {
  const n = typeof v === 'number' && Number.isFinite(v) ? v : fallback;
  return Math.round(Math.min(max, Math.max(min, n)) / step) * step;
};
const oneOf = <T extends string>(list: readonly T[], v: unknown): T | null => (list.includes(v as T) ? (v as T) : null);

/** Valid values for every field (persisted data may be old, partial or edited by hand). */
export function sanitizeFocusReading(p: Partial<Record<keyof FocusReading, unknown>>): FocusReading {
  const d = FOCUS_READING_DEFAULTS;
  return {
    continuous: typeof p.continuous === 'boolean' ? p.continuous : d.continuous,
    ruler: typeof p.ruler === 'boolean' ? p.ruler : d.ruler,
    rulerLines: num(p.rulerLines, RULER_LINES_MIN, RULER_LINES_MAX, d.rulerLines, 1),
    rulerDim: Math.round(num(p.rulerDim, RULER_DIM_MIN, RULER_DIM_MAX, d.rulerDim, 0.05) * 100) / 100,
    width: oneOf(FOCUS_WIDTHS, p.width),
    size: oneOf(FOCUS_SIZES, p.size),
    leading: oneOf(FOCUS_LEADINGS, p.leading),
  };
}

interface FocusReadingStore extends FocusReading {
  set: (patch: Partial<FocusReading>) => void;
}

export const FOCUS_READING_KEY = 'sozzini.focusReading';

export const useFocusReading = create<FocusReadingStore>()(
  persist(
    (set) => ({
      ...FOCUS_READING_DEFAULTS,
      set: (patch) => set((s) => sanitizeFocusReading({ ...s, ...patch })),
    }),
    {
      name: FOCUS_READING_KEY,
      partialize: ({ set: _set, ...data }) => data,
      merge: (persisted, current) => ({ ...current, ...sanitizeFocusReading((persisted ?? {}) as Partial<FocusReading>) }),
    },
  ),
);

// Other windows of the app share the settings: follow their changes.
if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
  window.addEventListener('storage', (e: StorageEvent) => {
    if (e.key === FOCUS_READING_KEY) void useFocusReading.persist.rehydrate();
  });
}

export type FocusVar = '--reader-measure' | '--reader-leading' | '--focus-scale';

/**
 * CSS variables of the typography presets, set on the app element while focus mode is on (they
 * override the `--reader-*` values of the document root); a preset left at `null` sets nothing.
 */
export function focusTypographyVars(f: Pick<FocusReading, 'width' | 'size' | 'leading'>): Partial<Record<FocusVar, string>> {
  const out: Partial<Record<FocusVar, string>> = {};
  if (f.width) out['--reader-measure'] = `${WIDTH_CHARS[f.width] / 2}em`;
  if (f.leading) out['--reader-leading'] = String(LEADING_VALUE[f.leading]);
  if (f.size) out['--focus-scale'] = String(SIZE_SCALE[f.size]);
  return out;
}

/** Style of the app element: the typography presets while focus mode is on (App). */
export function useFocusTypography(active: boolean): CSSProperties | undefined {
  const width = useFocusReading((s) => s.width);
  const size = useFocusReading((s) => s.size);
  const leading = useFocusReading((s) => s.leading);
  return useMemo(() => (active ? (focusTypographyVars({ width, size, leading }) as CSSProperties) : undefined), [active, width, size, leading]);
}

const notice = (key: string) => useUi.getState().showNotice({ text: translate(useSettings.getState().uiLang, key) });

/** Turns the reading ruler on or off (shortcut, one box, focus bar). */
export function toggleRuler(): void {
  const on = !useFocusReading.getState().ruler;
  useFocusReading.getState().set({ ruler: on });
  notice(on ? 'focus.rulerOn' : 'focus.rulerOff');
}

/** Turns continuous scroll on or off. */
export function toggleContinuous(): void {
  const on = !useFocusReading.getState().continuous;
  useFocusReading.getState().set({ continuous: on });
  notice(on ? 'focus.continuousOn' : 'focus.continuousOff');
}

export const RULER_KEYS = 'mod+alt+u';

