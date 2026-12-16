/**
 * Sermon editor (FEATURES L64, B32): an outline of points, sub-points, passages, illustrations and
 * notes. Passage chips show their text on hover. One click turns the outline into a slide deck
 * (slides module) or a handout PDF (Typst template "sermon"). Sermons are note documents of kind
 * `sermon`.
 */
import { useEffect, useRef, useState } from 'react';
import { ArrowDown, ArrowUp, IndentDecrease, IndentIncrease, Plus, Presentation, Trash2, X } from 'lucide-react';
import { fromCanonId, parseQuery } from '../../core/bibleref';
import { api, inTauri, userApi, type ResolvedQuote } from '../../ipc/api';
import { useLinks, useSettings, type LinkGroup } from '../../app/store';
import { useT } from '../../app/i18n';
import { FLOAT_TIP, Floating } from '../../app/floating';
import { LIST_DELAY_MS, errorText, useUserData } from '../../app/userData';
import { autoTitle, rangeLabel, refLangOf, type CanonRange } from '../../app/docTitle';
import { useTypedDocument } from '../../app/useDocument';
import { openPanel } from '../../app/workspaceApi';
import { PanelHeader, usePanelGroup } from '../PanelHeader';
import { usePanelVisible } from '../usePanelVisible';
import type { PanelProps } from '../registry';
import { useVersions, VersionSelect } from '../slides/SourcePane';
import { useSlides } from '../slides/store';
import { newDeck, outlineQueries, parsePassages, slidesFromOutline, type PassageInput } from '../slides/deck';
import { loadPassages, refLang as editionRefLang } from '../slides/build';
import { ExportButtons, FolderSelect } from '../notes/DocTools';
import { CopyDocLinkButton } from '../../app/CopyLinkButton';
import {
  ITEM_KINDS,
  addChips,
  insertItem,
  itemNumbers,
  moveItem,
  newSermon,
  parseChips,
  parseSermon,
  removeChip,
  removeItem,
  sermonOutline,
  shiftItem,
  updateItem,
  type ItemKind,
  type SermonDoc,
} from './model';
import './texts';
import '../study/study.css';
import './sermon.css';
import { DocumentList } from '../study/DocumentList';
import { Backlinks } from '../notes/WikiParts';
import { RepeatHint } from '../preachinglog/RepeatHint';
import { DocCheckButton, DossierBadges } from '../dossier/DocCheck';
import { sermonRanges } from '../dossier/docCheck';
import { FIND_ROOT } from '../../app/find/registry';

export function SermonPanel(props: PanelProps) {
  const t = useT();
  const [group] = usePanelGroup(props);
  const paramDoc = (props.params.documentId as number | null | undefined) ?? null;
  const nav = props.params.nav as number | undefined;
  const [selected, setSelected] = useState<number | null>(paramDoc);
  const visible = usePanelVisible(props.api);
  const sermons = useUserData(() => userApi.listDocuments({ kind: 'sermon' }), ['documents'], [], { delayMs: LIST_DELAY_MS, visible });

  useEffect(() => {
    setSelected(paramDoc);
  }, [paramDoc, nav]);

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
    <div className="panel sermon-panel">
      <PanelHeader props={props}>
        <span className="panel-title">{t('panel.sermon')}</span>
      </PanelHeader>
      <div className="study-layout">
        <aside className="study-side">
          <button type="button" className={`study-new-btn${selected == null ? ' active' : ''}`} onClick={() => setSelected(null)}>
            <Plus size={15} /> {t('sermon.new')}
          </button>
          <h3 className="study-side-h">{t('sermon.list')}</h3>
          <DocumentList docs={sermons.data ?? []} selected={selected} onSelect={setSelected} />
          {sermons.data && sermons.data.length === 0 && <p className="muted small">{t('sermon.none')}</p>}
          {selected != null && <Backlinks documentId={selected} className="study-backlinks" visible={visible} />}
        </aside>
        <section className="study-main" {...FIND_ROOT}>
          {selected == null ? (
            <NewSermon group={group} onCreated={setSelected} />
          ) : (
            <SermonEditor key={editorKey} id={selected} group={group} onDeleted={() => setSelected(null)} onRedirect={followCopy} panelApi={props.api} />
          )}
        </section>
      </div>
    </div>
  );
}

