/**
 * Sermon editor (FEATURES L64, B32): an outline of points, sub-points, passages, illustrations and
 * notes. Passage chips show their text on hover. One click turns the outline into a slide deck
 * (slides module) or a handout PDF (Typst template "sermon"). Sermons are note documents of kind
 * `sermon`.
 *
 * Depth (sermon editor depth): speaking time per section and in total against a target, sections
 * moved and collapsed as a whole, numbering styles, a "main point" marker, the illustration library
 * and a pane with every cited passage. Every outline change is a document edit in the undo
 * journal; a tool action (move, mark, indent, insert, remove, an option) is one entry of its own.
 *
 * Run sheet (FEATURES A5): a pane builds the service's run sheet from the outline, edits it, makes
 * its slides and opens the teleprompter.
 */
import { useEffect, useEffectEvent, useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  BookMarked,
  BookmarkPlus,
  ChevronDown,
  ChevronRight,
  ChevronsDown,
  ChevronsUp,
  IndentDecrease,
  IndentIncrease,
  ListChecks,
  ListTree,
  Plus,
  Presentation,
  Star,
  Trash2,
  X,
} from 'lucide-react';
import { fromCanonId, parseQuery } from '../../core/bibleref';
import { api, illustrationApi, inTauri, userApi, type Illustration, type ResolvedQuote } from '../../ipc/api';
import { useLinks, useSettings, type LinkGroup } from '../../app/store';
import { useT } from '../../app/i18n';
import { FLOAT_TIP, Floating } from '../../app/floating';
import { LIST_DELAY_MS, errorText, useUserData } from '../../app/userData';
import { autoTitle, rangeLabel, refLangOf, TITLE_MAX, type CanonRange } from '../../app/docTitle';
import { useTypedDocument } from '../../app/useDocument';
import { openPanel } from '../../app/workspaceApi';
import { afterDiscard, unsavedWork } from '../../app/unsaved';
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
  NUMBERING_STYLES,
  addChips,
  blockEnd,
  hasChildren,
  hiddenItems,
  insertIllustration,
  insertItem,
  itemNumbers,
  linkIllustration,
  moveBlock,
  moveItem,
  setDocOption,
  toggleCollapsed,
  toggleMain,
  newSermon,
  parseChips,
  parseSermon,
  removeChip,
  removeItem,
  sermonOutline,
  shiftItem,
  updateItem,
  type ItemKind,
  type NumberingStyle,
  type SermonDoc,
} from './model';
import { DEFAULT_WPM, clock, effectiveWpm, estimate } from './timing';
import { usePassageWords } from './usePassageWords';
import { TimingBar } from './TimingBar';
import { PassagePanel } from './PassagePanel';
import { IllustrationLibrary, Uses } from './IllustrationLibrary';
import { RunSheetPane } from './RunSheetPane';
import './texts';
import '../study/study.css';
import './sermon.css';
import { DocumentList } from '../study/DocumentList';
import { Backlinks } from '../notes/WikiParts';
import { RepeatHint } from '../preachinglog/RepeatHint';
import { DocCheckButton, DossierBadges } from '../dossier/DocCheck';
import { sermonRanges } from '../dossier/docCheckRanges';
import { FIND_ROOT } from '../../app/find/registry';

export function SermonPanel(props: PanelProps) {
  const t = useT();
  const [group] = usePanelGroup(props);
  const paramDoc = (props.params.documentId as number | null | undefined) ?? null;
  const nav = props.params.nav as number | undefined;
  const [selected, setSelected] = useState<number | null>(paramDoc);
  const visible = usePanelVisible(props.api);
  const sermons = useUserData(() => userApi.listDocuments({ kind: 'sermon' }), ['documents'], [], { delayMs: LIST_DELAY_MS, visible });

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
    <div className="panel sermon-panel">
      <PanelHeader props={props}>
        <span className="panel-title">{t('panel.sermon')}</span>
      </PanelHeader>
      <div className="study-layout">
        <aside className="study-side">
          <button type="button" className={`study-new-btn${selected == null ? ' active' : ''}`} onClick={() => choose(null)}>
            <Plus size={15} /> {t('sermon.new')}
          </button>
          <h3 className="study-side-h">{t('sermon.list')}</h3>
          <DocumentList docs={sermons.data ?? []} selected={selected} onSelect={(id) => choose(id)} />
          {sermons.data && sermons.data.length === 0 && <p className="muted small">{t('sermon.none')}</p>}
          {selected != null && <Backlinks documentId={selected} className="study-backlinks" visible={visible} />}
        </aside>
        <section className="study-main" {...FIND_ROOT}>
          {selected == null ? (
            // The field takes the focus only in the panel in front: a task layout (L05) opens this panel
            // beside the reader it puts in front, and an autofocus here would pull the front to it.
            <NewSermon group={group} onCreated={setSelected} focus={props.api.isActive} />
          ) : (
            <SermonEditor key={editorKey} id={selected} group={group} onDeleted={() => setSelected(null)} onRedirect={followCopy} panelApi={props.api} />
          )}
        </section>
      </div>
    </div>
  );
}

