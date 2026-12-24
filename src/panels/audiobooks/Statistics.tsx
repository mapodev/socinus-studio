/**
 * The statistics tab of the audiobooks panel (plan 1.0.0 AB3): the listening time by day, month
 * and year (AB4, `Listening`, the app's rules and the days synced from the phone) above what the
 * library holds and how far it is heard (from the books' positions), the books being listened to
 * with their progress, and the books finished last.
 */
import { useMemo, type CSSProperties } from 'react';
import { plural, useT } from '../../app/i18n';
import { useSettings } from '../../app/store';
import { formatDuration, fraction, whenPlayed } from '../../app/audio/format';
import type { AudiobookItem } from '../../ipc/api';
import { Listening } from './Listening';
import { bookState, libraryStats } from './model';
import { Cover, Progress } from './ui';
import './panelTexts';

interface StatisticsProps {
  books: AudiobookItem[];
  onOpenBook: (id: string) => void;
}

export function Statistics({ books, onOpenBook }: StatisticsProps) {
  const t = useT();
  const lang = useSettings((s) => s.uiLang);
  const s = useMemo(() => libraryStats(books), [books]);
  const listening = useMemo(() => books.filter((b) => bookState(b) === 'listening').sort((a, b) => (b.lastPlayedAt ?? 0) - (a.lastPlayedAt ?? 0)), [books]);
  const finished = useMemo(() => books.filter((b) => b.finishedAt != null).sort((a, b) => (b.finishedAt ?? 0) - (a.finishedAt ?? 0)).slice(0, 8), [books]);
  const share = fraction(s.heardMs, s.totalMs);

  const tiles: { key: string; value: string; label: string }[] = [
    { key: 'books', value: String(s.books), label: t(plural('audiobooks.stats.books', s.books, lang)) },
    { key: 'total', value: formatDuration(s.totalMs, lang), label: t('audiobooks.stats.total') },
    { key: 'heard', value: formatDuration(s.heardMs, lang), label: t('audiobooks.stats.heard') },
    { key: 'ahead', value: formatDuration(s.aheadMs, lang), label: t('audiobooks.stats.ahead') },
    { key: 'finished', value: String(s.finished), label: t(plural('audiobooks.stats.finished', s.finished, lang)) },
    { key: 'listening', value: String(s.listening), label: t(plural('audiobooks.stats.listening', s.listening, lang)) },
  ];
  return (
    <div className="ab-stats">
      <Listening onOpenBook={onOpenBook} />
      <h3 className="ab-h3">{t('audiobooks.stats.library')}</h3>
      {books.length === 0 ? (
        <p className="ab-none">{t('audiobooks.stats.empty')}</p>
      ) : (
        <section className="ab-stats-head" aria-label={t('audiobooks.stats.library')}>
          <Ring value={share} label={t('audiobooks.stats.share', { pct: Math.round(share * 100) })} caption={t('audiobooks.stats.ring')} />
          <ul className="ab-tiles">
            {tiles.map((x, i) => (
              <li key={x.key} className="ab-tile" style={{ '--i': i } as CSSProperties}>
                <span className="ab-tile-value">{x.value}</span>
                <span className="ab-tile-label">{x.label}</span>
              </li>
            ))}
          </ul>
        </section>
      )}

      {listening.length > 0 && (
        <section className="ab-stats-sec">
          <h3 className="ab-h3">{t('audiobooks.stats.inProgress')}</h3>
          <ul className="ab-stat-list">
            {listening.map((b) => {
              const v = fraction(b.positionMs, b.totalMs);
              return (
                <li key={b.id}>
                  <button type="button" className="ab-stat-row" onClick={() => onOpenBook(b.id)}>
                    <Cover book={b} title={b.title} className="ab-stat-cover" />
                    <span className="ab-stat-text">
                      <span className="ab-stat-title">{b.title}</span>
                      <Progress value={v} className="ab-stat-progress" />
                    </span>
                    <span className="ab-stat-pct">{Math.round(v * 100)} %</span>
                  </button>
                </li>
              );
            })}
          </ul>
        </section>
      )}

      {finished.length > 0 && (
        <section className="ab-stats-sec">
          <h3 className="ab-h3">{t('audiobooks.stats.recentlyFinished')}</h3>
          <ul className="ab-stat-list">
            {finished.map((b) => (
              <li key={b.id}>
                <button type="button" className="ab-stat-row" onClick={() => onOpenBook(b.id)}>
                  <Cover book={b} title={b.title} className="ab-stat-cover" />
                  <span className="ab-stat-text">
                    <span className="ab-stat-title">{b.title}</span>
                    <span className="ab-stat-sub">{b.author}</span>
                  </span>
                  <span className="ab-stat-when">{whenPlayed(b.finishedAt!, lang)}</span>
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

/** The heard share of the library as a ring that draws itself in. */
function Ring({ value, label, caption }: { value: number; label: string; caption: string }) {
  const r = 42;
  const c = 2 * Math.PI * r;
  const pct = Math.round(Math.min(1, Math.max(0, value)) * 100);
  return (
    <figure className="ab-ring" role="img" aria-label={label}>
      <svg viewBox="0 0 100 100" aria-hidden>
        <circle className="ab-ring-track" cx="50" cy="50" r={r} />
        <circle className="ab-ring-fill" cx="50" cy="50" r={r} strokeDasharray={c} style={{ '--off': c * (1 - value), '--len': c } as CSSProperties} />
      </svg>
      <figcaption aria-hidden>
        <span className="ab-ring-pct">{pct} %</span>
        <span className="ab-ring-label">{caption}</span>
      </figcaption>
    </figure>
  );
}
