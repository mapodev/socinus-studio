/**
 * Listening time (plan 1.0.0 AB4, acceptance 16): the section above the library statistics. The
 * app's views (the last 7 or 30 days, a month, a year, everything) with the time heard, the
 * playing time it covered (10 minutes at 2× are 10 minutes heard and 20 minutes of the book),
 * bars per day or month, the streaks, the milestones in hours and the books of the period. The
 * figures come from Rust (`audiobooks::stats`, the app's rules) and include the days synced from
 * the phone.
 */
import { useMemo, useState, type CSSProperties, type ReactNode } from 'react';
import { Award, BookCheck, Check, ChevronLeft, ChevronRight, Flame, Trophy } from 'lucide-react';
import { plural, useT } from '../../app/i18n';
import { useSettings } from '../../app/store';
import { errorText, useUserData } from '../../app/userData';
import { formatDuration } from '../../app/audio/format';
import { useAudio } from '../../app/audio/store';
import { audiobooksApi, inTauri, type ListeningStats } from '../../ipc/api';
import {
  barHeights,
  barLabel,
  barTitle,
  canShift,
  cursorOf,
  labelEvery,
  LISTENING_PERIODS,
  milestoneProgress,
  navigable,
  pageTitle,
  shift,
  viewOf,
  type Cursor,
  type ListeningPeriod,
} from './listeningModel';
import { Progress, Tabs } from './ui';
import './panelTexts';

