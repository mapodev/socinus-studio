/**
 * Legend bar under the reader header while a visual filter is on: the preset, one sample per
 * category in its colour and underline style with a plain-language label, a hint about uncoloured
 * words (a button that shows the text), and "Off". When the chosen preset does not apply to this
 * text (cases in Hebrew) the bar says so instead.
 */
import { useId, useState } from 'react';
import { Info } from 'lucide-react';
import type { Testament } from '../../../ipc/api';
import { useT } from '../../../app/i18n';
import { PRESETS } from './presets';
import { setVisualFilter } from './store';
import type { VfReader } from './useVfReader';
import './filters.css';

const SAMPLE: Readonly<Record<Testament, string>> = { NT: 'λόγος', OT: 'דָּבָר' };

export function VisualFilterLegend({ vf }: { vf: Pick<VfReader, 'preset' | 'unavailable' | 'testament'> }) {
  const t = useT();
  const [hint, setHint] = useState(false);
  const hintId = useId();
  const { preset, unavailable, testament } = vf;
  if (!testament) return null;

  if (!preset) {
    if (!unavailable) return null;
    return (
      <div className="vf-legend" role="status">
        <span>{t('vf.unavailable', { preset: t(`vf.preset.${unavailable}`) })}</span>
        <button type="button" className="vf-legend-off" onClick={() => setVisualFilter(null)}>
          {t('vf.off')}
        </button>
      </div>
    );
  }

  const hebrew = testament === 'OT';
  return (
    <div className="vf-legend" role="group" aria-label={t('vf.legend')}>
      <strong className="vf-legend-name">{t(`vf.preset.${preset}`)}</strong>
      {PRESETS[preset].categories[testament].map((cat, i) => (
        <span key={cat} className="vf-legend-item">
          <span className={`vf-sample${hebrew ? ' hebrew' : ''}`} data-vf={i + 1} lang={hebrew ? 'he' : 'grc'} aria-hidden>
            {SAMPLE[testament]}
          </span>
          {t(`vf.cat.${cat}`)}
        </span>
      ))}
      <button
        type="button"
        className={`vf-legend-hint${hint ? ' active' : ''}`}
        aria-label={t('vf.hintToggle')}
        aria-expanded={hint}
        aria-controls={hintId}
        title={t('vf.hint')}
        onClick={() => setHint((h) => !h)}
      >
        <Info size={13} />
      </button>
      <span id={hintId} className="vf-legend-hinttext" hidden={!hint}>
        {t('vf.hint')}
      </span>
      <button type="button" className="vf-legend-off" onClick={() => setVisualFilter(null)}>
        {t('vf.off')}
      </button>
    </div>
  );
}
