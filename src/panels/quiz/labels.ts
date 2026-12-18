/** Texts of the quiz pictures (presentation window, stream, print) in one UI language. */
import { translate, type UiLang } from '../../app/i18n';
import type { Quiz } from '../../ipc/api';
import { passageLabel } from '../preachinglog/chapters';
import type { PresenterLabels } from './presenterMachine';
import './texts';

export function trueFalseLabels(lang: UiLang): [string, string] {
  return [translate(lang, 'quiz.true'), translate(lang, 'quiz.false')];
}

export function presenterLabels(lang: UiLang, quiz: Quiz): PresenterLabels {
  const refLang = (quiz.body.lang || lang) as UiLang;
  return {
    questionOf: (n, total) => translate(lang, 'quiz.questionOf', { n, total }),
    kind: (q) => translate(lang, `quiz.kind.${q.kind}`),
    answer: translate(lang, 'quiz.answer'),
    scores: translate(lang, 'quiz.scores'),
    finalScores: translate(lang, 'quiz.finalScores'),
    timeUp: translate(lang, 'quiz.timeUp'),
    trueFalse: trueFalseLabels(lang),
    questions: (n) => translate(lang, 'quiz.questions', { n }),
    reference: (q) => (q.range ? passageLabel(q.range, refLang) : ''),
    edition: quiz.body.version,
  };
}
