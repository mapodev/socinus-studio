/** "Today's reading" on the start page: the due day of each running reading plan, tick-off in place. */
import { Check } from 'lucide-react';
import { inTauri, userApi } from '../../ipc/api';
import { useT } from '../../app/i18n';
import { useSettings } from '../../app/store';
import { openPanel } from '../../app/workspaceApi';
import { useUserData } from '../../app/userData';
import { dayNumber, readingLabel, todayReadings } from './plans';
import { openReading } from './openReading';
import { useReadingPlans } from './builder/useCustomPlans';
import { chaptersOfDay } from '../progress/planChapters';
import './texts';
import './plans.css';

export function TodayReading() {
  const t = useT();
  const lang = useSettings((s) => s.uiLang);
  const { plans } = useReadingPlans();
  const { data } = useUserData(() => (inTauri() ? userApi.plans() : Promise.resolve([])), ['plans'], []);
  if (!data) return null;
  const items = todayReadings(data, dayNumber(new Date()), plans);
  return (
    <figure className="today-plan">
      <figcaption className="today-label">{t('home.plan')}</figcaption>
      {items.length === 0 && (
        <button type="button" className="home-link" onClick={() => openPanel('plans', {}, { reuse: true })}>
          {data.length === 0 ? t('home.plan.choose') : t('panel.plans')}
        </button>
      )}
      {items.map(({ plan, day, done }) => (
        <div key={plan.id} className="today-plan-row">
          <button type="button" className="today-plan-title home-link" onClick={() => openPanel('plans', { planId: plan.id }, { reuse: true })}>
            {plan.title[lang]} · {t('plans.day', { day: day.day })}
          </button>
          <span className="plan-readings">
            {day.readings.map((r) => (
              <button key={`${r[0]}-${r[1]}`} type="button" className="plan-ref" onClick={() => openReading(r)}>
                {readingLabel(r, lang)}
              </button>
            ))}
          </span>
          <button
            type="button"
            className={`plan-check${done ? ' done' : ''}`}
            aria-pressed={done}
            title={done ? t('plans.markUndone') : t('plans.markDone')}
            onClick={() => void userApi.planMark(plan.id, day.day, !done, chaptersOfDay(day))}
          >
            <Check size={13} /> {done ? t('home.plan.done') : t('plans.markDone')}
          </button>
        </div>
      ))}
    </figure>
  );
}
