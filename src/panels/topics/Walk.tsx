/**
 * Walking a topic path, curated or own, one station at a time: progress ("Station 3 of 8" and a
 * bar), the station's passages and targets, the commentary and the question for reflection,
 * Back / Next. Entering a station moves the linked panels along (`followStep`).
 */
import { useEffect, useEffectEvent, useRef } from 'react';
import { ArrowLeft, ArrowRight, Check, List } from 'lucide-react';
import { useT } from '../../app/i18n';
import { followStep, showTarget } from './follow';
import { kindKey, targetLabel, type LabelContext, type WalkStep } from './own';

export interface WalkProps {
  title: string;
  steps: readonly WalkStep[];
  step: number;
  onStep: (step: number | null) => void;
  ctx: LabelContext;
}

export function Walk({ title, steps, step, onStep, ctx }: WalkProps) {
  const t = useT();
  const current = steps[step];
  const total = steps.length;
  // Moves the linked panels when a station is entered (not again on re-renders of the same one).
  const followed = useRef<string | null>(null);
  const follow = useEffectEvent((s: WalkStep) => followStep(s, ctx));
  useEffect(() => {
    if (!current || followed.current === current.key) return;
    followed.current = current.key;
    follow(current);
  }, [current]);
  if (!current) return null;
  const last = step >= total - 1;
  return (
    <section className="topic-walk" aria-label={title} data-step={step}>
      <div className="topic-walk-head">
        <button type="button" className="topic-link" onClick={() => onStep(null)}>
          <List size={14} aria-hidden /> {t('topics.walk.overview')}
        </button>
        <span className="topic-walk-progress-text" aria-live="polite">
          {t('topics.walk.progress', { n: step + 1, total })}
        </span>
      </div>
      <div className="topic-walk-bar" role="progressbar" aria-valuemin={1} aria-valuemax={total} aria-valuenow={step + 1} aria-label={title}>
        <span style={{ width: `${((step + 1) / total) * 100}%` }} />
      </div>
      <h2 className="topic-title">{title}</h2>
      <article className="topic-walk-station" data-station={current.key}>
        {current.title && <h3 className="topic-walk-station-title">{current.title}</h3>}
        {current.targets.length > 0 && (
          <div className="topic-refs">
            {current.targets.map((target, i) => (
              <button key={i} type="button" className="plan-ref topic-target" data-kind={target.kind} title={t(kindKey(target.kind))} onClick={() => showTarget(target, ctx)}>
                {targetLabel(target, ctx)}
              </button>
            ))}
          </div>
        )}
        {current.comment && <p className="topic-why">{current.comment}</p>}
        {current.question && (
          <p className="topic-question-box">
            <span className="topic-question-label">{t('topics.own.question')}</span> {current.question}
          </p>
        )}
      </article>
      <div className="topic-walk-nav">
        <button type="button" className="topic-btn" disabled={step === 0} onClick={() => onStep(step - 1)}>
          <ArrowLeft size={14} aria-hidden /> {t('topics.walk.prev')}
        </button>
        {last ? (
          <button type="button" className="topic-btn topic-primary" onClick={() => onStep(null)}>
            <Check size={14} aria-hidden /> {t('topics.walk.finish')}
          </button>
        ) : (
          <button type="button" className="topic-btn topic-primary" onClick={() => onStep(step + 1)}>
            {t('topics.walk.next')} <ArrowRight size={14} aria-hidden />
          </button>
        )}
      </div>
    </section>
  );
}
