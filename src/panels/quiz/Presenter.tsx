/**
 * Presenter view of a running quiz: the picture the room sees (preview), countdown, controls,
 * the teams' points (host enters them) and the outputs — full screen on a second screen and the
 * Live Studio's lower third. Keys work while focus is inside this view or the quiz is on a screen.
 */
import { useEffect, useMemo, useRef } from 'react';
import { useT } from '../../app/i18n';
import { useSettings } from '../../app/store';
import { errorText } from '../../app/userData';
import { SlideCanvas } from '../slides/SlideCanvas';
import { presenterLabels } from './labels';
import { clock, frameSlide, ranking } from './presenterMachine';
import { startPresenting, startStreaming, stopPresenting, stopStreaming, useQuizSession } from './session';

export function Presenter({ onClose, say }: { onClose: () => void; say: (text: string, error?: boolean) => void }) {
  const t = useT();
  const lang = useSettings((s) => s.uiLang);
  const { quiz, state, presenting, streaming, act } = useQuizSession();
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => root.current?.focus(), []);
  const slide = useMemo(() => (quiz && state ? frameSlide(quiz, state, presenterLabels(lang, quiz)) : null), [quiz, state, lang]);
  if (!quiz || !state) return null;
  const q = quiz.body.questions[state.index];
  const timed = quiz.body.seconds > 0 && state.phase === 'question';
  const screen = () =>
    (presenting ? stopPresenting() : startPresenting()).catch((e: unknown) => say(t('quiz.presenter.failed', { error: errorText(e, t) }), true));
  const stream = () => (streaming ? stopStreaming() : startStreaming()).catch((e: unknown) => say(errorText(e, t), true));
  // In team order, so the buttons stay where they are while the points change.
  const rows = quiz.body.teams.map((team, index) => ({ team, score: state.scores[index] ?? 0, index }));
  const leader = ranking(quiz.body.teams, state.scores)[0];
  const position = state.phase === 'title' || state.phase === 'final' ? t(`quiz.presenter.phase.${state.phase}`) : `${t('quiz.questionOf', { n: state.index + 1, total: quiz.body.questions.length })} · ${t(`quiz.presenter.phase.${state.phase}`)}`;

  return (
    <div className="quiz-presenter" ref={root} tabIndex={0} data-phase={state.phase} data-index={state.index} aria-label={t('quiz.presenter.title', { title: quiz.title })}>
      <div className="quiz-row">
        <strong className="quiz-grow">{t('quiz.presenter.title', { title: quiz.title })}</strong>
        <button type="button" className={presenting ? 'quiz-primary quiz-screen' : 'quiz-screen'} aria-pressed={presenting} onClick={() => void screen()}>
          {presenting ? t('quiz.presenter.screenStop') : t('quiz.presenter.screen')}
        </button>
        <button type="button" className={streaming ? 'quiz-primary quiz-stream' : 'quiz-stream'} aria-pressed={streaming} onClick={() => void stream()}>
          {streaming ? t('quiz.presenter.streamStop') : t('quiz.presenter.stream')}
        </button>
        <button type="button" className="quiz-close" onClick={onClose}>
          {t('quiz.presenter.close')}
        </button>
      </div>
      <div className="quiz-stage">
        <SlideCanvas slide={slide} style="paper" theme="socinus" format="16:9" blackout={state.blackout || slide === null} className="quiz-preview" label={position} />
        <div className="quiz-side">
          <p className="quiz-position" aria-live="polite">
            {position}
          </p>
          {timed && (
            <p className={state.remainingMs > 0 ? 'quiz-clock' : 'quiz-clock quiz-clock-up'} role="timer">
              {state.remainingMs > 0 ? clock(state.remainingMs) : t('quiz.timeUp')}
            </p>
          )}
          {q && state.phase !== 'title' && state.phase !== 'final' && q.note && <p className="quiz-muted quiz-host-note">{q.note}</p>}
          <div className="quiz-row">
            <button type="button" className="quiz-prev" onClick={() => act({ type: 'prev' })}>
              {t('quiz.presenter.prev')}
            </button>
            <button type="button" className="quiz-reveal" disabled={state.phase !== 'question'} onClick={() => act({ type: 'reveal' })}>
              {t('quiz.presenter.reveal')}
            </button>
            <button type="button" className="quiz-primary quiz-next" disabled={state.phase === 'final' && !state.scoresShown} onClick={() => act({ type: 'next' })}>
              {t('quiz.presenter.next')}
            </button>
          </div>
          <div className="quiz-row">
            {quiz.body.seconds > 0 && (
              <button type="button" className="quiz-timer" disabled={state.phase !== 'question'} onClick={() => act({ type: 'timer' })}>
                {state.running ? t('quiz.presenter.timerPause') : t('quiz.presenter.timerStart')}
              </button>
            )}
            <button type="button" className="quiz-scores" aria-pressed={state.scoresShown} onClick={() => act({ type: 'scores' })}>
              {t('quiz.presenter.scores')}
            </button>
            <button type="button" aria-pressed={state.blackout} onClick={() => act({ type: 'blackout' })}>
              {t('quiz.presenter.blackout')}
            </button>
            <button type="button" onClick={() => act({ type: 'restart' })}>
              {t('quiz.presenter.restart')}
            </button>
          </div>
        </div>
      </div>
      {quiz.body.teams.length === 0 ? (
        <p className="quiz-muted">{t('quiz.presenter.noTeams')}</p>
      ) : (
        <table className="quiz-board">
          <tbody>
            {rows.map((r) => (
              <tr key={r.index} data-team={r.index} className={leader && leader.score > 0 && leader.index === r.index ? 'quiz-leader' : undefined}>
                <th scope="row">
                  {r.index + 1}. {r.team}
                </th>
                <td className="quiz-score">{r.score}</td>
                <td>
                  <button type="button" className="quiz-minus" aria-label={t('quiz.presenter.minus', { team: r.team })} onClick={() => act({ type: 'points', team: r.index, delta: -1 })}>
                    −1
                  </button>
                  <button type="button" className="quiz-plus" aria-label={t('quiz.presenter.plus', { team: r.team })} onClick={() => act({ type: 'points', team: r.index, delta: 1 })}>
                    +1
                  </button>
                  {q && state.phase !== 'title' && state.phase !== 'final' && (
                    <button type="button" className="quiz-award" onClick={() => act({ type: 'award', team: r.index })}>
                      {t('quiz.presenter.award', { n: q.points, team: r.team })}
                    </button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <p className="quiz-muted quiz-keys">{t('quiz.presenter.keys')}</p>
    </div>
  );
}
