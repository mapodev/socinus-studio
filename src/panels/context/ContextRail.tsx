/**
 * Context rail (FEATURES L45, B10, B14, D6): what the Socinian sources say about one verse —
 * passages in the works, the Racovian NT note, catechism questions, the dispute dossier and the
 * cross-reference count. Used beside the reader and as the standalone panel `context`.
 */
import './context.css';
import './texts';
import { useEffect, useState } from 'react';
import { ChevronRight, GripVertical, PanelRightOpen, Scale, X } from 'lucide-react';
import { contextApi, type ContextHit, type VerseContext } from '../../ipc/context';
import { useT } from '../../app/i18n';
import { useSettings, type LinkGroup, type Passage } from '../../app/store';
import { startNewPanelDrag, type NewPanelDrag } from '../../app/windows/mime';
import { errorText } from '../../app/userData';
import { openDossier, openPanel, openWork } from '../../app/workspaceApi';
import { refAttrs } from '../../app/RefHoverCard';
import { excerptSegments } from '../guide/excerpt';
import { noteParts } from '../reader/noteText';
import { passageOf, refLabel } from '../work/refs';
import { hitMeta } from './rail';
import { RailCommentaries } from '../modules/CommentaryPanel';
import { CitedInBooks } from '../modules/CitedIn';
import { VerseNotes } from '../notes/VerseNotes';
import { StudyLinksRail } from '../openviews/StudyLinksRail';
import '../search/meaningTexts';
import '../timeline/texts';

const MORE_PAGE = 5;
/** Skeleton only for loads that take noticeably long (no flicker on fast verse changes). */
const SKELETON_DELAY = 120;

interface Props {
  canonId: number | null;
  group: LinkGroup | null;
  /** Bible version of the reader (cross-reference previews). */
  version: string;
  /** Moves the reader/link group to a passage (note references, dossier). */
  onPassage: (p: Passage) => void;
  onClose?: () => void;
  /**
   * Beside the reader: the rail can become a dock panel of its own — by the button, or by dragging
   * its head onto the dock (`asPanel` describes that panel; `onDetached` runs after the drop).
   */
  detach?: { asPanel: NewPanelDrag; onButton: () => void; onDetached: () => void };
}

function Skeleton() {
  return (
    <div className="cx-skeleton" aria-hidden="true">
      {[0, 1, 2].map((i) => (
        <div key={i} className="cx-sk-hit">
          <span className="cx-sk-line short" />
          <span className="cx-sk-line" />
          <span className="cx-sk-line" />
          <span className="cx-sk-line mid" />
        </div>
      ))}
    </div>
  );
}

export function Hit({ hit }: { hit: ContextHit }) {
  const t = useT();
  return (
    <button type="button" className="cx-hit" onClick={() => openWork(hit.workId, hit.blockId)} title={hitMeta(hit)}>
      <span className="cx-hit-meta">
        <span>
          {hit.workAuthor && (
            <>
              {hit.workAuthor}
              <span className="cx-dot"> · </span>
            </>
          )}
          <span className="cx-work">{hit.workTitle}</span>
        </span>
        {hit.sectionTitle && <span className="cx-section">{hit.sectionTitle}</span>}
      </span>
      <span className="cx-excerpt" lang={hit.workLang}>
        {excerptSegments(hit.excerpt).map((s, i) => (s.highlighted ? <mark key={i}>{s.text}</mark> : <span key={i}>{s.text}</span>))}
      </span>
      {(!hit.exact || hit.inFootnote || hit.editorial) && (
        <span className="cx-tags">
          {!hit.exact && <span>{t('context.range')}</span>}
          {hit.inFootnote && <span>{t('context.footnote')}</span>}
          {hit.editorial && <span>{t('context.editorial')}</span>}
        </span>
      )}
    </button>
  );
}

