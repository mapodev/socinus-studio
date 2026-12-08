/**
 * Reading plans panel (FEATURES B18): running plans with today's reading and progress, the other
 * plans to start, and per plan all days to tick off. "Socinian core texts" pairs every day with
 * the top passage of the works on that chapter (passage guide, read-throttled excerpt).
 */
import { useEffect, useState } from 'react';
import { ArrowLeft, BookOpen, Check, Pause, Play, RotateCcw, Trash2 } from 'lucide-react';
import { api, inTauri, userApi, type GuideHit, type PlanProgress } from '../../ipc/api';
import { useT, type UiLang } from '../../app/i18n';
import { useLinks, useSettings } from '../../app/store';
import { openPanel, openWork } from '../../app/workspaceApi';
import { errorText, useUserData } from '../../app/userData';
import { PanelHeader } from '../PanelHeader';
import type { PanelProps } from '../registry';
import { PLANS, dateOfDay, dayLabel, dueDay, dayNumber, planById, planStatus, readingLabel, readingPassage, type PlanDay, type ReadingPlan } from './plans';
import './texts';
import './plans.css';
import { MeasuredList } from '../../app/virtual/MeasuredList';

/** Language of the works paired with a day (the works exist in DE and EN). */
const worksLang = (lang: UiLang) => (lang === 'de' ? 'de' : 'en');

export function openReading(reading: [number, number]): void {
  useLinks.getState().setPassage('A', readingPassage(reading));
  openPanel('reader', {}, { reuse: true });
}

function Readings({ day, lang }: { day: PlanDay; lang: UiLang }) {
  return (
    <span className="plan-readings">
      {day.readings.map((r) => (
        <button key={`${r[0]}-${r[1]}`} type="button" className="plan-ref" onClick={() => openReading(r)}>
          {readingLabel(r, lang)}
        </button>
      ))}
    </span>
  );
}

function refsText(day: PlanDay, lang: UiLang, t: ReturnType<typeof useT>): string | null {
  const n = day.refs?.[worksLang(lang)] ?? 0;
  if (n === 0) return null;
  return n === 1 ? t('plans.refsOne') : t('plans.refs', { n });
}

/** The top passage of the works on the day's chapter (B18 pairing). */
function Pairing({ day }: { day: PlanDay }) {
  const t = useT();
  const lang = useSettings((s) => s.uiLang);
  const [hit, setHit] = useState<GuideHit | null | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);
  const first = day.readings[0];
  useEffect(() => {
    if (!first || !inTauri()) return;
    let alive = true;
    api
      .guideWorkRefs(first[0], first[1], worksLang(lang), 0, 1)
      .then((r) => alive && setHit(r.hits[0] ?? null))
      .catch((e: unknown) => alive && setError(errorText(e, t)));
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `t` changes identity on every render
  }, [first, lang]);
  if (!first) return null;
  return (
    <figure className="plan-pairing">
      <figcaption>{t('plans.pairing')}</figcaption>
      {error && <p className="error small">{error}</p>}
      {hit === null && <p className="muted small">{t('plans.pairingNone')}</p>}
      {hit && (
        <>
          <blockquote>
            {hit.excerpt.cutStart ? '… ' : ''}
            {hit.excerpt.text}
            {hit.excerpt.cutEnd ? ' …' : ''}
          </blockquote>
          <button type="button" className="plan-work" onClick={() => openWork(hit.workId, hit.blockId)}>
            <span className="plan-work-author">{hit.workAuthor ?? ''}</span>
            <span className="plan-work-title">
              {hit.workTitle}
              {hit.sectionTitle ? ` – ${hit.sectionTitle}` : ''}
            </span>
          </button>
        </>
      )}
      <button
        type="button"
        className="plan-link"
        onClick={() => {
          useLinks.getState().setPassage('A', readingPassage(first));
          openPanel('guide', {}, { reuse: true });
        }}
      >
        {t('plans.pairingMore')}
      </button>
    </figure>
  );
}

function ProgressBar({ fraction }: { fraction: number }) {
  return (
    <span className="plan-bar" aria-hidden>
      <span style={{ width: `${Math.round(fraction * 100)}%` }} />
    </span>
  );
}

