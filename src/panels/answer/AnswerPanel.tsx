/**
 * Answer card (FEATURES L14, L15, B21; decisions D2, D3): a question answered only with verbatim
 * excerpts from the works — at most three of at most 300 characters per step, more on click — each
 * with its exact source, plus the matching verses. Nothing is generated. Every item is clickable:
 * excerpts open the work at the paragraph, verses set the passage of the link group.
 *
 * Params: `{ question?, scope?, scopeLabel?, nav? }`. A scope ("Ask this work", `askScope.ts`)
 * limits the excerpts to an author, a work, a set of works or a time range; it shows as a chip
 * that removes it. Bounds and read throttle are the same with and without a scope (Rust).
 */
import './answer.css';
import './texts';
import './palette';
import { useEffect, useState } from 'react';
import { ArrowRight, BookOpenText, MessageCircleQuestion, X } from 'lucide-react';
import { semanticApi, type AnswerExcerpt, type CitedAnswer, type ConceptVerse } from '../../ipc/semantic';
import { plural, useT } from '../../app/i18n';
import { parseScope, scopeKey, scopeLabel } from './scope';
import { useLinks, useSettings } from '../../app/store';
import { errorText } from '../../app/userData';
import { getDockApi, openPanel, openWork } from '../../app/workspaceApi';
import { PanelHeader, usePanelGroup } from '../PanelHeader';
import type { PanelProps } from '../registry';
import { excerptSegments } from '../guide/excerpt';
import { refLabel } from '../work/refs';
import { FIND_ROOT } from '../../app/find/registry';
import { refAttrs } from '../../app/RefHoverCard';

function ExcerptCard({ e }: { e: AnswerExcerpt }) {
  const t = useT();
  return (
    <article className="ans-card">
      {e.question && <p className="ans-question">{e.question}</p>}
      <p className="ans-excerpt">
        {excerptSegments(e.excerpt).map((s, i) => (s.highlighted ? <mark key={i}>{s.text}</mark> : <span key={i}>{s.text}</span>))}
      </p>
      <button type="button" className="ans-source" onClick={() => openWork(e.workId, e.blockId)} title={t('answer.open')}>
        <BookOpenText size={13} />
        <span className="ans-work">{e.workTitle}</span>
        {e.author && <span className="ans-author">{e.author}</span>}
        {e.sectionTitle && <span className="ans-section">{e.sectionTitle}</span>}
        <ArrowRight size={13} className="ans-go" />
      </button>
    </article>
  );
}

