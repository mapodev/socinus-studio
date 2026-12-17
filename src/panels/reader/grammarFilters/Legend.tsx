/**
 * Legend bar of the grammar filters under the reader header: one toggle per filter (sample in its
 * slot style, name, hits in this chapter), and previous/next hit with the position among the hit
 * verses. Shown while the panel has filters and the reader is not in parallel mode.
 */
import { ChevronDown, ChevronUp } from 'lucide-react';
import { useT } from '../../../app/i18n';
import { filterLabel, hitPosition, toggleFilter } from './model';
import type { GfReader } from './useGrammarFilters';
import './texts';
import './filters.css';

interface Props {
  gf: Pick<GfReader, 'testament' | 'filters' | 'items' | 'hits' | 'save'>;
  /** Canon id of the focused verse, or null. */
  current: number | null;
  onStep: (dir: 1 | -1) => void;
}

export function GrammarFilterLegend({ gf, current, onStep }: Props) {
  const t = useT();
  const { testament, filters, items, hits, save } = gf;
  if (!testament || items.length === 0) return null;
  const at = hitPosition(hits, current);
  return (
    <div className="gf-legend" role="group" aria-label={t('gf.legend')}>
      <strong className="gf-legend-name">{t('gf.legend')}</strong>
      {items.map((it) => {
        const name = filterLabel(it.filter, t);
        const count =
          it.status === 'ready' ? String(it.matches ?? 0)
          : it.status === 'loading' ? '…'
          : it.status === 'off' ? ''
          : '—';
        const title =
          it.status === 'ready' ? `${t('gf.count', { n: it.matches ?? 0 })}${it.truncated ? ` · ${t('gf.truncated')}` : ''}`
          : it.status === 'loading' ? t('gf.loading')
          : it.status === 'other' ? t('gf.other')
          : it.status === 'error' ? (it.error === 'load' ? t('gf.loadError') : t(`grammar.err.${it.error}`))
          : t('gf.toggle', { name });
        return (
          <button
            key={it.filter.id}
            type="button"
            className="gf-item"
            data-status={it.status}
            aria-pressed={it.filter.on}
            aria-label={`${name}${count ? ` · ${title}` : ''}`}
            title={title}
            onClick={() => save(toggleFilter(filters, it.filter.id))}
          >
            <span className="gf-sample" data-gf={it.slot} aria-hidden>
              Aa
            </span>
            <span>{name}</span>
            {count && <span className="gf-count">{count}</span>}
          </button>
        );
      })}
      <span className="gf-nav">
        <button type="button" disabled={hits.length === 0} aria-label={t('gf.prevHit')} title={t('gf.prevHit')} onClick={() => onStep(-1)}>
          <ChevronUp size={14} />
        </button>
        <span className="gf-pos" aria-live="polite">
          {hits.length === 0 ? t('gf.noHits') : at == null ? `– / ${hits.length}` : t('gf.position', { i: at, n: hits.length })}
        </span>
        <button type="button" disabled={hits.length === 0} aria-label={t('gf.nextHit')} title={t('gf.nextHit')} onClick={() => onStep(1)}>
          <ChevronDown size={14} />
        </button>
      </span>
    </div>
  );
}