function NewSermon({ group, onCreated }: { group: LinkGroup | null; onCreated: (id: number) => void }) {
  const t = useT();
  const uiLang = useSettings((s) => s.uiLang);
  const defaultVersion = useSettings((s) => s.defaultVersion);
  const passage = useLinks((s) => s.passage[group ?? 'A']);
  const versions = useVersions();
  const [query, setQuery] = useState(() => {
    const from = passage.book * 1_000_000 + passage.chapter * 1000 + (passage.verse ?? 0);
    const to = passage.verse != null ? passage.book * 1_000_000 + passage.chapter * 1000 + (passage.verseTo ?? passage.verse) : from + 999;
    return rangeLabel({ canonFrom: from, canonTo: to }, uiLang);
  });
  const [version, setVersion] = useState(defaultVersion);
  const [error, setError] = useState<string | null>(null);

  const create = async () => {
    let range: CanonRange | null = null;
    if (query.trim()) {
      const ref = parseQuery(query, refLangOf(uiLang));
      if (!ref) {
        setError(t('sermon.badPassage'));
        return;
      }
      range = { canonFrom: ref.canonFrom, canonTo: ref.canonTo };
    }
    try {
      const doc = newSermon(range, version, uiLang);
      const d = await userApi.createDocument(autoTitle(t('doc.kind.sermon'), range, uiLang, new Date()), doc, [], 'sermon', null);
      onCreated(d.id);
    } catch (e) {
      setError(errorText(e, t));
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
      <h2>{t('sermon.new')}</h2>
      <label>
        <span>{t('sermon.passage')}</span>
        <input value={query} placeholder={t('sermon.passageHint')} onChange={(e) => setQuery(e.target.value)} autoFocus />
      </label>
      <label>
        <span>{t('sermon.edition')}</span>
        <VersionSelect value={version} onChange={setVersion} versions={versions} />
      </label>
      {error && <p className="error small">{error}</p>}
      <button type="submit" className="primary">
        {t('sermon.create')}
      </button>
    </form>
  );
}

/** Texts of passage chips, loaded on first hover (read throttle) and kept (the newest `CHIP_TEXTS_MAX`). */
const chipTexts = new Map<string, ResolvedQuote>();
const CHIP_TEXTS_MAX = 300;

function Chip({ range, version, lang, onRemove }: { range: CanonRange; version: string; lang: SermonDoc['lang']; onRemove: () => void }) {
  const t = useT();
  const key = `${version}:${range.canonFrom}-${range.canonTo}`;
  const [text, setText] = useState<ResolvedQuote | null>(chipTexts.get(key) ?? null);
  const [open, setOpen] = useState(false);
  const chip = useRef<HTMLSpanElement>(null);
  const load = () => {
    setOpen(true);
    if (text || !inTauri()) return;
    userApi
      .resolveQuotes([{ type: 'bible', version: version || null, canonFrom: range.canonFrom, canonTo: range.canonTo }])
      .then(([q]) => {
        if (!q) return;
        chipTexts.set(key, q);
        if (chipTexts.size > CHIP_TEXTS_MAX) chipTexts.delete(chipTexts.keys().next().value!);
        setText(q);
      })
      .catch(() => undefined);
  };
  return (
    <span ref={chip} className="sermon-chip" onMouseEnter={load} onMouseLeave={() => setOpen(false)} onFocus={load} onBlur={() => setOpen(false)} tabIndex={0}>
      {rangeLabel(range, lang)}
      <DossierBadges range={range} />
      <button type="button" className="sermon-chip-x" title={t('sermon.removeRef')} aria-label={t('sermon.removeRef')} onClick={onRemove}>
        <X size={11} />
      </button>
      {open && (
        <Floating anchor={chip} zIndex={FLOAT_TIP} className={`sermon-chip-card${text?.protected ? ' protected' : ''}`} role="tooltip">
          {text ? (
            text.error ? (
              <span className="muted">{text.error}</span>
            ) : (
              <>
                {text.parts.map((p, i) => (
                  <span key={i}>
                    {p.canonId != null && <sup className="study-vnum">{fromCanonId(p.canonId).verse}</sup>}
                    {p.text}{' '}
                  </span>
                ))}
                <span className="sermon-chip-source">{text.source}</span>
              </>
            )
          ) : (
            <span className="muted">{t('sermon.loadingText')}</span>
          )}
        </Floating>
      )}
    </span>
  );
}

function SermonEditor({ id, group, onDeleted, onRedirect, panelApi }: { id: number; group: LinkGroup | null; onDeleted: () => void; onRedirect: (copyId: number) => void; panelApi: PanelProps['api'] }) {
  const t = useT();
  const uiLang = useSettings((s) => s.uiLang);
  const versions = useVersions();
  const { docId, title, doc, folderId, status, error, setTitle, setDoc, flush, onBlur } = useTypedDocument(id, parseSermon, onRedirect);
  /** The document shown (the conflict copy after one): every action acts on it. */
  const shown = docId ?? id;
  const [message, setMessage] = useState<{ text: string; error: boolean } | null>(null);
  const [focusId, setFocusId] = useState<string | null>(null);
  const [refInput, setRefInput] = useState<{ id: string; text: string } | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [busy, setBusy] = useState(false);
  const inputs = useRef(new Map<string, HTMLTextAreaElement>());

  // Focus a new or moved line once (its textarea exists after the doc update), then let go:
  // refocusing on every doc change would pull the focus back from the palette or other panels.
  useEffect(() => {
    const el = focusId ? inputs.current.get(focusId) : undefined;
    if (!el) return;
    el.focus();
    setFocusId(null);
  }, [focusId, doc]);

  if (!doc) return <p className="muted study-placeholder">{error ?? t('notes.loading')}</p>;
  const numbers = itemNumbers(doc.items);
  const lang = refLangOf(uiLang);

  const add = (index: number, kind: ItemKind) => {
    let newId = '';
    setDoc((d) => {
      const r = insertItem(d, index, kind);
      newId = r.id;
      return r.doc;
    });
    setFocusId(newId);
  };

  const toSlides = async () => {
    setBusy(true);
    setMessage(null);
    try {
      await flush();
      const list = versions.length > 0 ? versions : inTauri() ? await api.listVersions() : [];
      const edition = list.find((v) => v.code === doc.version) ?? list.find((v) => v.code === useSettings.getState().defaultVersion);
      if (!edition) throw new Error(t('content.missing'));
      const rl = editionRefLang(edition);
      const outline = sermonOutline(doc, title, rl);
      const loaded = new Map<string, PassageInput[]>();
      await Promise.all(outlineQueries(outline).map(async (q) => loaded.set(q, await loadPassages(parsePassages(q, rl, useSettings.getState().uiLang), edition))));
      const slides = slidesFromOutline(outline, loaded, { outline: t('slides.outline') });
      if (slides.length === 0) {
        setMessage({ text: t('sermon.slidesEmpty'), error: true });
        return;
      }
      useSlides.getState().setDeck(newDeck(title, slides, Date.now()), true);
      openPanel('slides', { group }, { reuse: true });
      setMessage({ text: t('sermon.slidesDone', { n: slides.length }), error: false });
    } catch (e) {
      setMessage({ text: errorText(e, t), error: true });
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    try {
      await userApi.deleteDocument(shown);
      onDeleted();
    } catch (e) {
      setMessage({ text: errorText(e, t), error: true });
    }
  };

  const status_ = (m: string | null, e?: boolean) => setMessage(m ? { text: m, error: !!e } : null);

  return (
    <div className="study-editor" onBlur={onBlur}>
      <div className="study-meta">
        <input className="study-title" value={title} aria-label={t('sermon.title')} placeholder={t('sermon.title')} onChange={(e) => setTitle(e.target.value)} />
        <div className="study-toolbar" role="toolbar">
          <button type="button" className="sermon-action" disabled={busy} onClick={() => void toSlides()}>
            <Presentation size={15} /> {t('sermon.toSlides')}
          </button>
          <ExportButtons documentId={shown} beforeExport={flush} label={t('sermon.handout')} onStatus={status_} panelApi={panelApi} />
          <DocCheckButton ranges={() => sermonRanges(doc)} />
          <CopyDocLinkButton documentId={shown} />
          <span className="study-status muted">{status === 'saving' ? t('notes.saving') : status === 'saved' ? t('notes.saved') : ''}</span>
          <FolderSelect key={shown} documentId={shown} folderId={folderId} />
          {confirmDelete ? (
            <button type="button" className="note-delete confirm" onClick={() => void remove()} onBlur={() => setConfirmDelete(false)}>
              {t('sermon.deleteConfirm')}
            </button>
          ) : (
            <button type="button" className="note-tool" title={t('sermon.delete')} aria-label={t('sermon.delete')} onClick={() => setConfirmDelete(true)}>
              <Trash2 size={16} />
            </button>
          )}
        </div>
        {(message || error) && <p className={message?.error || error ? 'error small' : 'muted small'}>{message?.text ?? error}</p>}
      </div>
      <div className="study-body sermon-body">
        <div className="sermon-head">
          {doc.passage && (
            <Chip range={doc.passage} version={doc.version} lang={doc.lang} onRemove={() => setDoc((d) => ({ ...d, passage: null }))} />
          )}
          <VersionSelect value={doc.version} versions={versions} onChange={(v) => setDoc((d) => ({ ...d, version: v }))} />
          <span className="muted small">{t('sermon.hint')}</span>
        </div>
        {doc.passage && <RepeatHint ranges={[[doc.passage.canonFrom, doc.passage.canonTo]]} className="sermon-repeat" />}
        <ol className="sermon-items">
          {doc.items.map((it, i) => (
            <li key={it.id} className={`sermon-item kind-${it.kind} level-${it.level}`} style={{ marginLeft: `${it.level * 26}px` }}>
              <span className="sermon-num">{it.kind === 'point' ? numbers[i] : ''}</span>
              <div className="sermon-item-body">
                <div className="sermon-item-row">
                  <select
                    className="sermon-kind"
                    value={it.kind}
                    aria-label={t(`sermon.kind.${it.kind}`)}
                    onChange={(e) => setDoc((d) => updateItem(d, it.id, { kind: e.target.value as ItemKind }))}
                  >
                    {ITEM_KINDS.map((k) => (
                      <option key={k} value={k}>
                        {t(`sermon.kind.${k}`)}
                      </option>
                    ))}
                  </select>
                  <textarea
                    ref={(el) => {
                      if (el) inputs.current.set(it.id, el);
                      else inputs.current.delete(it.id);
                    }}
                    rows={1}
                    className="sermon-text"
                    value={it.text}
                    placeholder={t(`sermon.placeholder.${it.kind}`)}
                    aria-label={t(`sermon.kind.${it.kind}`)}
                    onChange={(e) => setDoc((d) => updateItem(d, it.id, { text: e.target.value }))}
                    onBlur={(e) => {
                      const chips = parseChips(e.target.value, lang);
                      if (chips.length > 0) setDoc((d) => addChips(d, it.id, chips));
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && !e.shiftKey) {
                        e.preventDefault();
                        add(i, it.kind === 'point' ? 'point' : it.kind);
                      } else if (e.key === 'Tab') {
                        e.preventDefault();
                        setDoc((d) => shiftItem(d, it.id, e.shiftKey ? -1 : 1));
                      } else if (e.key === 'Backspace' && it.text === '' && doc.items.length > 1) {
                        e.preventDefault();
                        setFocusId(doc.items[i - 1]?.id ?? doc.items[i + 1]?.id ?? null);
                        setDoc((d) => removeItem(d, it.id));
                      }
                    }}
                  />
                  <span className="sermon-tools">
                    <button type="button" className="icon-btn" title={t('sermon.outdent')} aria-label={t('sermon.outdent')} onClick={() => setDoc((d) => shiftItem(d, it.id, -1))}>
                      <IndentDecrease size={13} />
                    </button>
                    <button type="button" className="icon-btn" title={t('sermon.indent')} aria-label={t('sermon.indent')} onClick={() => setDoc((d) => shiftItem(d, it.id, 1))}>
                      <IndentIncrease size={13} />
                    </button>
                    <button type="button" className="icon-btn" disabled={i === 0} title={t('sermon.up')} aria-label={t('sermon.up')} onClick={() => setDoc((d) => moveItem(d, it.id, -1))}>
                      <ArrowUp size={13} />
                    </button>
                    <button
                      type="button"
                      className="icon-btn"
                      disabled={i === doc.items.length - 1}
                      title={t('sermon.down')}
                      aria-label={t('sermon.down')}
                      onClick={() => setDoc((d) => moveItem(d, it.id, 1))}
                    >
                      <ArrowDown size={13} />
                    </button>
                    <button type="button" className="icon-btn" title={t('sermon.remove')} aria-label={t('sermon.remove')} onClick={() => setDoc((d) => removeItem(d, it.id))}>
                      <X size={13} />
                    </button>
                  </span>
                </div>
                <div className="sermon-chips">
                  {it.refs.map((r, k) => (
                    <Chip key={`${r.canonFrom}-${r.canonTo}`} range={r} version={doc.version} lang={doc.lang} onRemove={() => setDoc((d) => removeChip(d, it.id, k))} />
                  ))}
                  {refInput?.id === it.id ? (
                    <input
                      className="sermon-ref-input"
                      autoFocus
                      value={refInput.text}
                      placeholder={t('sermon.addRef')}
                      aria-label={t('sermon.addRef')}
                      onChange={(e) => setRefInput({ id: it.id, text: e.target.value })}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          const chips = parseChips(refInput.text, lang);
                          if (chips.length > 0) setDoc((d) => addChips(d, it.id, chips));
                          setRefInput(null);
                        }
                        if (e.key === 'Escape') setRefInput(null);
                      }}
                      onBlur={() => setRefInput(null)}
                    />
                  ) : (
                    <button type="button" className="sermon-add-ref" title={t('sermon.addRef')} aria-label={t('sermon.addRef')} onClick={() => setRefInput({ id: it.id, text: '' })}>
                      <Plus size={11} />
                    </button>
                  )}
                </div>
              </div>
            </li>
          ))}
        </ol>
        <div className="sermon-add-row">
          {ITEM_KINDS.map((k) => (
            <button key={k} type="button" className="study-add" onClick={() => add(doc.items.length - 1, k)}>
              <Plus size={13} /> {t(`sermon.kind.${k}`)}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}
