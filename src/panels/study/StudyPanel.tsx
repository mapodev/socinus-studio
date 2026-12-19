/**
 * Bible study builder (FEATURES L63, L66): pick a passage, generate a study (text, observe /
 * interpret / apply questions, Racovian Catechism questions, Socinian quotes as references), edit
 * it, and print it as handout in a leader and a participant version (Typst template "handout").
 * Studies are note documents of kind `study`; they are listed here and in the notes panel.
 */
import { useEffect, useEffectEvent, useMemo, useRef, useState } from 'react';
import { ArrowDown, ArrowUp, BookOpen, Plus, Trash2, X } from 'lucide-react';
import { fromCanonId, parseQuery } from '../../core/bibleref';
import { inTauri, studyApi, userApi, type Anchor, type ResolvedQuote, type StudySources } from '../../ipc/api';
import { useLinks, useSettings } from '../../app/store';
import { UI_LANGS, useT, type UiLang } from '../../app/i18n';
import { LIST_DELAY_MS, errorText, useUserData } from '../../app/userData';
import { autoTitle, rangeLabel, refLangOf, TITLE_MAX } from '../../app/docTitle';
import { useTypedDocument } from '../../app/useDocument';
import { openPanel } from '../../app/workspaceApi';
import { afterDiscard, unsavedWork } from '../../app/unsaved';
import { PanelHeader, usePanelGroup } from '../PanelHeader';
import { usePanelVisible } from '../usePanelVisible';
import type { PanelProps } from '../registry';
import { useVersions, VersionSelect } from '../slides/SourcePane';
import { ExportButtons, FolderSelect } from '../notes/DocTools';
import { CopyDocLinkButton } from '../../app/CopyLinkButton';
import {
  STUDY_LABELS,
  addQuestion,
  buildStudy,
  moveQuestion,
  parseStudy,
  removeQuestion,
  removeQuote,
  updateQuestion,
  updateQuoteNote,
  type StudyDoc,
} from './model';
import './texts';
import './study.css';
import { DocumentList } from './DocumentList';
import { anchorKey, resolveCached } from './quoteCache';
import { Backlinks } from '../notes/WikiParts';
import { DocCheckButton, DossierBadges } from '../dossier/DocCheck';
import { studyRanges } from '../dossier/docCheckRanges';
import { FIND_ROOT } from '../../app/find/registry';

/** Passage of the link group as text ("Jak 1,19–27"), the default of a new study. */
function groupPassageText(p: { book: number; chapter: number; verse?: number; verseTo?: number } | undefined, lang: UiLang): string {
  if (!p) return '';
  const from = p.book * 1_000_000 + p.chapter * 1000 + (p.verse ?? 0);
  const to = p.verse != null ? p.book * 1_000_000 + p.chapter * 1000 + (p.verseTo ?? p.verse) : from + 999;
  return rangeLabel({ canonFrom: from, canonTo: to }, lang);
}

export function StudyPanel(props: PanelProps) {
  const t = useT();
  const [group] = usePanelGroup(props);
  const paramDoc = (props.params.documentId as number | null | undefined) ?? null;
  const nav = props.params.nav as number | undefined;
  const [selected, setSelected] = useState<number | null>(paramDoc);
  const visible = usePanelVisible(props.api);
  const studies = useUserData(() => userApi.listDocuments({ kind: 'study' }), ['documents'], [], { delayMs: LIST_DELAY_MS, visible });

  // Another document (or "new"): an editor holding unsaved changes asks first (`unsaved.ts`). A
  // document opened from outside that the user turns down leaves the panel parameters as they were.
  const selectedRef = useRef(selected);
  selectedRef.current = selected;
  const choose = (next: number | null, keep?: () => void) => {
    if (next !== selectedRef.current) afterDiscard(unsavedWork(props.api.id), 'leave', () => setSelected(next), keep);
  };
  const followParams = useEffectEvent(() => choose(paramDoc, () => props.api.updateParameters({ ...props.params, documentId: selectedRef.current })));
  useEffect(() => followParams(), [paramDoc, nav]);

  useEffect(() => {
    if ((props.params.documentId ?? null) !== selected) props.api.updateParameters({ ...props.params, documentId: selected });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- push only a changed selection into the params; params/api are read fresh then
  }, [selected]);

  // After a conflict copy the panel shows the copy (list, backlinks, layout) while the editor keeps
  // its state: it stays keyed by the document it was opened with.
  const copyOf = useRef(new Map<number, number>());
  const editorKey = selected == null ? null : (copyOf.current.get(selected) ?? selected);
  const followCopy = (copy: number) => {
    if (selected != null) copyOf.current.set(copy, copyOf.current.get(selected) ?? selected);
    setSelected(copy);
  };

  return (
    <div className="panel study-panel">
      <PanelHeader props={props}>
        <span className="panel-title">{t('panel.study')}</span>
      </PanelHeader>
      <div className="study-layout">
        <aside className="study-side">
          <button type="button" className={`study-new-btn${selected == null ? ' active' : ''}`} onClick={() => choose(null)}>
            <Plus size={15} /> {t('study.new')}
          </button>
          <h3 className="study-side-h">{t('study.list')}</h3>
          <DocumentList docs={studies.data ?? []} selected={selected} onSelect={(id) => choose(id)} />
          {studies.data && studies.data.length === 0 && <p className="muted small">{t('study.none')}</p>}
          {selected != null && <Backlinks documentId={selected} className="study-backlinks" visible={visible} />}
        </aside>
        <section className="study-main">
          {selected == null ? (
            // The field takes the focus only in the panel in front: a task layout (L05) opens this panel
            // beside the reader it puts in front, and an autofocus here would pull the front to it.
            <NewStudy group={group} onCreated={setSelected} focus={props.api.isActive} />
          ) : (
            <StudyEditor key={editorKey} id={selected} group={group} onDeleted={() => setSelected(null)} onRedirect={followCopy} panelApi={props.api} />
          )}
        </section>
      </div>
    </div>
  );
}

