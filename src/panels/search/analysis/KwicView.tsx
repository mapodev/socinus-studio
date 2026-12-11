/**
 * Keyword in context (V040-ACCORDANCE #6): one line per loaded hit, the first marked word run in a
 * centred column, sortable by the left context (nearest word first), the keyword or the right
 * context. Uses only the excerpts the hit list already shows (protected editions keep their short
 * excerpts); nothing is exported. Loaded lazily with the "KWIC" view.
 */
import { useMemo, useState } from 'react';
import type { Seg } from '../../../ipc/api';
import { useT } from '../../../app/i18n';
import { useSettings } from '../../../app/store';
import { refText } from '../../../app/contextmenu/common';
import { VirtualList } from '../../../app/virtual/VirtualList';
import { head, kwicLine, sortKwic, tail, type KwicLine, type KwicSort } from './model';
import './texts';
import './analysis.css';

interface Props {
  hits: readonly { canonId: number; segs: Seg[] }[];
  total: number;
  more: boolean;
  onLoadMore: () => void;
  onOpen: (index: number) => void;
  protectedText: boolean;
  textLang?: string;
}

/** Characters of context on each side. */
const SIDE = 70;
const SORTS: readonly KwicSort[] = ['order', 'left', 'key', 'right'];

export function KwicView({ hits, total, more, onLoadMore, onOpen, protectedText, textLang }: Props) {
  const t = useT();
  const lang = useSettings((s) => s.uiLang);
  const [by, setBy] = useState<KwicSort>('order');
  const lines = useMemo(() => hits.map((h, i) => kwicLine(i, h.segs)).filter((l): l is KwicLine => l != null), [hits]);
  const sorted = useMemo(() => sortKwic(lines, by, lang), [lines, by, lang]);
  const rtl = textLang === 'hbo';
  return (
    <div className="hits-an">
      <div className="hits-an-bar">
        <label className="hits-kwic-sort">
          {t('hits.kwic.sort')}{' '}
          <select value={by} onChange={(e) => setBy(e.target.value as KwicSort)}>
            {SORTS.map((s) => (
              <option key={s} value={s}>
                {t(`hits.kwic.sort.${s}`)}
              </option>
            ))}
          </select>
        </label>
        {by !== 'order' && more && (
          <>
            <span className="muted">{t('hits.kwic.loaded', { n: hits.length.toLocaleString(lang), total: total.toLocaleString(lang) })}</span>
            <button type="button" className="search-link" onClick={onLoadMore}>
              {t('hits.kwic.loadMore')}
            </button>
          </>
        )}
        {protectedText && <span className="muted">{t('hits.kwic.protected')}</span>}
      </div>
      {hits.length > 0 && lines.length === 0 && <p className="muted search-empty">{t('hits.kwic.none')}</p>}
      <VirtualList
        count={sorted.length}
        rowHeight={30}
        resetKey={by}
        onNearEnd={by === 'order' ? onLoadMore : undefined}
        className="vlist hits-kwic"
        render={(i) => {
          const l = sorted[i]!;
          return (
            <button type="button" className={`hits-kwic-row${rtl ? ' rtl' : ''}`} onClick={() => onOpen(l.index)}>
              <span className="ref">{refText(hits[l.index]!.canonId)}</span>
              <span className="l" lang={textLang}>
                <span>{tail(l.left, SIDE)}</span>
              </span>
              <span className="k" lang={textLang}>
                {l.key}
              </span>
              <span className="r" lang={textLang}>
                {head(l.right, SIDE)}
              </span>
            </button>
          );
        }}
      />
    </div>
  );
}