function NewSermon({ group, onCreated, focus }: { group: LinkGroup | null; onCreated: (id: number) => void; focus: boolean }) {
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
        <input value={query} placeholder={t('sermon.passageHint')} onChange={(e) => setQuery(e.target.value)} autoFocus={focus} />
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
  // `setDoc` for typing, `step` for tool actions: each is one undo entry of its own (useDocument.ts).
  const { docId, title, doc, folderId, status, error, setTitle, setDoc, step, flush, cancel, onBlur } = useTypedDocument(id, parseSermon, onRedirect, panelApi.id);
  /** The document shown (the conflict copy after one): every action acts on it. */
  const shown = docId ?? id;
  const [message, setMessage] = useState<{ text: string; error: boolean } | null>(null);
  const [focusId, setFocusId] = useState<string | null>(null);
  const [refInput, setRefInput] = useState<{ id: string; text: string } | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [busy, setBusy] = useState(false);
  const [pane, setPane] = useState<'passages' | 'library' | 'runsheet' | null>(null);
  const inputs = useRef(new Map<string, HTMLTextAreaElement>());
  /** Id of the line last focused: the library inserts after it. */
  const lastLine = useRef<string | null>(null);
  const words = usePassageWords(doc);

  // Focus a new or moved line once (its textarea exists after the doc update), then let go:
  // refocusing on every doc change would pull the focus back from the palette or other panels.
  useEffect(() => {
    const el = focusId ? inputs.current.get(focusId) : undefined;
    if (!el) return;
    el.focus();
    setFocusId(null);
  }, [focusId, doc]);

  if (!doc) return <p className="muted study-placeholder">{error ?? t('notes.loading')}</p>;
  const numbers = itemNumbers(doc.items, doc.numbering);
  const lang = refLangOf(uiLang);
  const hidden = hiddenItems(doc.items);
  const wpm = effectiveWpm(doc, uiLang);
  const times = estimate(doc, wpm, words);
  const sectionTime = new Map(times.sections.map((x) => [x.id, x.seconds]));

  const insertFromLibrary = (it: Illustration) => {
    let newId = '';
    step((d) => {
      const at = lastLine.current ? d.items.findIndex((x) => x.id === lastLine.current) : -1;
      const r = insertIllustration(d, at >= 0 ? at : d.items.length - 1, it);
      newId = r.id;
      return r.doc;
    });
    setFocusId(newId);
  };

  const saveToLibrary = async (itemId: string) => {
    const it = doc.items.find((x) => x.id === itemId);
    if (!it?.text.trim()) return;
    try {
      const firstLine = it.text.trim().split('\n')[0]!;
      const title = firstLine.length > 80 ? `${firstLine.slice(0, 79)}…` : firstLine;
      const saved = await illustrationApi.create({ kind: 'illustration', title, body: it.text, source: '', tags: [], passages: it.refs.map((r) => [r.canonFrom, r.canonTo]) });
      step((d) => linkIllustration(d, itemId, saved.uid));
      setMessage({ text: t('sermon.libSaved'), error: false });
    } catch (e) {
      setMessage({ text: errorText(e, t), error: true });
    }
  };

  /** A new line after `index`; `level` puts it at that level (after a collapsed item's hidden sub-items). */
  const add = (index: number, kind: ItemKind, level?: number) => {
    let newId = '';
    step((d) => {
      const r = insertItem(d, index, kind);
      newId = r.id;
      return level == null ? r.doc : updateItem(r.doc, r.id, { level });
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
    // a pending (or failed) save would write the deleted document again
    cancel();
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
        <input className="study-title" value={title} maxLength={TITLE_MAX} aria-label={t('sermon.title')} placeholder={t('sermon.title')} onChange={(e) => setTitle(e.target.value)} />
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
            <Chip range={doc.passage} version={doc.version} lang={doc.lang} onRemove={() => step((d) => ({ ...d, passage: null }))} />
          )}
          <VersionSelect value={doc.version} versions={versions} onChange={(v) => step((d) => ({ ...d, version: v }))} />
          <label className="sermon-numbering">
            <span className="muted small">{t('sermon.numbering')}</span>
            <select value={doc.numbering ?? 'classic'} onChange={(e) => step((d) => setDocOption(d, { numbering: e.target.value as NumberingStyle }))}>
              {NUMBERING_STYLES.map((n) => (
                <option key={n} value={n}>
                  {t(`sermon.numbering.${n}`)}
                </option>
              ))}
            </select>
          </label>
          <button type="button" className={`study-add sermon-pane-toggle${pane === 'passages' ? ' active' : ''}`} aria-pressed={pane === 'passages'} onClick={() => setPane((p) => (p === 'passages' ? null : 'passages'))}>
            <ListTree size={13} /> {t('sermon.passages')}
          </button>
          <button type="button" className={`study-add sermon-pane-toggle${pane === 'library' ? ' active' : ''}`} aria-pressed={pane === 'library'} onClick={() => setPane((p) => (p === 'library' ? null : 'library'))}>
            <BookMarked size={13} /> {t('sermon.library')}
          </button>
          <button type="button" className={`study-add sermon-pane-toggle${pane === 'runsheet' ? ' active' : ''}`} aria-pressed={pane === 'runsheet'} onClick={() => setPane((p) => (p === 'runsheet' ? null : 'runsheet'))}>
            <ListChecks size={13} /> {t('runsheet.title')}
          </button>
          <span className="muted small">{t('sermon.hint')}</span>
        </div>
        {doc.passage && <RepeatHint ranges={[[doc.passage.canonFrom, doc.passage.canonTo]]} className="sermon-repeat" />}
        <TimingBar
          estimate={times}
          edition={doc.version}
          wpm={doc.wpm}
          defaultWpm={DEFAULT_WPM[uiLang]}
          targetMin={doc.targetMin}
          onWpm={(v) => step((d) => setDocOption(d, { wpm: v }))}
          onTarget={(v) => step((d) => setDocOption(d, { targetMin: v }))}
        />
        {pane === 'passages' && <PassagePanel ranges={sermonRanges(doc)} readAloud={words} group={group} onClose={() => setPane(null)} />}
        {pane === 'library' && <IllustrationLibrary onInsert={insertFromLibrary} onClose={() => setPane(null)} />}
        {pane === 'runsheet' && (
          <RunSheetPane doc={doc} title={title} docId={shown} wpm={wpm} words={words} versions={versions} group={group} setDoc={setDoc} step={step} flush={flush} onClose={() => setPane(null)} />
        )}
        <ol className="sermon-items">
          {doc.items.map((it, i) => {
            if (hidden.has(it.id)) return null;
            const parent = hasChildren(doc.items, i);
            const section = it.kind === 'point' && it.level === 0;
            const seconds = section ? sectionTime.get(it.id) : undefined;
            return (
              <li
                key={it.id}
                className={`sermon-item kind-${it.kind} level-${it.level}${it.main ? ' main' : ''}${it.collapsed ? ' collapsed' : ''}`}
                style={{ marginLeft: `${it.level * 26}px` }}
                data-item={it.id}
              >
                <span className="sermon-num">
                  {parent ? (
                    <button
                      type="button"
                      className="sermon-collapse"
                      aria-expanded={!it.collapsed}
                      title={t(it.collapsed ? 'sermon.expand' : 'sermon.collapse')}
                      aria-label={t(it.collapsed ? 'sermon.expand' : 'sermon.collapse')}
                      onClick={() => step((d) => toggleCollapsed(d, it.id))}
                    >
                      {it.collapsed ? <ChevronRight size={12} /> : <ChevronDown size={12} />}
                    </button>
                  ) : null}
                  {it.kind === 'point' ? numbers[i] : ''}
                </span>
                <div className="sermon-item-body">
                  <div className="sermon-item-row">
                    <select
                      className="sermon-kind"
                      value={it.kind}
                      aria-label={t(`sermon.kind.${it.kind}`)}
                      onChange={(e) => step((d) => updateItem(d, it.id, { kind: e.target.value as ItemKind }))}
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
                      onFocus={() => {
                        lastLine.current = it.id;
                      }}
                      onBlur={(e) => {
                        const chips = parseChips(e.target.value, lang);
                        if (chips.length > 0) setDoc((d) => addChips(d, it.id, chips));
                      }}
                      onKeyDown={(e) => {
                        if (e.altKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
                          e.preventDefault();
                          const delta = e.key === 'ArrowUp' ? -1 : 1;
                          step((d) => (e.shiftKey ? moveBlock(d, it.id, delta) : moveItem(d, it.id, delta)));
                          setFocusId(it.id);
                        } else if (e.key === 'Enter' && !e.shiftKey) {
                          e.preventDefault();
                          // below a collapsed item the new line comes after its hidden sub-items
                          if (it.collapsed) add(blockEnd(doc.items, i) - 1, it.kind, it.level);
                          else add(i, it.kind === 'point' ? 'point' : it.kind);
                        } else if (e.key === 'Tab') {
                          e.preventDefault();
                          step((d) => shiftItem(d, it.id, e.shiftKey ? -1 : 1));
                        } else if (e.key === 'Backspace' && it.text === '' && doc.items.length > 1) {
                          e.preventDefault();
                          setFocusId(doc.items[i - 1]?.id ?? doc.items[i + 1]?.id ?? null);
                          step((d) => removeItem(d, it.id));
                        }
                      }}
                    />
                    {seconds != null && seconds > 0 && (
                      <span className="sermon-section-time muted small" title={t('sermon.time')}>
                        {t('sermon.timeSection', { t: clock(seconds) })}
                      </span>
                    )}
                    {it.main && (
                      <span className="sermon-main-badge" title={t('sermon.mainBadge')}>
                        <Star size={12} aria-hidden /> {t('sermon.mainBadge')}
                      </span>
                    )}
                    {it.collapsed && <span className="muted small">{t('sermon.hiddenCount', { n: hiddenCount(doc.items, i) })}</span>}
                    <span className="sermon-tools">
                      <button
                        type="button"
                        className={`icon-btn${it.main ? ' active' : ''}`}
                        aria-pressed={!!it.main}
                        title={t(it.main ? 'sermon.unmain' : 'sermon.main')}
                        aria-label={t(it.main ? 'sermon.unmain' : 'sermon.main')}
                        onClick={() => step((d) => toggleMain(d, it.id))}
                      >
                        <Star size={13} />
                      </button>
                      {it.kind === 'illustration' && !it.illustration && it.text.trim() !== '' && (
                        <button type="button" className="icon-btn" title={t('sermon.libToLibrary')} aria-label={t('sermon.libToLibrary')} onClick={() => void saveToLibrary(it.id)}>
                          <BookmarkPlus size={13} />
                        </button>
                      )}
                      {section && (
                        <>
                          <button type="button" className="icon-btn" title={t('sermon.sectionUp')} aria-label={t('sermon.sectionUp')} onClick={() => step((d) => moveBlock(d, it.id, -1))}>
                            <ChevronsUp size={13} />
                          </button>
                          <button type="button" className="icon-btn" title={t('sermon.sectionDown')} aria-label={t('sermon.sectionDown')} onClick={() => step((d) => moveBlock(d, it.id, 1))}>
                            <ChevronsDown size={13} />
                          </button>
                        </>
                      )}
                      <button type="button" className="icon-btn" title={t('sermon.outdent')} aria-label={t('sermon.outdent')} onClick={() => step((d) => shiftItem(d, it.id, -1))}>
                        <IndentDecrease size={13} />
                      </button>
                      <button type="button" className="icon-btn" title={t('sermon.indent')} aria-label={t('sermon.indent')} onClick={() => step((d) => shiftItem(d, it.id, 1))}>
                        <IndentIncrease size={13} />
                      </button>
                      <button type="button" className="icon-btn" disabled={i === 0} title={t('sermon.up')} aria-label={t('sermon.up')} onClick={() => step((d) => moveItem(d, it.id, -1))}>
                        <ArrowUp size={13} />
                      </button>
                      <button
                        type="button"
                        className="icon-btn"
                        disabled={i === doc.items.length - 1}
                        title={t('sermon.down')}
                        aria-label={t('sermon.down')}
                        onClick={() => step((d) => moveItem(d, it.id, 1))}
                      >
                        <ArrowDown size={13} />
                      </button>
                      <button type="button" className="icon-btn" title={t('sermon.remove')} aria-label={t('sermon.remove')} onClick={() => step((d) => removeItem(d, it.id))}>
                        <X size={13} />
                      </button>
                    </span>
                  </div>
                  <div className="sermon-chips">
                    {it.refs.map((r, k) => (
                      <Chip key={`${r.canonFrom}-${r.canonTo}`} range={r} version={doc.version} lang={doc.lang} onRemove={() => step((d) => removeChip(d, it.id, k))} />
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
                            if (chips.length > 0) step((d) => addChips(d, it.id, chips));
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
                  {it.illustration && <LibraryOrigin uid={it.illustration} documentId={shown} />}
                </div>
              </li>
            );
          })}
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

/** Items hidden under the collapsed item `index`. */
function hiddenCount(items: SermonDoc['items'], index: number): number {
  let n = 0;
  for (let k = index + 1; k < items.length && items[k]!.level > items[index]!.level; k += 1) n += 1;
  return n;
}

/** "From the library: …" under an item taken from it, with the other sermons that used it. */
function LibraryOrigin({ uid, documentId }: { uid: string; documentId: number }) {
  const t = useT();
  const [title, setTitle] = useState<string | null>(null);
  useEffect(() => {
    if (!inTauri()) return;
    let alive = true;
    illustrationApi
      .byUids([uid])
      .then(([it]) => alive && setTitle(it?.title ?? null))
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [uid]);
  if (title == null) return null;
  return (
    <div className="sermon-origin">
      <span className="muted small">{t('sermon.libFrom', { title })}</span>
      <Uses uid={uid} exclude={documentId} also />
    </div>
  );
}