function NewStudy({ group, onCreated, focus }: { group: ReturnType<typeof usePanelGroup>[0]; onCreated: (id: number) => void; focus: boolean }) {
  const t = useT();
  const uiLang = useSettings((s) => s.uiLang);
  const defaultVersion = useSettings((s) => s.defaultVersion);
  const passage = useLinks((s) => s.passage[group ?? 'A']);
  const versions = useVersions();
  const [query, setQuery] = useState(() => groupPassageText(passage, uiLang));
  const [version, setVersion] = useState(defaultVersion);
  const [lang, setLang] = useState<UiLang>(uiLang);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const create = async () => {
    const ref = parseQuery(query, refLangOf(uiLang));
    if (!ref || (ref.chapterTo != null && ref.chapterTo - ref.chapter > 1)) {
      setError(t('study.badPassage'));
      return;
    }
    const range = { canonFrom: ref.canonFrom, canonTo: ref.canonTo };
    setBusy(true);
    setError(null);
    try {
      const sources: StudySources | null = inTauri() ? await studyApi.sources(range.canonFrom, range.canonTo, lang).catch(() => null) : null;
      const doc = buildStudy({ passage: range, version, lang, ref: rangeLabel(range, lang), sources });
      const title = autoTitle(STUDY_LABELS[lang].kind, range, lang, new Date());
      const d = await userApi.createDocument(title, doc, [], 'study', null);
      onCreated(d.id);
    } catch (e) {
      setError(errorText(e, t));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form
      className="study-new"
      onSubmit={(e) => {
        e.preventDefault();
        void create();
      }}
    >
      <h2>{t('study.new')}</h2>
      <label>
        <span>{t('study.passage')}</span>
        <input value={query} placeholder={t('study.passageHint')} onChange={(e) => setQuery(e.target.value)} autoFocus={focus} />
      </label>
      <label>
        <span>{t('study.edition')}</span>
        <VersionSelect value={version} onChange={setVersion} versions={versions} />
      </label>
      <label>
        <span>{t('study.language')}</span>
        <select value={lang} onChange={(e) => setLang(e.target.value as UiLang)}>
          {UI_LANGS.map((l) => (
            <option key={l} value={l}>
              {l === 'de' ? 'Deutsch' : l === 'en' ? 'English' : 'Polski'}
            </option>
          ))}
        </select>
      </label>
      {error && <p className="error small">{error}</p>}
      <button type="submit" className="primary" disabled={busy || !query.trim()}>
        {busy ? t('study.creating') : t('study.create')}
      </button>
    </form>
  );
}

/** Anchors whose text the editor shows: the passage, anchored questions, quotes (≤ 50). */
function displayAnchors(doc: StudyDoc): Anchor[] {
  const passage: Anchor = { type: 'bible', version: doc.version, canonFrom: doc.passage.canonFrom, canonTo: doc.passage.canonTo };
  const questions = doc.sections.flatMap((s) => s.questions.flatMap((q) => (q.anchor ? [q.anchor] : [])));
  return [passage, ...questions, ...doc.quotes.map((q) => q.anchor)].slice(0, 50);
}

function useResolved(doc: StudyDoc | null): Map<string, ResolvedQuote> | null {
  const anchors = useMemo(() => (doc ? displayAnchors(doc) : []), [doc]);
  const key = anchors.map(anchorKey).join('|');
  const [resolved, setResolved] = useState<Map<string, ResolvedQuote> | null>(null);
  useEffect(() => {
    if (!key || !inTauri()) return;
    let alive = true;
    // only anchors not shown before are resolved (and charged against the read brake)
    void resolveCached(anchors, (missing) => userApi.resolveQuotes(missing)).then((r) => alive && setResolved(r));
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `anchors` is derived from `key`; resolve again only when the anchor set changes
  }, [key]);
  return resolved;
}

function QuoteText({ q }: { q: ResolvedQuote | undefined }) {
  if (!q || q.error) return null;
  return (
    <span className={`study-quote-text${q.protected ? ' protected' : ''}`}>
      {q.parts.map((p, i) => (
        <span key={i}>
          {p.canonId != null && <sup className="study-vnum">{fromCanonId(p.canonId).verse}</sup>}
          {p.text}{' '}
        </span>
      ))}
    </span>
  );
}

function StudyEditor({ id, group, onDeleted, onRedirect, panelApi }: { id: number; group: ReturnType<typeof usePanelGroup>[0]; onDeleted: () => void; onRedirect: (copyId: number) => void; panelApi: PanelProps['api'] }) {
  const t = useT();
  const setPassage = useLinks((s) => s.setPassage);
  // `setDoc` for typing, `step` for tool actions: each is one undo entry of its own (useDocument.ts).
  const { docId, title, doc, folderId, status, error, setTitle, setDoc, step, flush, cancel, onBlur } = useTypedDocument(id, parseStudy, onRedirect, panelApi.id);
  /** The document shown (the conflict copy after one): every action acts on it. */
  const shown = docId ?? id;
  const resolved = useResolved(doc);
  const [message, setMessage] = useState<{ text: string; error: boolean } | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);

  if (!doc) return <p className="muted study-placeholder">{error ?? t('notes.loading')}</p>;
  const labels = STUDY_LABELS[doc.lang];
  const ref = rangeLabel(doc.passage, doc.lang);
  const passage = resolved?.get(anchorKey({ type: 'bible', version: doc.version, canonFrom: doc.passage.canonFrom, canonTo: doc.passage.canonTo }));
  let number = 0;

  const remove = async () => {
    // a pending (or failed) save would write the deleted document again
    cancel();
    try {
      await userApi.deleteDocument(shown);
      onDeleted();
    } catch (e) {
      setMessage({ text: errorText(e, t), error: true });
    }
  };

  return (
    <div className="study-editor" onBlur={onBlur}>
      <div className="study-meta">
        <input className="study-title" value={title} maxLength={TITLE_MAX} aria-label={t('study.title')} placeholder={t('study.title')} onChange={(e) => setTitle(e.target.value)} />
        <div className="study-toolbar" role="toolbar">
          <ExportButtons documentId={shown} beforeExport={flush} leader label={t('study.leader')} panelApi={panelApi} onStatus={(m, e) => setMessage(m ? { text: m, error: !!e } : null)} />
          <ExportButtons documentId={shown} beforeExport={flush} leader={false} label={t('study.participant')} onStatus={(m, e) => setMessage(m ? { text: m, error: !!e } : null)} />
          <DocCheckButton ranges={() => studyRanges(doc)} />
          <CopyDocLinkButton documentId={shown} />
          <span className="study-status muted">{status === 'saving' ? t('notes.saving') : status === 'saved' ? t('notes.saved') : ''}</span>
          <FolderSelect key={shown} documentId={shown} folderId={folderId} />
          {confirmDelete ? (
            <button type="button" className="note-delete confirm" onClick={() => void remove()} onBlur={() => setConfirmDelete(false)}>
              {t('study.deleteConfirm')}
            </button>
          ) : (
            <button type="button" className="note-tool" title={t('study.delete')} aria-label={t('study.delete')} onClick={() => setConfirmDelete(true)}>
              <Trash2 size={16} />
            </button>
          )}
        </div>
        {(message || error) && <p className={message?.error || error ? 'error small' : 'muted small'}>{message?.text ?? error}</p>}
      </div>
      <div className="study-body" {...FIND_ROOT}>
        <section className="study-passage">
          <header>
            <h2>
              {ref}
              <DossierBadges range={doc.passage} /> <span className="study-version">{doc.version}</span>
            </h2>
            <button
              type="button"
              className="icon-btn"
              title={t('study.openReader')}
              aria-label={t('study.openReader')}
              onClick={() => {
                const f = fromCanonId(doc.passage.canonFrom);
                const to = fromCanonId(doc.passage.canonTo);
                setPassage(group ?? 'A', { book: f.book, chapter: f.chapter, verse: f.verse || undefined, verseTo: to.chapter === f.chapter && to.verse < 999 ? to.verse : undefined });
                openPanel('reader', {}, { reuse: true });
              }}
            >
              <BookOpen size={15} />
            </button>
          </header>
          {passage ? <p className="study-text">{passage.error ? <span className="muted">{passage.error}</span> : <QuoteText q={passage} />}</p> : <p className="muted">{t('study.loadingText')}</p>}
        </section>

        <label className="study-field">
          <span>{t('study.intro')}</span>
          <textarea rows={3} value={doc.intro} onChange={(e) => setDoc((d) => ({ ...d, intro: e.target.value }))} />
        </label>

        {doc.sections.map((s, si) => (
          <section key={`${s.kind}-${si}`} className={`study-section kind-${s.kind}`}>
            <h3>{s.title}</h3>
            <ol className="study-questions">
              {s.questions.map((q, qi) => {
                number += 1;
                return (
                  <li key={q.id} className="study-q">
                    <span className="study-q-num">{number}</span>
                    <div className="study-q-body">
                      {q.anchor ? (
                        <div className="study-q-anchor">
                          <span className="study-q-label">{q.label}</span>
                          <QuoteText q={resolved?.get(anchorKey(q.anchor))} />
                        </div>
                      ) : (
                        <textarea
                          rows={2}
                          className="study-q-text"
                          aria-label={t('study.question')}
                          value={q.text}
                          onChange={(e) => setDoc((d) => updateQuestion(d, q.id, { text: e.target.value }))}
                        />
                      )}
                      <textarea
                        rows={1}
                        className="study-q-answer"
                        placeholder={t('study.answer')}
                        aria-label={t('study.answer')}
                        value={q.answer}
                        onChange={(e) => setDoc((d) => updateQuestion(d, q.id, { answer: e.target.value }))}
                      />
                    </div>
                    <span className="study-q-tools">
                      <button type="button" className="icon-btn" disabled={qi === 0} title={t('study.up')} aria-label={t('study.up')} onClick={() => step((d) => moveQuestion(d, q.id, -1))}>
                        <ArrowUp size={13} />
                      </button>
                      <button
                        type="button"
                        className="icon-btn"
                        disabled={qi === s.questions.length - 1}
                        title={t('study.down')}
                        aria-label={t('study.down')}
                        onClick={() => step((d) => moveQuestion(d, q.id, 1))}
                      >
                        <ArrowDown size={13} />
                      </button>
                      <button type="button" className="icon-btn" title={t('study.remove')} aria-label={t('study.remove')} onClick={() => step((d) => removeQuestion(d, q.id))}>
                        <X size={13} />
                      </button>
                    </span>
                  </li>
                );
              })}
            </ol>
            {s.kind !== 'catechism' && (
              <button type="button" className="study-add" onClick={() => step((d) => addQuestion(d, si).doc)}>
                <Plus size={13} /> {t('study.addQuestion')}
              </button>
            )}
          </section>
        ))}

        {doc.quotes.length > 0 && (
          <section className="study-section kind-quotes">
            <h3>{labels.quotes}</h3>
            <ul className="study-quotes">
              {doc.quotes.map((q, i) => (
                <li key={`${anchorKey(q.anchor)}-${i}`} className="study-quote">
                  <blockquote>
                    <QuoteText q={resolved?.get(anchorKey(q.anchor))} />
                    <cite>{q.label}</cite>
                  </blockquote>
                  <textarea rows={1} placeholder={t('study.quoteNote')} aria-label={t('study.quoteNote')} value={q.note} onChange={(e) => setDoc((d) => updateQuoteNote(d, i, e.target.value))} />
                  <button type="button" className="icon-btn" title={t('study.remove')} aria-label={t('study.remove')} onClick={() => step((d) => removeQuote(d, i))}>
                    <X size={13} />
                  </button>
                </li>
              ))}
            </ul>
          </section>
        )}

        <label className="study-field inline">
          <span>{t('study.noteLines')}</span>
          <input
            type="number"
            min={0}
            max={60}
            value={doc.noteLines}
            onChange={(e) => setDoc((d) => ({ ...d, noteLines: Math.max(0, Math.min(60, Number(e.target.value) || 0)) }))}
          />
        </label>
      </div>
    </div>
  );
}