export function ContextRail({ canonId, group, version, onPassage, onClose, detach }: Props) {
  const t = useT();
  const uiLang = useSettings((s) => s.uiLang);
  const [data, setData] = useState<VerseContext | null>(null);
  const [hits, setHits] = useState<ContextHit[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [slow, setSlow] = useState(false);

  useEffect(() => {
    if (canonId == null) return;
    let alive = true;
    setLoading(true);
    setSlow(false);
    const timer = setTimeout(() => alive && setSlow(true), SKELETON_DELAY);
    contextApi
      .forVerse(canonId, uiLang)
      .then((d) => {
        if (!alive) return;
        setData(d);
        setHits(d.passages.hits);
        setError(null);
      })
      .catch((e: unknown) => alive && setError(errorText(e, t)))
      .finally(() => {
        clearTimeout(timer);
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
      clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [canonId, uiLang]);

  const more = () => {
    if (!data) return;
    contextApi
      .passages(data.canonId, data.lang, hits.length, MORE_PAGE)
      .then((p) => setHits((h) => [...h, ...p.hits]))
      .catch((e: unknown) => setError(errorText(e, t)));
  };

  const current = data && data.canonId === canonId ? data : null;
  const showSkeleton = canonId != null && loading && slow && !current;
  const stale = canonId != null && loading && !current;
  const view = current ?? (stale ? data : null);
  const label = canonId != null ? refLabel(canonId, canonId, uiLang) : '';

  const empty =
    view != null &&
    view.passages.total === 0 &&
    view.rntNotes.length === 0 &&
    view.catechism.total === 0 &&
    view.dossiers.length === 0;

  return (
    <div className="cx-rail" aria-busy={loading}>
      <div
        className={`cx-head${detach ? ' detachable' : ''}`}
        draggable={detach ? true : undefined}
        title={detach ? t('context.detach.drag') : undefined}
        onDragStart={detach ? (e) => startNewPanelDrag(e.nativeEvent, detach.asPanel) : undefined}
        onDragEnd={detach ? (e) => e.dataTransfer.dropEffect !== 'none' && detach.onDetached() : undefined}
      >
        {detach && <GripVertical className="cx-grip" size={14} aria-hidden />}
        <div className="cx-head-text">
          <span className="cx-verse" {...(canonId != null ? refAttrs(canonId, canonId, group) : {})}>
            {label}
          </span>
          {view && view.passages.total > 0 && (
            <span className="cx-summary">{t('context.summary', { passages: view.passages.total, works: view.passages.works })}</span>
          )}
        </div>
        {detach && (
          <button type="button" className="icon-btn cx-detach" onClick={detach.onButton} aria-label={t('context.detach')} title={t('context.detach')}>
            <PanelRightOpen size={15} />
          </button>
        )}
        {onClose && (
          <button type="button" className="icon-btn" onClick={onClose} aria-label={t('context.close')} title={t('context.close')}>
            <X size={15} />
          </button>
        )}
      </div>

      <div className={`cx-body${stale ? ' stale' : ''}`}>
        {canonId == null && <p className="cx-explain">{t('context.pick')}</p>}
        {error && <p className="cx-error">{error}</p>}
        {showSkeleton && <Skeleton />}
        {!showSkeleton && view && canonId != null && (
          <>
            {empty && <p className="cx-explain">{t('context.empty')}</p>}

            {!empty && (
              <section className="cx-sec">
                <h3 className="cx-sec-title">{t('context.socinians')}</h3>
                {view.langFallback && <p className="cx-note">{t('context.fallback')}</p>}
                {view.passages.total === 0 && <p className="cx-muted">{t('context.noPassages')}</p>}
                {hits.map((h) => (
                  <Hit key={h.refId} hit={h} />
                ))}
                {hits.length < view.passages.total && (
                  <div className="cx-more">
                    <span>{t('context.shown', { shown: hits.length, total: view.passages.total })}</span>
                    <button type="button" className="cx-link" onClick={more}>
                      {t('context.more')}
                    </button>
                  </div>
                )}
              </section>
            )}

            {view.rntNotes.length > 0 && (
              <section className="cx-sec">
                <h3 className="cx-sec-title">{t('context.rnt')}</h3>
                <ul className="cx-notes">
                  {view.rntNotes.map((n, i) => (
                    <li key={i}>
                      {n.letter && <span className="cx-letter">{n.letter}</span>}
                      <span className="cx-kind">{t(`context.note.${n.kind}`) === `context.note.${n.kind}` ? n.kind : t(`context.note.${n.kind}`)}</span>
                      <span className="cx-note-text">
                        {noteParts(n.text, n.refsJson, n.spansJson).map((p, j) =>
                          p.ref ? (
                            <button key={j} type="button" className="cx-ref" {...refAttrs(p.ref.from, p.ref.to, group)} onClick={() => onPassage(passageOf(p.ref!.from, p.ref!.to))}>
                              {p.text}
                            </button>
                          ) : (
                            <span key={j} className={p.italic ? 'it' : undefined}>
                              {p.text}
                            </span>
                          ),
                        )}
                      </span>
                    </li>
                  ))}
                </ul>
              </section>
            )}

            {view.catechism.total > 0 && (
              <section className="cx-sec">
                <h3 className="cx-sec-title">{t('context.catechism')}</h3>
                {view.catechism.questions.map((q) => (
                  <button key={q.blockId} type="button" className="cx-question" onClick={() => openWork(q.workId, q.blockId)}>
                    <span className={`cx-q${q.question ? '' : ' noq'}`}>{q.question ? excerptSegments(q.question).map((s) => s.text).join('') : q.sectionTitle}</span>
                    <span className="cx-q-meta">
                      {q.question ? q.sectionTitle : ''}
                      {q.inFootnote && <span className="cx-q-fn">{t('context.catechism.cited')}</span>}
                    </span>
                  </button>
                ))}
                {view.catechism.total > view.catechism.questions.length && (
                  <p className="cx-muted">{t('context.catechism.more', { n: view.catechism.total - view.catechism.questions.length })}</p>
                )}
              </section>
            )}

            {view.dossiers.length > 0 && (
              <section className="cx-sec">
                <h3 className="cx-sec-title">{t('context.dossier')}</h3>
                {view.dossiers.map((d) => (
                  <button
                    key={d.id}
                    type="button"
                    className="cx-dossier"
                    title={t('context.dossier.open')}
                    onClick={() => openDossier(d.id)}
                  >
                    <Scale size={15} className="cx-dossier-icon" aria-hidden="true" />
                    <span className="cx-dossier-body">
                      <span className="cx-dossier-label" {...refAttrs(d.canonFrom, d.canonTo, group)}>
                        {d.label} · {d.groupTitle}
                      </span>
                      <span className="cx-dossier-title">{d.title}</span>
                      <span className="cx-dossier-question">{d.question}</span>
                    </span>
                  </button>
                ))}
              </section>
            )}

            <RailCommentaries canonId={canonId} group={group} />
            <VerseNotes canonId={canonId} className="cx-sec" />
            <CitedInBooks canonId={canonId} className="cx-cited" />
            <StudyLinksRail canonId={canonId} group={group} className="cx-sec" />

            {view.xrefCount > 0 && (
              <section className="cx-sec">
                <button
                  type="button"
                  className="cx-xrefs"
                  onClick={() => openPanel('crossrefs', { group, canonId, version }, { reuse: true })}
                  title={t('context.xrefs.open', { n: view.xrefCount })}
                >
                  <span className="cx-sec-title">{t('context.xrefs')}</span>
                  <span className="cx-count">{view.xrefCount}</span>
                  <ChevronRight size={14} />
                </button>
              </section>
            )}

            <section className="cx-sec">
              <button type="button" className="cx-xrefs" onClick={() => openPanel('timeline', { group, canonId }, { reuse: true })}>
                <span className="cx-sec-title">{t('timeline.open')}</span>
                <ChevronRight size={14} />
              </button>
            </section>

            <section className="cx-sec">
              <button
                type="button"
                className="cx-xrefs"
                onClick={() => openPanel('search', { group, tab: 'meaning', like: canonId, version, nav: Date.now() }, { reuse: true })}
              >
                <span className="cx-sec-title">{t('reader.versesLike')}</span>
                <ChevronRight size={14} />
              </button>
            </section>
          </>
        )}
      </div>
    </div>
  );
}
