/**
 * Printable quiz sheet and answer key through the PDF export's `document` template: the quiz's
 * own text as blocks; in the answer key each verse is an embedded Bible passage (a reference — Rust
 * fetches the text of the quiz's free edition itself and passes it through the export guard).
 */
import { translate, type UiLang } from '../../app/i18n';
import type { PdfData, PdfDocBlock, Quiz } from '../../ipc/api';
import { answerLabels, letter, rightAnswer } from './model';
import { trueFalseLabels } from './labels';
import './texts';

export type PrintKind = 'sheet' | 'key';

export function quizPdfData(quiz: Quiz, kind: PrintKind, lang: UiLang): PdfData {
  const tf = trueFalseLabels(lang);
  const blocks: PdfDocBlock[] = [];
  const qs = quiz.body.questions;
  if (kind === 'sheet') {
    blocks.push({ kind: 'paragraph', level: 0, text: translate(lang, 'quiz.print.name') });
    qs.forEach((q, i) => {
      blocks.push({ kind: 'ordered', level: 1, text: `${i + 1}. ${translate(lang, `quiz.kind.${q.kind}`)} ${q.prompt}` });
      answerLabels(q, tf).forEach((o, j) => {
        blocks.push({ kind: 'bullet', level: 2, text: q.kind === 'trueFalse' ? `☐ ${o}` : `☐ ${letter(j)}) ${o}` });
      });
    });
  } else {
    const version = quiz.body.version;
    qs.forEach((q, i) => {
      blocks.push({ kind: 'ordered', level: 1, text: `${i + 1}. ${rightAnswer(q, tf)}` });
      if (q.range && version) {
        blocks.push({ kind: 'embed', level: 0, text: '', anchor: { type: 'bible', version, canonFrom: q.range[0], canonTo: q.range[1] } });
      }
    });
  }
  const title = kind === 'sheet' ? quiz.title : `${quiz.title} – ${translate(lang, 'quiz.print.keyTitle')}`;
  return { title, passages: [], versions: quiz.body.version ? [quiz.body.version] : [], blocks };
}
