/**
 * Settings › Reading › Typeface and layout: reading font, line height, line width, paragraph and
 * letter spacing, focus mode in full screen, with a live preview. Every change is one undo entry
 * (`recordSettingsChange`); a slider drag coalesces into one entry per setting.
 */
import { useEffect, type ReactNode } from 'react';
import { recordSettingsChange } from '../undo';
import { useT } from '../i18n';
import { useSettings } from '../store';
import {
  APPEARANCE_DEFAULTS, applyReadingVars, FONT_STACKS, LEADING_MAX, LEADING_MIN, LEADING_STEP, MEASURE_DEFAULT, MEASURE_MAX, MEASURE_MIN,
  PARA_MAX, PARA_MIN, PARA_STEP, READER_FONTS, readingVars, TRACKING_MAX, TRACKING_MIN, TRACKING_STEP, type ReaderFont, type ReadingAppearance as Appearance,
} from './model';
import './texts';
import './appearance.css';

/** Sets the `--reader-*` variables on the document root whenever the settings change (App). */
export function useReadingVars(): void {
  const readerFont = useSettings((s) => s.readerFont);
  const leading = useSettings((s) => s.leading);
  const measure = useSettings((s) => s.measure);
  const paraSpacing = useSettings((s) => s.paraSpacing);
  const letterSpacing = useSettings((s) => s.letterSpacing);
  useEffect(
    () => applyReadingVars(readingVars({ readerFont, leading, measure, paraSpacing, letterSpacing }), document.documentElement),
    [readerFont, leading, measure, paraSpacing, letterSpacing],
  );
}

const FONT_NAMES: Record<Exclude<ReaderFont, 'system'>, string> = { inter: 'Inter', atkinson: 'Atkinson Hyperlegible Next' };
type MeasureMode = 'auto' | 'limit' | 'off';

/** One undoable settings change; sliders pass their key so a drag becomes one entry. */
function change(labelKey: string, patch: Partial<Appearance>, coalesce?: string): void {
  recordSettingsChange(labelKey, () => useSettings.getState().setAppearance(patch), coalesce);
}

function Row({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <div className="set-row">
      <div className="set-row-text">
        <div className="set-label">{label}</div>
        {hint && <div className="set-hint">{hint}</div>}
      </div>
      <div className="set-control">{children}</div>
    </div>
  );
}

function Slider({ label, value, min, max, step, text, onChange }: { label: string; value: number; min: number; max: number; step: number; text: string; onChange: (v: number) => void }) {
  return (
    <div className="set-font">
      <input type="range" min={min} max={max} step={step} value={value} aria-label={label} aria-valuetext={text} onChange={(e) => onChange(Number(e.target.value))} />
      <span className="set-num ra-value">{text}</span>
    </div>
  );
}

