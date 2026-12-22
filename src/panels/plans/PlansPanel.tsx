/**
 * Reading plans panel (FEATURES B18): running plans with today's reading and progress, the other
 * plans to start, and per plan all days to tick off. "Socinian core texts" pairs every day with
 * the top passage of the works on that chapter (passage guide, read-throttled excerpt).
 */
import { useEffect, useState } from 'react';
import { ArrowLeft, BookOpen, Check, Pause, Pencil, Play, Plus, RotateCcw, Trash2, X } from 'lucide-react';
import { api, inTauri, userApi, type GuideHit, type PlanProgress } from '../../ipc/api';
import { useT, type UiLang } from '../../app/i18n';
import { useLinks, useSettings } from '../../app/store';
import { openPanel, openWork } from '../../app/workspaceApi';
import { errorText, useUserData } from '../../app/userData';
import { useUi } from '../../app/ui';
import { PanelHeader } from '../PanelHeader';
import type { PanelProps } from '../registry';
import { dateOfDay, dayLabel, dueDay, dayNumber, isOwnPlanId, notStarted, planById, planDayDate, planStatus, planToday, readingLabel, readingPassage, startDayFor, type PlanDay, type ReadingPlan } from './plans';
import { plansApi } from '../../ipc/plans';
import { PlanBuilder } from './builder/PlanBuilder';
import { useReadingPlans } from './builder/useCustomPlans';
import { chaptersOfDay } from '../progress/planChapters';
import './texts';
import './plans.css';
import { MeasuredList } from '../../app/virtual/MeasuredList';
import { openReading } from './openReading';
import { FIND_ROOT } from '../../app/find/registry';
import { PlansOnAir } from './live';

/** Language of the works paired with a day (the works exist in DE and EN). */
const worksLang = (lang: UiLang) => (lang === 'de' ? 'de' : 'en');


