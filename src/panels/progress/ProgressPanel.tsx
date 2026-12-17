/**
 * Reading progress and coverage map (FEATURES A2): the 66 books as a grid of chapters coloured by
 * how often they were read (with the count as text and an accessible label, never colour alone),
 * totals per testament and book, readings, reading days and streaks, filtered by period (all time,
 * this year, the last 30 days) and edition (one or all combined). A click opens the chapter in the
 * reader; in marking mode it switches the chapter between read and unread. Typed passages ("Gen
 * 1-11; Ps") and whole books are marked in one undoable step. Below: the works of the library with
 * read sections, the automatic marking settings, counting earlier reading plan days, the phone's
 * progress from the sync, and a reset with confirmation.
 */
import { useMemo, useState } from 'react';
import { BookCheck, BookX } from 'lucide-react';
import { useT } from '../../app/i18n';
import { useLinks, useSettings } from '../../app/store';
import { errorText, useUserData } from '../../app/userData';
import { openPanel } from '../../app/workspaceApi';
import { bookName } from '../../core/bibleref';
import { readingApi, userApi, type ChapterRef, type Coverage } from '../../ipc/api';
import { PanelHeader } from '../PanelHeader';
import type { PanelProps } from '../registry';
import { useReadingPlans } from '../plans/builder/useCustomPlans';
import { buildGrid, chaptersLabel, chaptersOfText, percent, periodRange, planDaysToCount, tzOffsetMin, PERIODS, type BookRow, type Period, type Totals } from './model';
import { MAX_SECONDS, MIN_SECONDS, useReadSettings } from './settings';
import './texts';
import './progress.css';

type Say = (text: string, error?: boolean) => void;

function Meter({ label, totals, className }: { label: string; totals: Totals; className: string }) {
  const t = useT();
  const pct = percent(totals);
  return (
    <div className={`progress-meter ${className}`}>
      <span className="progress-meter-label">{label}</span>
      <span
        className="progress-bar"
        role="meter"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={totals.total}
        aria-valuenow={totals.read}
        aria-valuetext={t('progress.summary', { read: totals.read, total: totals.total, pct })}
      >
        <span className="progress-bar-fill" style={{ width: `${pct}%` }} />
      </span>
      <span className="progress-meter-value">{t('progress.summary', { read: totals.read, total: totals.total, pct })}</span>
    </div>
  );
}