export function ReadingAppearance() {
  const t = useT();
  // One selector per field: the section re-renders only for the settings it shows.
  const s = {
    uiLang: useSettings((x) => x.uiLang),
    readerFont: useSettings((x) => x.readerFont),
    leading: useSettings((x) => x.leading),
    measure: useSettings((x) => x.measure),
    paraSpacing: useSettings((x) => x.paraSpacing),
    letterSpacing: useSettings((x) => x.letterSpacing),
    fontSize: useSettings((x) => x.fontSize),
    verseNumbers: useSettings((x) => x.verseNumbers),
    focusFullscreen: useSettings((x) => x.focusFullscreen),
  };
  const num = (v: number, digits: number) => new Intl.NumberFormat(s.uiLang, { minimumFractionDigits: digits, maximumFractionDigits: digits }).format(v);
  const mode: MeasureMode = s.measure === null ? 'auto' : s.measure === 'off' ? 'off' : 'limit';
  const isDefault = s.readerFont === APPEARANCE_DEFAULTS.readerFont && s.leading === APPEARANCE_DEFAULTS.leading && s.measure === APPEARANCE_DEFAULTS.measure
    && s.paraSpacing === APPEARANCE_DEFAULTS.paraSpacing && s.letterSpacing === APPEARANCE_DEFAULTS.letterSpacing;
  const fontLabel = (f: ReaderFont) => (f === 'system' ? t('appearance.font.system') : FONT_NAMES[f]);
  return (
    <>
      <div className="set-group-title">{t('appearance.title')}</div>
      <Row label={t('appearance.font')} hint={t('appearance.fontHint')}>
        <div className="set-seg ra-fonts" role="radiogroup" aria-label={t('appearance.font')}>
          {READER_FONTS.map((f) => (
            <button
              key={f}
              type="button"
              role="radio"
              aria-checked={s.readerFont === f}
              className={s.readerFont === f ? 'on' : ''}
              style={{ fontFamily: FONT_STACKS[f] ?? undefined }}
              onClick={() => change('undo.appearance.font', { readerFont: f })}
            >
              {fontLabel(f)}
            </button>
          ))}
        </div>
      </Row>
      <Row label={t('appearance.leading')}>
        <Slider label={t('appearance.leading')} value={s.leading} min={LEADING_MIN} max={LEADING_MAX} step={LEADING_STEP} text={num(s.leading, 2)}
          onChange={(leading) => change('undo.appearance.leading', { leading }, 'setting:leading')} />
      </Row>
      <Row label={t('appearance.measure')} hint={t('appearance.measureHint')}>
        <div className="ra-measure">
          <div className="set-seg" role="radiogroup" aria-label={t('appearance.measure')}>
            {(['auto', 'limit', 'off'] as const).map((m) => (
              <button key={m} type="button" role="radio" aria-checked={mode === m} className={mode === m ? 'on' : ''}
                onClick={() => change('undo.appearance.measure', { measure: m === 'auto' ? null : m === 'off' ? 'off' : MEASURE_DEFAULT })}>
                {t(`appearance.measure.${m}`)}
              </button>
            ))}
          </div>
          {typeof s.measure === 'number' && (
            <Slider label={t('appearance.measure')} value={s.measure} min={MEASURE_MIN} max={MEASURE_MAX} step={1} text={t('appearance.measureChars', { n: s.measure })}
              onChange={(measure) => change('undo.appearance.measure', { measure }, 'setting:measure')} />
          )}
        </div>
      </Row>
      <Row label={t('appearance.paraSpacing')}>
        <Slider label={t('appearance.paraSpacing')} value={s.paraSpacing} min={PARA_MIN} max={PARA_MAX} step={PARA_STEP} text={`${Math.round(s.paraSpacing * 100)} %`}
          onChange={(paraSpacing) => change('undo.appearance.paraSpacing', { paraSpacing }, 'setting:paraSpacing')} />
      </Row>
      <Row label={t('appearance.letterSpacing')} hint={t('appearance.letterSpacingHint')}>
        <Slider label={t('appearance.letterSpacing')} value={s.letterSpacing} min={TRACKING_MIN} max={TRACKING_MAX} step={TRACKING_STEP} text={`${num(s.letterSpacing, 2)} em`}
          onChange={(letterSpacing) => change('undo.appearance.letterSpacing', { letterSpacing }, 'setting:letterSpacing')} />
      </Row>
      <div className="ra-preview" style={{ fontSize: s.fontSize }}>
        <p>
          {s.verseNumbers && <sup>1</sup>}
          {t('appearance.preview')}
        </p>
        <p>
          {s.verseNumbers && <sup>3</sup>}
          {t('appearance.preview2')}
        </p>
      </div>
      <Row label={t('appearance.focusFullscreen')} hint={t('appearance.focusFullscreenHint')}>
        <button type="button" role="switch" aria-checked={s.focusFullscreen} aria-label={t('appearance.focusFullscreen')} className={`set-switch${s.focusFullscreen ? ' on' : ''}`}
          onClick={() => change('undo.appearance.focusFullscreen', { focusFullscreen: !s.focusFullscreen })}>
          <span />
        </button>
      </Row>
      <Row label={t('appearance.reset')}>
        <button type="button" className="set-button" disabled={isDefault}
          onClick={() => change('undo.appearance.reset', { ...APPEARANCE_DEFAULTS, focusFullscreen: s.focusFullscreen })}>
          {t('appearance.reset')}
        </button>
      </Row>
    </>
  );
}
