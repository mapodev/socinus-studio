/**
 * Speaking-time bar of the sermon editor (FEATURES L64, sermon editor depth): the estimated total
 * (own words plus the read-aloud passages in the chosen edition), the speaking rate (default per UI
 * language, adjustable per sermon) and an optional target with a gentle over/under note. The
 * rate and the target are document fields, so changing them is an undoable edit like any other.
 */
import { useState } from 'react';
import { Timer } from 'lucide-react';
import { useT } from '../../app/i18n';
import { TARGET_MAX, WPM_MAX, WPM_MIN } from './model';
import { minutes, targetStatus, type TimeEstimate } from './timing';
import './texts';

/** A number field that reports whole numbers on blur or Enter (empty = null); keyed by its value. */
function NumberField({ value, placeholder, label, title, min, max, onCommit }: { value: number | undefined; placeholder: string; label: string; title?: string; min: number; max: number; onCommit: (v: number | null) => void }) {
  const [text, setText] = useState(value != null ? String(value) : '');
  const commit = () => {
    const n = Number(text.trim());
    if (text.trim() === '') onCommit(null);
    else if (Number.isFinite(n) && Math.round(n) >= min && Math.round(n) <= max) onCommit(Math.round(n));
    else setText(value != null ? String(value) : '');
  };
  return (
    <label className="sermon-num-field" title={title}>
      <span>{label}</span>
      <input
        type="number"
        inputMode="numeric"
        min={min}
        max={max}
        value={text}
        placeholder={placeholder}
        onChange={(e) => setText(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            commit();
          }
        }}
      />
    </label>
  );
}

export function TimingBar({
  estimate,
  edition,
  wpm,
  defaultWpm,
  targetMin,
  onWpm,
  onTarget,
}: {
  estimate: TimeEstimate;
  edition: string;
  /** The document's own rate (absent: the default). */
  wpm: number | undefined;
  defaultWpm: number;
  targetMin: number | undefined;
  onWpm: (v: number | null) => void;
  onTarget: (v: number | null) => void;
}) {
  const t = useT();
  const status = targetStatus(estimate.totalSeconds, targetMin);
  const diff = targetMin ? Math.abs(Math.round(targetMin - estimate.totalSeconds / 60)) : 0;
  return (
    <div className="sermon-timing" role="group" aria-label={t('sermon.time')}>
      <span className="sermon-timing-total" title={t('sermon.timeTitle', { edition, wpm: estimate.wpm })}>
        <Timer size={14} aria-hidden /> {t('sermon.time')}: <strong>{t('sermon.timeTotal', { n: minutes(estimate.totalSeconds) })}</strong>
      </span>
      {estimate.unknown > 0 && <span className="muted small">{t('sermon.timeUnknown', { n: estimate.unknown })}</span>}
      <NumberField key={`w${wpm ?? ''}`} value={wpm} placeholder={String(defaultWpm)} label={t('sermon.wpm')} title={t('sermon.wpmHint', { n: defaultWpm })} min={WPM_MIN} max={WPM_MAX} onCommit={onWpm} />
      <NumberField key={`t${targetMin ?? ''}`} value={targetMin} placeholder="–" label={t('sermon.target')} min={1} max={TARGET_MAX} onCommit={onTarget} />
      {status && (
        <span className={`sermon-target sermon-target-${status}`} role="status">
          {status === 'on' ? t('sermon.target.on') : t(`sermon.target.${status}`, { n: Math.max(1, diff) })}
        </span>
      )}
    </div>
  );
}