function RunningPlan({ plan, progress, today, onOpen }: { plan: ReadingPlan; progress: PlanProgress; today: number; onOpen: () => void }) {
  const t = useT();
  const lang = useSettings((s) => s.uiLang);
  const status = planStatus(plan.days.length, progress, today);
  const dayNo = dueDay(status);
  const day = plan.days[dayNo - 1];
  const done = status.completed.includes(dayNo);
  const refs = day ? refsText(day, lang, t) : null;
  return (
    <article className="plan-card">
      <header className="plan-card-head">
        <h3>{plan.title[lang]}</h3>
        <span className="muted small">
          {status.finished ? t('plans.finished') : !progress.active ? t('plans.paused') : t('plans.dayOf', { day: status.today, length: status.length })}
          {status.behind.length > 0 && (
            <span className="plan-behind"> · {status.behind.length === 1 ? t('plans.behindOne') : t('plans.behind', { n: status.behind.length })}</span>
          )}
        </span>
      </header>
      <ProgressBar fraction={status.fraction} />
      <p className="muted small">{t('plans.progress', { done: status.completed.length, length: status.length })}</p>
      {day && !status.finished && (
        <div className="plan-today">
          <span className="plan-today-day">{t('plans.day', { day: dayNo })}</span>
          <Readings day={day} lang={lang} />
          <button
            type="button"
            className={`plan-check${done ? ' done' : ''}`}
            aria-pressed={done}
            title={done ? t('plans.markUndone') : t('plans.markDone')}
            onClick={() => void userApi.planMark(plan.id, dayNo, !done)}
          >
            <Check size={14} /> {t('plans.markDone')}
          </button>
        </div>
      )}
      {day && refs && <p className="plan-refs small">{refs}</p>}
      {day && day.refs && !status.finished && <Pairing day={day} />}
      <button type="button" className="plan-link" onClick={onOpen}>
        {t('plans.open')}
      </button>
    </article>
  );
}

function PlanDetail({ plan, progress, today, onBack }: { plan: ReadingPlan; progress: PlanProgress | undefined; today: number; onBack: () => void }) {
  const t = useT();
  const lang = useSettings((s) => s.uiLang);
  const [open, setOpen] = useState<number | null>(null);
  const [ask, setAsk] = useState<'restart' | 'remove' | null>(null);
  const status = progress ? planStatus(plan.days.length, progress, today) : null;
  const dateFmt = new Intl.DateTimeFormat(lang, { day: 'numeric', month: 'short' });
  return (
    <div className="plan-detail">
      <button type="button" className="plan-link plan-back" onClick={onBack}>
        <ArrowLeft size={14} /> {t('plans.back')}
      </button>
      <h2 className="plan-title">{plan.title[lang]}</h2>
      <p className="plan-desc">{plan.description[lang]}</p>
      <div className="plan-actions">
        {!progress && (
          <button type="button" className="plan-btn primary" title={t('plans.startTitle')} onClick={() => void userApi.planStart(plan.id, today)}>
            <Play size={14} /> {t('plans.start')}
          </button>
        )}
        {progress && (
          <>
            <button type="button" className="plan-btn" onClick={() => void userApi.planSetActive(plan.id, !progress.active)}>
              {progress.active ? <Pause size={14} /> : <Play size={14} />} {progress.active ? t('plans.pause') : t('plans.resume')}
            </button>
            <button type="button" className="plan-btn" aria-pressed={ask === 'restart'} onClick={() => setAsk(ask === 'restart' ? null : 'restart')}>
              <RotateCcw size={14} /> {t('plans.restart')}
            </button>
            <button type="button" className="plan-btn" aria-pressed={ask === 'remove'} onClick={() => setAsk(ask === 'remove' ? null : 'remove')}>
              <Trash2 size={14} /> {t('plans.remove')}
            </button>
          </>
        )}
      </div>
      {progress && ask && (
        <div className="plan-confirm small">
          <span>{t(ask === 'restart' ? 'plans.restartConfirm' : 'plans.removeConfirm')}</span>
          <button
            type="button"
            className="plan-btn danger"
            onClick={() => {
              setAsk(null);
              void (ask === 'restart' ? userApi.planStart(plan.id, today) : userApi.planRemove(plan.id));
            }}
          >
            {t(ask === 'restart' ? 'plans.restart' : 'plans.remove')}
          </button>
        </div>
      )}
      {status && (
        <>
          <ProgressBar fraction={status.fraction} />
          <p className="muted small">{t('plans.progress', { done: status.completed.length, length: status.length })}</p>
        </>
      )}
      <MeasuredList
        as="ol"
        className="plan-days"
        scroll="parent"
        count={plan.days.length}
        estimate={64}
        resetKey={plan.id}
        itemKey={(i) => plan.days[i]!.day}
        render={(i) => {
          const day = plan.days[i]!;
          const done = status?.completed.includes(day.day) ?? false;
          const isToday = status !== null && progress?.active === true && status.today === day.day && status.elapsed <= status.length;
          const refs = refsText(day, lang, t);
          return (
            <div className={`plan-day${done ? ' done' : ''}${isToday ? ' today' : ''}`}>
              <div className="plan-day-row">
                {progress ? (
                  <input
                    type="checkbox"
                    checked={done}
                    aria-label={t(done ? 'plans.markUndone' : 'plans.markDone')}
                    onChange={() => void userApi.planMark(plan.id, day.day, !done)}
                  />
                ) : (
                  <span className="plan-day-gap" />
                )}
                <span className="plan-day-no">{t('plans.day', { day: day.day })}</span>
                <Readings day={day} lang={lang} />
                <span className="plan-day-meta muted small">
                  {isToday ? t('plans.today') : progress ? dateFmt.format(dateOfDay(progress.startDay + day.day - 1)) : t('plans.verses', { n: day.verses })}
                </span>
              </div>
              {refs && (
                <button type="button" className="plan-refs-toggle small" aria-expanded={open === day.day} onClick={() => setOpen(open === day.day ? null : day.day)}>
                  {refs}
                  {day.rank ? ` · ${t('plans.rank', { n: day.rank })}` : ''}
                </button>
              )}
              {open === day.day && <Pairing day={day} />}
            </div>
          );
        }}
      />
    </div>
  );
}