export function AnswerPanel(props: PanelProps) {
  const t = useT();
  const uiLang = useSettings((s) => s.uiLang);
  const defaultVersion = useSettings((s) => s.defaultVersion);
  const setPassage = useLinks((s) => s.setPassage);
  const [group] = usePanelGroup(props);
  const asked = (props.params.question as string | undefined) ?? '';
  const scope = parseScope(props.params.scope);
  const scoped = scopeKey(scope);
  const chip = scopeLabel(scope, t, (base, n) => plural(base, n, uiLang), props.params.scopeLabel as string | null | undefined);
  const [input, setInput] = useState(asked);
  const [question, setQuestion] = useState(asked);
  const [answer, setAnswer] = useState<CitedAnswer | null>(null);
  const [excerpts, setExcerpts] = useState<AnswerExcerpt[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (asked) {
      setInput(asked);
      setQuestion(asked);
    }
    // `nav` re-asks the same question from the box.
  }, [asked, props.params.nav]);

  useEffect(() => {
    if (!question.trim()) return;
    let alive = true;
    setLoading(true);
    setAnswer(null);
    setExcerpts([]);
    semanticApi
      .citedAnswer(question, uiLang, defaultVersion, 0, scope)
      .then((a) => {
        if (!alive) return;
        setAnswer(a);
        setExcerpts(a.excerpts);
        setError(null);
      })
      .catch((e: unknown) => alive && setError(errorText(e, t)))
      .finally(() => alive && setLoading(false));
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `scope` (a new object each render) is captured by `scoped`
  }, [question, uiLang, defaultVersion, t, props.params.nav, scoped]);

  const more = () => {
    if (answer?.next == null) return;
    setLoading(true);
    semanticApi
      .citedAnswer(question, uiLang, defaultVersion, answer.next, scope)
      .then((a) => {
        setExcerpts((old) => [...old, ...a.excerpts]);
        setAnswer((old) => (old ? { ...old, next: a.next } : a));
      })
      .catch((e: unknown) => setError(errorText(e, t)))
      .finally(() => setLoading(false));
  };

  const goVerse = (v: ConceptVerse) => {
    setPassage(group ?? 'A', { book: v.book, chapter: v.chapter, verse: v.verse });
    const dock = getDockApi();
    if (dock && !dock.panels.some((p) => p.api.component === 'reader')) openPanel('reader', { version: answer?.version });
  };

  const clearScope = () => props.api.updateParameters({ ...props.params, scope: null, scopeLabel: null });

  const submit = () => {
    const q = input.trim();
    if (q) setQuestion(q);
  };

  return (
    <div className="panel ans-panel">
      <PanelHeader props={props}>
        <span className="panel-title">{t('panel.answer')}</span>
      </PanelHeader>
      <div className="ans-body" {...FIND_ROOT}>
        <form
          className="ans-ask"
          onSubmit={(e) => {
            e.preventDefault();
            submit();
          }}
        >
          <MessageCircleQuestion size={16} />
          <input autoFocus value={input} onChange={(e) => setInput(e.target.value)} placeholder={t('answer.placeholder')} aria-label={t('answer.placeholder')} spellCheck={false} />
          <button type="submit" disabled={!input.trim()}>
            {t('answer.ask')}
          </button>
        </form>

        {chip && (
          <div className="ans-scope">
            <span className="ans-scope-label">{t('answer.scope.label')}</span>
            <span className="ans-chip" data-scope={scope.kind}>
              <span className="ans-chip-text">{chip}</span>
              <button type="button" onClick={clearScope} aria-label={t('answer.scope.remove')} title={t('answer.scope.remove')}>
                <X size={12} />
              </button>
            </span>
          </div>
        )}

        {!question && <p className="ans-explain">{chip ? t('answer.scope.empty', { scope: chip }) : t('answer.empty')}</p>}
        {question && <h2 className="ans-title">{question}</h2>}
        {error && <p className="ans-error">{error}</p>}
        {loading && excerpts.length === 0 && (
          <div className="ans-skeleton" aria-busy>
            <span />
            <span />
            <span />
          </div>
        )}
        {answer?.noMeaning && <p className="ans-explain">{t('answer.noMeaning')}</p>}

        {answer && !answer.noMeaning && (
          <>
            <section className="ans-sec">
              <h3>{t('answer.fromWorks')}</h3>
              {excerpts.length === 0 && !loading && <p className="ans-explain">{t(answer.scopeWorks === 0 ? 'answer.scope.noWorks' : 'answer.none')}</p>}
              {excerpts.map((e) => (
                <ExcerptCard key={`${e.blockId}`} e={e} />
              ))}
              {answer.next != null && (
                <button type="button" className="ans-more" onClick={more} disabled={loading}>
                  {t('answer.more')}
                </button>
              )}
            </section>

            {answer.verses.length > 0 && (
              <section className="ans-sec">
                <h3>{t('answer.verses')}</h3>
                <ul className="ans-verses">
                  {answer.verses.map((v) => (
                    <li key={v.canonId}>
                      <button type="button" onClick={() => goVerse(v)} {...refAttrs(v.canonId)}>
                        <span className="ans-ref">{refLabel(v.canonId, v.canonId, uiLang)}</span>
                        <span className="ans-vtext">{v.text}</span>
                        {v.cited > 0 && <span className="ans-cited">{t('answer.cited', { n: v.cited })}</span>}
                      </button>
                    </li>
                  ))}
                </ul>
              </section>
            )}
            <p className="ans-note">{t('answer.note')}</p>
          </>
        )}
      </div>
    </div>
  );
}