export function Listening({ onOpenBook }: { onOpenBook: (id: string) => void }) {
  const t = useT();
  const lang = useSettings((s) => s.uiLang);
  const [period, setPeriod] = useState<ListeningPeriod>('week');
  const [cursor, setCursor] = useState<Cursor | null>(null);
  // the figures follow the player too (a pause or stop wrote the time heard)
  const playerKey = useAudio((s) => `${s.player?.id ?? ''}|${s.player?.status ?? ''}`);
  const here = cursor ?? cursorOf(new Date().toISOString().slice(0, 10));
  const view = viewOf(period, here);
  const viewKey = JSON.stringify(view);
  const stats = useUserData(() => (inTauri() ? audiobooksApi.listeningStats(view) : Promise.resolve(null)), ['audiobooks'], [viewKey, playerKey]);
  const s = stats.data ?? null;
  const at = cursor ?? (s ? cursorOf(s.today) : here);

  const choose = (p: ListeningPeriod) => {
    setPeriod(p);
    if (s) setCursor(cursorOf(s.today));
  };
  const step = (delta: -1 | 1) => setCursor(shift(period, at, delta));

  if (stats.error != null && !s) {
    return (
      <p className="ab-error" role="alert">
        {errorText(stats.error, t)}
      </p>
    );
  }
  if (!s) return <section className="ab-listen is-loading" aria-busy="true" aria-label={t('audiobooks.listen.title')} />;
  if (s.overall.listenedMs <= 0) {
    return (
      <section className="ab-listen ab-listen-empty" aria-label={t('audiobooks.listen.title')}>
        <h3 className="ab-h3">{t('audiobooks.listen.title')}</h3>
        <p>{t('audiobooks.listen.empty')}</p>
      </section>
    );
  }
  return (
    <section className="ab-listen" aria-label={t('audiobooks.listen.title')}>
      <header className="ab-listen-head">
        <div className="ab-listen-hero">
          <span className="ab-eyebrow">{t(`audiobooks.listen.heading.${period}`)}</span>
          <span className="ab-listen-big" key={`${viewKey}|${s.summary.listenedMs}`}>
            {formatDuration(s.summary.listenedMs, lang)}
          </span>
          <span className="ab-listen-sub">
            {[
              t('audiobooks.listen.content', {
                time: formatDuration(s.summary.contentMs, lang),
              }),
              s.summary.elapsedDays > 0
                ? t('audiobooks.listen.average', {
                    time: formatDuration(s.summary.averageMs, lang),
                  })
                : null,
              t(plural('audiobooks.listen.days', s.summary.listeningDays, lang), { n: s.summary.listeningDays }),
            ]
              .filter(Boolean)
              .join(' · ')}
          </span>
        </div>
        <div className="ab-listen-controls">
          <Tabs
            className="ab-listen-periods"
            label={t('audiobooks.listen.period')}
            value={period}
            onChange={choose}
            tabs={LISTENING_PERIODS.map((p) => ({
              key: p,
              label: t(`audiobooks.listen.period.${p}`),
            }))}
          />
          <span className="ab-listen-today">
            {t('audiobooks.listen.today', {
              time: formatDuration(s.todayMs, lang),
            })}
          </span>
        </div>
      </header>

      {navigable(period) && (
        <div className="ab-listen-nav">
          <button
            type="button"
            className="ab-icon"
            onClick={() => step(-1)}
            disabled={!canShift(period, at, -1, s.today, s.firstDay)}
            aria-label={t('audiobooks.listen.earlier')}
            title={t('audiobooks.listen.earlier')}
          >
            <ChevronLeft size={16} aria-hidden />
          </button>
          <span className="ab-listen-page" aria-live="polite">
            {pageTitle(period, at, lang)}
          </span>
          <button
            type="button"
            className="ab-icon"
            onClick={() => step(1)}
            disabled={!canShift(period, at, 1, s.today, s.firstDay)}
            aria-label={t('audiobooks.listen.later')}
            title={t('audiobooks.listen.later')}
          >
            <ChevronRight size={16} aria-hidden />
          </button>
        </div>
      )}

      {period !== 'total' && <Bars stats={s} period={period} viewKey={viewKey} />}

      <ul className="ab-listen-facts">
        <Fact i={0} icon={<Flame size={16} aria-hidden />} value={String(s.streaks.current)} label={t(plural('audiobooks.listen.streak', s.streaks.current, lang))} hot={s.streaks.current > 0} />
        <Fact i={1} icon={<Trophy size={16} aria-hidden />} value={String(s.streaks.longest)} label={t(plural('audiobooks.listen.longest', s.streaks.longest, lang))} />
        <Fact i={2} icon={<BookCheck size={16} aria-hidden />} value={String(s.finishedBooks)} label={t(plural('audiobooks.listen.finished', s.finishedBooks, lang))} />
        <li className="ab-fact ab-fact-goal" style={{ '--i': 3 } as CSSProperties}>
          <span className="ab-fact-icon" aria-hidden>
            <Award size={16} />
          </span>
          <span className="ab-fact-value">{formatDuration(s.overall.listenedMs, lang)}</span>
          <span className="ab-fact-label">
            {s.milestones.next != null ? t('audiobooks.listen.nextGoal', { h: s.milestones.next }) : t('audiobooks.listen.allGoals')}
            {s.milestones.reached.length > 0 && ` · ${t('audiobooks.listen.reached', { h: s.milestones.reached.at(-1)! })}`}
          </span>
          <Progress
            value={milestoneProgress(s)}
            className="ab-fact-progress"
            label={t('audiobooks.listen.goalProgress', {
              pct: Math.round(milestoneProgress(s) * 100),
            })}
          />
        </li>
      </ul>

      <h3 className="ab-h3">{t('audiobooks.listen.books')}</h3>
      {s.books.length === 0 ? (
        <p className="ab-listen-none">{t('audiobooks.listen.emptyPeriod')}</p>
      ) : (
        <ul className="ab-stat-list ab-listen-books">
          {s.books.map((b, i) => (
            <li key={b.bookKey} style={{ '--i': i } as CSSProperties}>
              <button type="button" className="ab-stat-row ab-listen-book" onClick={() => b.audiobookId && onOpenBook(b.audiobookId)} disabled={!b.audiobookId}>
                <span className="ab-listen-rank" aria-hidden>
                  {b.finished ? <Check size={14} /> : i + 1}
                </span>
                <span className="ab-stat-text">
                  <span className="ab-stat-title">{b.title}</span>
                  {b.percent != null ? <Progress value={b.percent / 100} className="ab-stat-progress" /> : <span className="ab-stat-sub">{b.author ?? t('audiobooks.listen.notHeld')}</span>}
                </span>
                <span className="ab-stat-pct">
                  {formatDuration(b.listenedMs, lang)}
                  {b.percent != null && ` · ${b.percent} %`}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function Fact({ i, icon, value, label, hot = false }: { i: number; icon: ReactNode; value: string; label: string; hot?: boolean }) {
  return (
    <li className={`ab-fact${hot ? ' is-hot' : ''}`} style={{ '--i': i } as CSSProperties}>
      <span className="ab-fact-icon" aria-hidden>
        {icon}
      </span>
      <span className="ab-fact-value">{value}</span>
      <span className="ab-fact-label">{label}</span>
    </li>
  );
}

/** Bars per day (or per month of a year) that rise in on every new period; today glows. */
function Bars({ stats: s, period, viewKey }: { stats: ListeningStats; period: ListeningPeriod; viewKey: string }) {
  const t = useT();
  const lang = useSettings((x) => x.uiLang);
  const heights = useMemo(() => barHeights(s.bars), [s.bars]);
  const every = labelEvery(s.bars.length);
  const months = s.bars[0]?.key.length === 7;
  const thisMonth = s.today.slice(0, 7);
  return (
    <div className={`ab-bars${s.bars.length > 14 ? ' is-dense' : ''}`} role="list" aria-label={t(months ? 'audiobooks.listen.chartMonths' : 'audiobooks.listen.chart')} key={viewKey}>
      {s.bars.map((b, i) => {
        const now = months ? b.key === thisMonth : b.key === s.today;
        const tip = t('audiobooks.listen.bar', {
          label: barTitle(b.key, lang),
          time: formatDuration(b.listenedMs, lang),
        });
        return (
          <div
            key={b.key}
            role="listitem"
            className={`ab-bar${now ? ' is-now' : ''}${b.listenedMs > 0 ? '' : ' is-zero'}`}
            style={{ '--h': heights[i], '--i': i } as CSSProperties}
            aria-label={tip}
            data-tip={tip}
          >
            <span className="ab-bar-track">
              <span className="ab-bar-fill" />
            </span>
            <span className="ab-bar-label" aria-hidden>
              {i % every === 0 || now || i === s.bars.length - 1 ? barLabel(b.key, period, lang) : ''}
            </span>
          </div>
        );
      })}
    </div>
  );
}
