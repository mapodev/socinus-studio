/**
 * The reading menu of the focus bar (FEATURES C6): continuous scroll, the reading ruler (height and
 * dimming) and the typography presets of focus mode (line width, text size, line height). Changes
 * apply at once and are persisted (`focusReading.ts`). Esc or a click outside closes the menu
 * (Esc closes it before it would leave focus mode: it is a dialog).
 */
import { useEffect, useId, useRef } from 'react';
import { formatKeys } from '../actions';
import { useT } from '../i18n';
import {
  FOCUS_LEADINGS, FOCUS_SIZES, FOCUS_WIDTHS, RULER_KEYS, useFocusReading, type FocusLeading, type FocusReading, type FocusSize, type FocusWidth,
} from './focusReading';
import { RULER_DIM_MAX, RULER_DIM_MIN, RULER_LINES_MAX, RULER_LINES_MIN } from './ruler';
import './texts';

function Presets<T extends string>({ label, list, value, prefix, onPick }: { label: string; list: readonly T[]; value: T | null; prefix: string; onPick: (v: T | null) => void }) {
  const t = useT();
  return (
    <div className="fm-row">
      <span>{label}</span>
      <span className="fm-seg" role="group" aria-label={label}>
        <button type="button" aria-pressed={value === null} onClick={() => onPick(null)}>{t('focus.preset.default')}</button>
        {list.map((v) => (
          <button key={v} type="button" aria-pressed={value === v} onClick={() => onPick(v)}>{t(`${prefix}.${v}`)}</button>
        ))}
      </span>
    </div>
  );
}

export function FocusMenu({ onClose }: { onClose: () => void }) {
  const t = useT();
  const f = useFocusReading();
  const set = (patch: Partial<FocusReading>) => f.set(patch);
  const ref = useRef<HTMLDivElement>(null);
  const id = useId();

  useEffect(() => {
    ref.current?.querySelector<HTMLElement>('input, button')?.focus();
    const onDown = (e: PointerEvent) => {
      const el = e.target as HTMLElement | null;
      if (!ref.current?.contains(el) && !el?.closest('.fm-menu-btn')) onClose();
    };
    document.addEventListener('pointerdown', onDown, true);
    return () => document.removeEventListener('pointerdown', onDown, true);
  }, [onClose]);

  return (
    <div
      ref={ref}
      className="fm-menu"
      role="dialog"
      aria-labelledby={`${id}-h`}
      onKeyDown={(e) => {
        if (e.key !== 'Escape') return;
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }}
    >
      <h2 id={`${id}-h`}>{t('focus.aids')}</h2>
      <label className="fm-check">
        <input type="checkbox" checked={f.continuous} onChange={(e) => set({ continuous: e.target.checked })} />
        <span>{t('focus.continuous')}</span>
      </label>
      <label className="fm-check">
        <input type="checkbox" checked={f.ruler} onChange={(e) => set({ ruler: e.target.checked })} />
        <span>{t('focus.ruler')}</span>
        <span className="fm-keys">{formatKeys(RULER_KEYS)}</span>
      </label>
      <div className="fm-row">
        <span>{t('focus.rulerLines')}</span>
        <input
          type="range" min={RULER_LINES_MIN} max={RULER_LINES_MAX} step={1} value={f.rulerLines} disabled={!f.ruler}
          aria-label={t('focus.rulerLines')} aria-valuetext={t('focus.lines', { n: f.rulerLines })}
          onChange={(e) => set({ rulerLines: Number(e.target.value) })}
        />
      </div>
      <div className="fm-row">
        <span>{t('focus.rulerDim')}</span>
        <input
          type="range" min={RULER_DIM_MIN} max={RULER_DIM_MAX} step={0.05} value={f.rulerDim} disabled={!f.ruler}
          aria-label={t('focus.rulerDim')} aria-valuetext={`${Math.round(f.rulerDim * 100)} %`}
          onChange={(e) => set({ rulerDim: Number(e.target.value) })}
        />
      </div>
      <h2>{t('focus.typography')}</h2>
      <Presets<FocusWidth> label={t('appearance.measure')} list={FOCUS_WIDTHS} value={f.width} prefix="focus.width" onPick={(width) => set({ width })} />
      <Presets<FocusSize> label={t('focus.size')} list={FOCUS_SIZES} value={f.size} prefix="focus.size" onPick={(size) => set({ size })} />
      <Presets<FocusLeading> label={t('appearance.leading')} list={FOCUS_LEADINGS} value={f.leading} prefix="focus.leading" onPick={(leading) => set({ leading })} />
    </div>
  );
}