export function ProgressPanel(props: PanelProps) {
  const t = useT();
  const lang = useSettings((s) => s.uiLang);
  const [period, setPeriod] = useState<Period>('all');
  const [edition, setEdition] = useState<string>('');
  const [markMode, setMarkMode] = useState(false);
  const [passage, setPassage] = useState('');
  const [message, setMessage] = useState<{ text: string; error: boolean } | null>(null);
  const [confirmReset, setConfirmReset] = useState(false);
  const say: Say = (text, error = false) => setMessage({ text, error });
  const auto = useReadSettings((s) => s.auto);
  const seconds = useReadSettings((s) => s.seconds);
  const setAuto = useReadSettings((s) => s.setAuto);
  const setSeconds = useReadSettings((s) => s.setSeconds);
  const { plans } = useReadingPlans();

  const { data, error } = useUserData<Coverage>(
    () => {
      const now = new Date();
      return readingApi.coverage({ ...periodRange(period, now), version: edition || null, tzOffsetMin: tzOffsetMin(now) });
    },
    ['reading', 'plans'],
    [period, edition],
  );
  const grid = useMemo(() => buildGrid(data?.chapters ?? []), [data]);
  const dateFmt = useMemo(() => new Intl.DateTimeFormat(lang, { day: 'numeric', month: 'short', year: 'numeric' }), [lang]);
  const name = (book: number) => bookName(book, lang) ?? String(book);

  const run = async (chapters: ChapterRef[], read: boolean) => {
    const label = chaptersLabel(chapters, lang);
    try {
      if (read) await readingApi.mark(chapters, edition || null);
      else await readingApi.unmark(chapters);
      say(t(read ? 'progress.marked' : 'progress.unmarked', { label }));
    } catch (e) {
      say(errorText(e, t), true);
    }
  };

  const openChapter = (book: number, chapter: number) => {
    useLinks.getState().setPassage('A', { book, chapter });
    openPanel('reader', {}, { reuse: true });
  };

  const onPassage = (read: boolean) => {
    const chapters = chaptersOfText(passage, lang);
    if (!chapters) {
      say(t('progress.passage.invalid'), true);
      return;
    }
    void run(chapters, read);
  };

  const bookChapters = (row: BookRow): ChapterRef[] => row.chapters.map((c) => ({ book: row.book, chapter: c.chapter }));

  const countPlans = async () => {
    try {
      const progress = await userApi.plans();
      const n = await readingApi.countPlans(planDaysToCount(progress, plans));
      say(t('progress.countPlans.done', { n }));
    } catch (e) {
      say(errorText(e, t), true);
    }
  };

  const importSynced = async () => {
    try {
      const r = await readingApi.importSynced();
      say(t('progress.importSynced.done', { added: r.added, known: r.known, skipped: r.skipped }));
    } catch (e) {
      say(errorText(e, t), true);
    }
  };

  const reset = async () => {
    setConfirmReset(false);
    try {
      await readingApi.reset();
      say(t('progress.reset.done'));
    } catch (e) {
      say(errorText(e, t), true);
    }
  };

  const editions = data?.editions ?? [];
  const empty = data !== undefined && grid.all.read === 0 && data.works.length === 0;

  return (
    <div className="panel progress-panel">
      <PanelHeader props={props}>
        <span className="panel-title">{t('panel.progress')}</span>
      </PanelHeader>
      <div className="progress-body">
        <div className="progress-row">
          <label className="progress-field">
            {t('progress.period')}
            <select className="progress-period" value={period} onChange={(e) => setPeriod(e.target.value as Period)}>
              {PERIODS.map((p) => (
                <option key={p} value={p}>
                  {t(`progress.period.${p}`)}
                </option>
              ))}
            </select>
          </label>
          <label className="progress-field">
            {t('progress.edition')}
            <select className="progress-edition" value={edition} onChange={(e) => setEdition(e.target.value)}>
              <option value="">{t('progress.edition.all')}</option>
              {[...new Set([...editions, ...(edition ? [edition] : [])])].map((code) => (
                <option key={code} value={code}>
                  {code}
                </option>
              ))}
            </select>
          </label>
          <span className="progress-spacer" />
          <button type="button" className="progress-markmode" aria-pressed={markMode} title={t('progress.markMode.hint')} onClick={() => setMarkMode((m) => !m)}>
            {t('progress.markMode')}
          </button>
        </div>

        {error != null && <p className="progress-error">{t('progress.error')}</p>}
        {data && (
          <div className="progress-summary">
            <Meter label={t('progress.ot')} totals={grid.ot} className="progress-ot" />
            <Meter label={t('progress.nt')} totals={grid.nt} className="progress-nt" />
            <p className="progress-stats">
              <span className="progress-readings">{t('progress.readings', { n: data.readings })}</span>
              <span className="progress-days">{t('progress.activeDays', { n: data.activeDays })}</span>
              <span className="progress-streak">{t('progress.streak', { n: data.streak.current })}</span>
              <span className="progress-longest">{t('progress.longest', { n: data.streak.longest })}</span>
            </p>
            <p className="progress-total">{t('progress.summary', { read: grid.all.read, total: grid.all.total, pct: percent(grid.all) })}</p>
          </div>
        )}

        <div className="progress-row">
          <label className="progress-field progress-grow">
            {t('progress.passage')}
            <input
              className="progress-passage"
              value={passage}
              placeholder={t('progress.passage.placeholder')}
              onChange={(e) => setPassage(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') onPassage(true);
              }}
            />
          </label>
          <button type="button" className="progress-primary progress-mark" disabled={!passage.trim()} onClick={() => onPassage(true)}>
            {t('progress.mark')}
          </button>
          <button type="button" className="progress-unmark" disabled={!passage.trim()} onClick={() => onPassage(false)}>
            {t('progress.unmark')}
          </button>
        </div>
        <p className={message?.error ? 'progress-error' : 'progress-status'} role="status" aria-live="polite">
          {message?.text ?? ''}
        </p>

        {empty && <p className="progress-muted progress-empty">{t('progress.empty')}</p>}
        <p className="progress-muted progress-legend">
          {t('progress.legend')} <span className="progress-cell progress-sample" data-level="0" aria-hidden="true" /> {t('progress.legend.none')}{' '}
          <span className="progress-cell progress-sample" data-level="1" aria-hidden="true" /> {t('progress.legend.once')}{' '}
          <span className="progress-cell progress-sample" data-level="4" aria-hidden="true" /> {t('progress.legend.more')}
        </p>

        <div className="progress-grid">
          {grid.books.map((row) => (
            <section key={row.book} className="progress-book" data-book={row.book} aria-label={t('progress.book', { book: name(row.book), read: row.read, total: row.chapters.length })}>
              <header className="progress-book-head">
                <span className="progress-book-name">{name(row.book)}</span>
                <span className="progress-book-count">
                  {row.read}/{row.chapters.length}
                </span>
                <button
                  type="button"
                  className="progress-icon progress-book-mark"
                  aria-label={t('progress.markBook', { book: name(row.book) })}
                  title={t('progress.markBook', { book: name(row.book) })}
                  onClick={() => void run(bookChapters(row), true)}
                >
                  <BookCheck size={13} />
                </button>
                <button
                  type="button"
                  className="progress-icon progress-book-unmark"
                  aria-label={t('progress.unmarkBook', { book: name(row.book) })}
                  title={t('progress.unmarkBook', { book: name(row.book) })}
                  disabled={row.read === 0}
                  onClick={() => void run(bookChapters(row), false)}
                >
                  <BookX size={13} />
                </button>
              </header>
              <div className="progress-cells">
                {row.chapters.map((c) => {
                  const label =
                    c.count > 0
                      ? t('progress.cell.read', { book: name(row.book), chapter: c.chapter, n: c.count, date: dateFmt.format(new Date(c.lastAt ?? 0)) })
                      : t('progress.cell.unread', { book: name(row.book), chapter: c.chapter });
                  return (
                    <button
                      key={c.chapter}
                      type="button"
                      className="progress-cell"
                      data-chapter={c.chapter}
                      data-count={c.count}
                      data-level={c.level}
                      aria-label={label}
                      aria-pressed={markMode ? c.count > 0 : undefined}
                      title={label}
                      onClick={() => {
                        if (!markMode) openChapter(row.book, c.chapter);
                        else void run([{ book: row.book, chapter: c.chapter }], c.count === 0);
                      }}
                    >
                      {c.chapter}
                      {c.count > 1 && <span className="progress-count">{c.count}</span>}
                    </button>
                  );
                })}
              </div>
            </section>
          ))}
        </div>

        <section className="progress-works">
          <h3>{t('progress.works')}</h3>
          {data && data.works.length === 0 && <p className="progress-muted">{t('progress.works.empty')}</p>}
          <ul>
            {(data?.works ?? []).map((w) => (
              <li key={`${w.work}/${w.lang}`} data-work={w.work}>
                {w.workId != null ? (
                  <button type="button" className="progress-link" onClick={() => openPanel('work', { workId: w.workId }, { reuse: true })}>
                    {t('progress.work', { title: w.title ?? w.work, n: w.sections, date: dateFmt.format(new Date(w.lastAt)) })}
                  </button>
                ) : (
                  <span>{t('progress.work', { title: w.title ?? w.work, n: w.sections, date: dateFmt.format(new Date(w.lastAt)) })}</span>
                )}
                <button
                  type="button"
                  className="progress-work-unmark"
                  onClick={() =>
                    void readingApi.unmarkWork(w.work, w.lang).then(
                      () => undefined,
                      (e: unknown) => say(errorText(e, t), true),
                    )
                  }
                >
                  {t('progress.work.unmark')}
                </button>
              </li>
            ))}
          </ul>
        </section>

        <section className="progress-settings">
          <h3>{t('progress.settings')}</h3>
          <label className="progress-inline">
            <input type="checkbox" className="progress-auto" checked={auto} onChange={(e) => setAuto(e.target.checked)} />
            {t('progress.auto')}
          </label>
          <p className="progress-muted">{t('progress.auto.hint')}</p>
          <label className="progress-inline">
            {t('progress.seconds')}
            <input
              type="number"
              className="progress-seconds"
              min={MIN_SECONDS}
              max={MAX_SECONDS}
              value={seconds}
              disabled={!auto}
              onChange={(e) => setSeconds(Number(e.target.value))}
            />
          </label>
        </section>

        <section className="progress-actions" aria-label={t('progress.more')}>
          <h3>{t('progress.more')}</h3>
          <div className="progress-row">
            <button type="button" className="progress-count-plans" onClick={() => void countPlans()}>
              {t('progress.countPlans')}
            </button>
            {(data?.synced ?? 0) > 0 && (
              <button type="button" className="progress-import-synced" onClick={() => void importSynced()}>
                {t('progress.importSynced', { n: data?.synced ?? 0 })}
              </button>
            )}
            {!confirmReset ? (
              <button type="button" className="progress-reset" disabled={(data?.total ?? 0) === 0} onClick={() => setConfirmReset(true)}>
                {t('progress.reset')}
              </button>
            ) : (
              <span className="progress-confirm" role="group">
                <span>{t('progress.reset.confirm', { n: data?.total ?? 0 })}</span>
                <button type="button" className="progress-danger" onClick={() => void reset()}>
                  {t('progress.reset.ok')}
                </button>
                <button type="button" className="progress-cancel" onClick={() => setConfirmReset(false)}>
                  {t('progress.cancel')}
                </button>
              </span>
            )}
          </div>
        </section>
      </div>
    </div>
  );
}