export function PlansPanel(props: PanelProps) {
  const t = useT();
  const lang = useSettings((s) => s.uiLang);
  const planId = typeof props.params.planId === 'string' ? props.params.planId : null;
  const setPlan = (id: string | null) => props.api.updateParameters({ ...props.params, planId: id });
  const { data: progress, error } = useUserData(() => (inTauri() ? userApi.plans() : Promise.resolve([])), ['plans'], []);
  const today = dayNumber(new Date());
  const running = (progress ?? []).filter((p) => planById(p.planId));
  const unknown = (progress ?? []).filter((p) => !planById(p.planId));
  const others = PLANS.filter((p) => !running.some((r) => r.planId === p.id));
  const detail = planId ? planById(planId) : undefined;

  return (
    <div className="panel plans">
      <PanelHeader props={props}>
        <BookOpen size={15} aria-hidden />
        <span className="panel-title">{t('panel.plans')}</span>
      </PanelHeader>
      <div className="plans-scroll">
        <div className="plans-page">
          {error ? <p className="error small">{errorText(error, t) || t('plans.unavailable')}</p> : null}
          {detail ? (
            <PlanDetail plan={detail} progress={progress?.find((p) => p.planId === detail.id)} today={today} onBack={() => setPlan(null)} />
          ) : (
            <>
              {running.length > 0 && (
                <section>
                  <h2 className="plans-h">{t('plans.running')}</h2>
                  <div className="plan-cards">
                    {running.map((p) => {
                      const plan = planById(p.planId);
                      return plan ? <RunningPlan key={p.planId} plan={plan} progress={p} today={today} onOpen={() => setPlan(plan.id)} /> : null;
                    })}
                  </div>
                </section>
              )}
              {unknown.map((p) => (
                <p key={p.planId} className="muted small">
                  {t('plans.unknown', { id: p.planId })}
                </p>
              ))}
              <section>
                <h2 className="plans-h">{running.length > 0 ? t('plans.more') : t('panel.plans')}</h2>
                <ul className="plan-list">
                  {others.map((plan) => (
                    <li key={plan.id}>
                      <button type="button" className="plan-list-main" onClick={() => setPlan(plan.id)}>
                        <span className="plan-list-title">{plan.title[lang]}</span>
                        <span className="plan-list-desc">{plan.description[lang]}</span>
                        <span className="muted small">
                          {t('plans.length', { n: plan.days.length })} · {dayLabel(plan.days[0]!, lang)} …
                        </span>
                      </button>
                      <button type="button" className="plan-btn primary" title={t('plans.startTitle')} disabled={!inTauri()} onClick={() => void userApi.planStart(plan.id, today)}>
                        {t('plans.start')}
                      </button>
                    </li>
                  ))}
                </ul>
              </section>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
