/** Progress of the trainer (FEATURES N13): daily goal, streak, the last 14 days, cards, parsing accuracy, resets. */
import { useEffect, useState, type FormEvent } from 'react';
import { RotateCcw } from 'lucide-react';
import { trainerApi, type ResetScope, type TrainerState, type VocabCard } from '../../ipc/api';
import { useT } from '../../app/i18n';
import { useSettings } from '../../app/store';
import { errorText } from '../../app/userData';
import { confirmStep } from '../../app/confirm';
import { dateOfDay, dayNumber } from '../plans/plans';
import { MATURE_DAYS, percent, reviewsOn, streak } from './scheduler';
import { wholeNumber } from './VocabTab';

const HISTORY_DAYS = 14;

export function ProgressTab({ state, cards, reload }: { state: TrainerState; cards: ReadonlyMap<string, VocabCard>; reload: () => void }) {
  const t = useT();
  const lang = useSettings((s) => s.uiLang);
  const [goal, setGoal] = useState(String(state.goal));
  const [error, setError] = useState<string | null>(null);
  useEffect(() => setGoal(String(state.goal)), [state.goal]);

  const today = dayNumber(new Date());
  const all = [...cards.values()];
  const learned = all.filter((c) => c.reps > 0).length;
  const mature = all.filter((c) => c.reps > 0 && c.interval >= MATURE_DAYS).length;
  const due = all.filter((c) => c.dueDay <= today).length;
  const days = Array.from({ length: HISTORY_DAYS }, (_, i) => today - HISTORY_DAYS + 1 + i);
  const most = Math.max(1, state.goal, ...days.map((d) => reviewsOn(state.days, d)));
  const fmt = new Intl.DateTimeFormat(lang === 'en' ? 'en-GB' : lang === 'pl' ? 'pl-PL' : 'de-DE', { day: 'numeric', month: 'numeric' });
  const goalField = wholeNumber(goal);

  const saveGoal = (e: FormEvent) => {
    e.preventDefault();
    if (goalField.value == null || goalField.value > 500) return setError(t('trainer.badNumber'));
    trainerApi
      .goalSet(goalField.value)
      .then(() => (setError(null), reload()))
      .catch((err: unknown) => setError(errorText(err, t)));
  };

  const reset = async (scope: ResetScope) => {
    if (!(await confirmStep(t('trainer.reset.confirm'), t(`trainer.reset.${scope}`)))) return;
    trainerApi
      .reset(scope)
      .then(reload)
      .catch((err: unknown) => setError(errorText(err, t)));
  };

  return (
    <div className="tr-section">
      <div className="tr-stats" role="status">
        <span className="tr-accent">
          {t('trainer.stats.today')}: {t('trainer.goalBar', { done: reviewsOn(state.days, today), goal: state.goal })}
        </span>
        <span>{t('trainer.stats.streak', { n: streak(state.days, today) })}</span>
      </div>
      <p>{t('trainer.stats.cards', { n: all.length, learned, mature, due })}</p>
      <form className="tr-row" onSubmit={saveGoal} noValidate>
        <label>
          <span>{t('trainer.stats.goal')}</span>
          <input type="number" min={1} max={500} value={goal} onChange={(e) => setGoal(e.target.value)} aria-invalid={goalField.invalid || undefined} />
        </label>
        <button type="submit" className="tr-btn">
          {t('trainer.stats.saveGoal')}
        </button>
      </form>
      <h3>{t('trainer.stats.history')}</h3>
      <ul className="tr-history">
        {days.map((d) => {
          const n = reviewsOn(state.days, d);
          const label = t('trainer.stats.dayBar', { date: fmt.format(dateOfDay(d)), n });
          return (
            <li key={d} aria-label={label} title={label}>
              <span className={`tr-col${n >= state.goal ? ' met' : ''}`} style={{ height: `${(n / most) * 100}%` }} />
            </li>
          );
        })}
      </ul>
      <h3>{t('trainer.stats.parse')}</h3>
      {state.parse.length === 0 ? (
        <p className="muted">{t('trainer.stats.noParse')}</p>
      ) : (
        <table className="tr-table">
          <tbody>
            {state.parse.map((p) => (
              <tr key={`${p.testament}:${p.category}`}>
                <th scope="row">
                  {p.testament} · {t(p.testament === 'OT' && p.category === 'verb' ? 'trainer.cat.verbOT' : `trainer.cat.${p.category}`)}
                </th>
                <td>{t('trainer.stats.parseRow', { right: p.correct, n: p.attempts, p: percent(p.correct, p.attempts) })}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <div className="tr-actions">
        <button type="button" className="tr-btn" onClick={() => void reset('vocab')} disabled={all.length === 0}>
          <RotateCcw size={13} aria-hidden /> {t('trainer.reset.vocab')}
        </button>
        <button type="button" className="tr-btn" onClick={() => void reset('parse')} disabled={state.parse.length === 0}>
          <RotateCcw size={13} aria-hidden /> {t('trainer.reset.parse')}
        </button>
      </div>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      <p className="muted small">{t('trainer.local')}</p>
    </div>
  );
}