function Readings({ day, lang }: { day: PlanDay; lang: UiLang }) {
  return (
    <span className="plan-readings">
      {day.readings.map((r, i) => (
        <button key={`${i}-${r[0]}-${r[1]}`} type="button" className="plan-ref" onClick={() => openReading(r)}>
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
  }, [first, lang, t]);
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
  const status = planStatus(plan.days.length, progress, planToday(plan, progress.startDay, today));
  const dayNo = dueDay(status);
  const day = plan.days[dayNo - 1];
  const done = status.completed.includes(dayNo);
  const refs = day ? refsText(day, lang, t) : null;
  const later = notStarted(plan, progress, today);
  const startFmt = new Intl.DateTimeFormat(lang, { weekday: 'short', day: 'numeric', month: 'long', year: 'numeric' });
  return (
    <article className="plan-card" data-plan={plan.id}>
      <header className="plan-card-head">
        <h3>{plan.title[lang]}</h3>
        <span className="muted small">
          {status.finished
            ? t('plans.finished')
            : !progress.active
              ? t('plans.paused')
              : later
                ? t('plans.startsOn', { date: startFmt.format(dateOfDay(planDayDate(plan, progress.startDay, 1))) })
                : t('plans.dayOf', { day: status.today, length: status.length })}
          {status.behind.length > 0 && (
            <span className="plan-behind"> · {status.behind.length === 1 ? t('plans.behindOne') : t('plans.behind', { n: status.behind.length })}</span>
          )}
        </span>
      </header>
      <ProgressBar fraction={status.fraction} />
      <p className="muted small">{t('plans.progress', { done: status.completed.length, length: status.length })}</p>
      {day && !status.finished && !later && (
        <div className="plan-today">
          <span className="plan-today-day">{t('plans.day', { day: dayNo })}</span>
          <Readings day={day} lang={lang} />
          <button
            type="button"
            className={`plan-check${done ? ' done' : ''}`}
            aria-pressed={done}
            title={done ? t('plans.markUndone') : t('plans.markDone')}
            onClick={() => void userApi.planMark(plan.id, dayNo, !done, chaptersOfDay(day))}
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

function PlanDetail({ plan, progress, today, onBack, onEdit }: { plan: ReadingPlan; progress: PlanProgress | undefined; today: number; onBack: () => void; onEdit: () => void }) {
  const t = useT();
  const lang = useSettings((s) => s.uiLang);
  const [open, setOpen] = useState<number | null>(null);
  const [ask, setAsk] = useState<'restart' | 'remove' | 'delete' | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const status = progress ? planStatus(plan.days.length, progress, planToday(plan, progress.startDay, today)) : null;
  const dateFmt = new Intl.DateTimeFormat(lang, { day: 'numeric', month: 'short' });
  return (
    <div className="plan-detail" data-plan={plan.id}>
      <button type="button" className="plan-link plan-back" onClick={onBack}>
        <ArrowLeft size={14} /> {t('plans.back')}
      </button>
      <h2 className="plan-title">{plan.title[lang]}</h2>
      <p className="plan-desc">{plan.description[lang]}</p>
      {plan.app && <p className="muted small plan-readonly">{t('plans.app.readOnly')}</p>}
      <div className="plan-actions">
        {!progress && (
          <button type="button" className="plan-btn primary" title={t('plans.startTitle')} onClick={() => void userApi.planStart(plan.id, startDayFor(plan, today))}>
            <Play size={14} /> {t('plans.start')}
          </button>
        )}
        {plan.custom && (
          <>
            <button type="button" className="plan-btn" onClick={onEdit}>
              <Pencil size={14} /> {t('plans.builder.edit')}
            </button>
            <button type="button" className="plan-btn" aria-pressed={ask === 'delete'} onClick={() => setAsk(ask === 'delete' ? null : 'delete')}>
              <X size={14} /> {t('plans.builder.delete')}
            </button>
          </>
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
      {ask === 'delete' && plan.custom && (
        <div className="plan-confirm small">
          <span>{t('plans.builder.deleteConfirm')}</span>
          <button
            type="button"
            className="plan-btn danger"
            onClick={() => {
              setAsk(null);
              setFailed(null);
              plansApi.customDelete(plan.id).then(onBack, (e: unknown) => setFailed(errorText(e, t)));
            }}
          >
            {t('plans.builder.delete')}
          </button>
        </div>
      )}
      {failed && <p className="error small">{failed}</p>}
      {progress && ask && ask !== 'delete' && (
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
        findText={(i) => {
          const day = plan.days[i]!;
          return `${t('plans.day', { day: day.day })} ${day.readings.map((r) => readingLabel(r, lang)).join(' ')}`;
        }}
        render={(i) => {
          const day = plan.days[i]!;
          const done = status?.completed.includes(day.day) ?? false;
          const isToday = progress?.active === true && planDayDate(plan, progress.startDay, day.day) === today;
          const refs = refsText(day, lang, t);
          return (
            <div className={`plan-day${done ? ' done' : ''}${isToday ? ' today' : ''}`}>
              <div className="plan-day-row">
                {progress ? (
                  <input
                    type="checkbox"
                    checked={done}
                    aria-label={t(done ? 'plans.markUndone' : 'plans.markDone')}
                    onChange={() => void userApi.planMark(plan.id, day.day, !done, chaptersOfDay(day))}
                  />
                ) : (
                  <span className="plan-day-gap" />
                )}
                <span className="plan-day-no">{t('plans.day', { day: day.day })}</span>
                <Readings day={day} lang={lang} />
                <span className="plan-day-meta muted small">
                  {isToday ? t('plans.today') : progress ? dateFmt.format(dateOfDay(planDayDate(plan, progress.startDay, day.day))) : t('plans.verses', { n: day.verses })}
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
  /** Builder: `new` or the id of the custom plan being edited. */
  const builder = typeof props.params.builder === 'string' ? props.params.builder : null;
  const setPlan = (id: string | null) => props.api.updateParameters({ ...props.params, planId: id, builder: null });
  const setBuilder = (b: string | null) => props.api.updateParameters({ ...props.params, builder: b });
  const { plans, loaded, error: plansError } = useReadingPlans();
  const { data: progress, error: progressError } = useUserData(() => (inTauri() ? userApi.plans() : Promise.resolve([])), ['plans'], []);
  const error = progressError || plansError;
  const today = dayNumber(new Date());
  const running = (progress ?? []).filter((p) => planById(p.planId, plans));
  // Progress without a plan: a bundled plan this version lacks, or an own plan that is gone
  // (shown once the own plans are loaded; Studio's are removable here).
  const unknown = (progress ?? []).filter((p) => !planById(p.planId, plans) && (loaded || !isOwnPlanId(p.planId)));
  const others = plans.filter((p) => !running.some((r) => r.planId === p.id));
  const detail = planId ? planById(planId, plans) : undefined;
  const editing = builder && builder !== 'new' ? planById(builder, plans) : undefined;

  return (
    <div className="panel plans">
      <PanelHeader props={props}>
        <BookOpen size={15} aria-hidden />
        <span className="panel-title">{t('panel.plans')}</span>
        <PlansOnAir progress={progress ?? []} plans={plans} planId={detail?.id ?? null} />
      </PanelHeader>
      <div className="plans-scroll" {...FIND_ROOT}>
        <div className="plans-page">
          {error ? <p className="error small">{errorText(error, t) || t('plans.unavailable')}</p> : null}
          {builder === 'new' || editing?.custom ? (
            <PlanBuilder
              key={builder}
              plan={editing}
              progress={editing ? progress?.find((p) => p.planId === editing.id) : undefined}
              today={today}
              onDone={(id) => (id ? setPlan(id) : setBuilder(null))}
            />
          ) : detail ? (
            <PlanDetail
              plan={detail}
              progress={progress?.find((p) => p.planId === detail.id)}
              today={today}
              onBack={() => setPlan(null)}
              onEdit={() => setBuilder(detail.id)}
            />
          ) : (
            <>
              {running.length > 0 && (
                <section>
                  <h2 className="plans-h">{t('plans.running')}</h2>
                  <div className="plan-cards">
                    {running.map((p) => {
                      const plan = planById(p.planId, plans);
                      return plan ? <RunningPlan key={p.planId} plan={plan} progress={p} today={today} onOpen={() => setPlan(plan.id)} /> : null;
                    })}
                  </div>
                </section>
              )}
              {unknown.map((p) =>
                isOwnPlanId(p.planId) ? (
                  <p key={p.planId} className="muted small plan-orphan">
                    {t(p.planId.startsWith('u-') ? 'plans.orphan' : 'plans.app.orphan', { id: p.planId })}{' '}
                    <button
                      type="button"
                      className="plan-link"
                      // Studio's plan: a row this version cannot read is deleted with its progress, otherwise only the
                      // progress is left. A plan of Socinus Bible (gone, or sync unlinked): only its progress is here.
                      onClick={() =>
                        void (p.planId.startsWith('u-') ? plansApi.customDelete(p.planId).catch(() => userApi.planRemove(p.planId)) : userApi.planRemove(p.planId)).catch(
                          (e: unknown) => useUi.getState().showNotice({ text: errorText(e, t) || t('plans.unavailable'), error: true }),
                        )
                      }
                    >
                      {t('plans.remove')}
                    </button>
                  </p>
                ) : (
                  <p key={p.planId} className="muted small">
                    {t('plans.unknown', { id: p.planId })}
                  </p>
                ),
              )}
              <section>
                <h2 className="plans-h">{running.length > 0 ? t('plans.more') : t('panel.plans')}</h2>
                <ul className="plan-list">
                  {others.map((plan) => (
                    <li key={plan.id} data-plan={plan.id}>
                      <button type="button" className="plan-list-main" onClick={() => setPlan(plan.id)}>
                        <span className="plan-list-title">{plan.title[lang]}</span>
                        <span className="plan-list-desc">{plan.description[lang]}</span>
                        <span className="muted small">
                          {t('plans.length', { n: plan.days.length })}
                          {plan.days[0] ? ` · ${dayLabel(plan.days[0], lang)} …` : ''}
                        </span>
                      </button>
                      <button type="button" className="plan-btn primary" title={t('plans.startTitle')} disabled={!inTauri()} onClick={() => void userApi.planStart(plan.id, startDayFor(plan, today))}>
                        {t('plans.start')}
                      </button>
                    </li>
                  ))}
                </ul>
                <button type="button" className="plan-btn plan-create" disabled={!inTauri()} onClick={() => setBuilder('new')}>
                  <Plus size={14} /> {t('plans.builder.create')}
                </button>
              </section>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
