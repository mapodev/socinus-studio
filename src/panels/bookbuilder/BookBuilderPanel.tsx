/**
 * Book builder (V030 F17, FEATURES "Own book"): the user composes a book of ordered blocks —
 * headings, own text, Bible passages in one or more editions and languages (one after the other
 * or side by side), work quotes and page breaks — and gets a finished PDF (Typst, `book.typ`) or
 * Markdown. Only references are stored; Rust fetches the texts and applies the export guard while
 * typesetting, exactly like the PDF panel. Every change is undoable (⌘Z).
 */
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { BookPlus, FileDown, FileText, Heading, LibraryBig, Pilcrow, Plus, Printer, Radio, SeparatorHorizontal, Trash2 } from 'lucide-react';
import { api, inTauri, type PdfPreview, type VersionInfo } from '../../ipc/api';
import {
  BOOK_FONTS,
  PAGE_SIZES,
  addPersonalBook,
  bookApi,
  type BlockData,
  type BlockKind,
  type BookBlock,
  type BookProject,
  type BookSettings,
} from '../../ipc/bookbuilder';
import { useT } from '../../app/i18n';
import { useSettings } from '../../app/store';
import { errorText, useUserData } from '../../app/userData';
import { PanelHeader } from '../PanelHeader';
import '../../live/content/sendTexts';
import type { PanelProps } from '../registry';
import { BlockRow } from './BlockEditor';
import { defaultSettings, defaultVersions, dropIndex, fileName, moveItem, newBlock, parseBookPassages } from './model';
import './texts';
import './bookbuilder.css';

const PREVIEW_DELAY_MS = 600;
const PAGE_LABEL: Record<string, string> = { a4: 'A4', a5: 'A5', '6x9': '6×9″', '5x8': '5×8″' };

/** Object URLs of SVG pages, revoked when the pages change. */
function useSvgUrls(pages: string[]): string[] {
  const urls = useMemo(() => pages.map((svg) => URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' }))), [pages]);
  useEffect(() => () => urls.forEach((u) => URL.revokeObjectURL(u)), [urls]);
  return urls;
}

function Settings({ project, onError }: { project: BookProject; onError: (e: unknown) => void }) {
  const t = useT();
  const [draft, setDraft] = useState<BookSettings>(project);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const pending = useRef<BookSettings | null>(null);
  const key = `${project.id}:${project.updatedAt}`;
  useEffect(() => {
    if (!pending.current) setDraft(project);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- re-sync only when the stored project changes (`key` = id + updatedAt)
  }, [key]);
  const flush = () => {
    clearTimeout(timer.current);
    const s = pending.current;
    pending.current = null;
    if (s && s.title.trim()) bookApi.update(project.id, s).catch(onError);
  };
  // Texts are saved after a pause, choices at once.
  const change = (patch: Partial<BookSettings>, now = false) => {
    const next = { ...draft, ...patch };
    setDraft(next);
    pending.current = next;
    clearTimeout(timer.current);
    if (now) flush();
    else timer.current = setTimeout(flush, 500);
  };
  // eslint-disable-next-line react-hooks/exhaustive-deps -- save on unmount only; Settings is keyed by project id
  useEffect(() => () => flush(), []);

  const segments = <K extends keyof BookSettings>(k: K, values: readonly BookSettings[K][], label: (v: BookSettings[K]) => string) => (
    <div className="bb-segments" role="radiogroup" aria-label={t(`book.${k === 'pageSize' ? 'pageSize' : k}`)}>
      {values.map((v) => (
        <button key={String(v)} type="button" role="radio" aria-checked={draft[k] === v} className={draft[k] === v ? 'active' : ''} onClick={() => change({ [k]: v } as Partial<BookSettings>, true)}>
          {label(v)}
        </button>
      ))}
    </div>
  );

  return (
    <details className="bb-settings">
      <summary>{t('book.settings')}</summary>
      <div className="bb-settings-grid">
        {(['title', 'subtitle', 'author'] as const).map((k) => (
          <label key={k} className="bb-field">
            <span>{t(`book.${k}`)}</span>
            <input value={draft[k]} aria-invalid={k === 'title' && !draft.title.trim()} onChange={(e) => change({ [k]: e.target.value })} onBlur={flush} />
          </label>
        ))}
        <div className="bb-field bb-inline">
          <span>{t('book.lang')}</span>
          {segments('lang', ['de', 'en', 'pl'] as const, (v) => v.toUpperCase())}
        </div>
        <div className="bb-field bb-inline">
          <span>{t('book.pageSize')}</span>
          {segments('pageSize', PAGE_SIZES, (v) => PAGE_LABEL[v] ?? v)}
        </div>
        <div className="bb-field bb-inline">
          <span>{t('book.font')}</span>
          {segments('font', BOOK_FONTS, (v) => t(`book.font.${v}`))}
        </div>
        <div className="bb-inline-checks">
          <label className="bb-check">
            <input type="checkbox" checked={draft.cover} onChange={(e) => change({ cover: e.target.checked }, true)} />
            {t('book.cover')}
          </label>
          <label className="bb-check">
            <input type="checkbox" checked={draft.toc} onChange={(e) => change({ toc: e.target.checked }, true)} />
            {t('book.toc')}
          </label>
        </div>
      </div>
    </details>
  );
}

function AddBar({ projectId, count, versions, onError }: { projectId: number; count: number; versions: readonly string[]; onError: (e: unknown) => void }) {
  const t = useT();
  const uiLang = useSettings((s) => s.uiLang);
  const [refs, setRefs] = useState('');
  const [invalid, setInvalid] = useState(false);
  const add = (data: BlockData) => bookApi.addBlocks({ projectId }, [data], count).catch(onError);
  const addSimple = (kind: BlockKind) => void add(newBlock(kind, versions));
  const addBible = () => {
    const passages = parseBookPassages(refs, uiLang);
    setInvalid(passages.length === 0);
    if (passages.length === 0) return;
    void add({ ...newBlock('bible', versions), passages } as BlockData).then(() => setRefs(''));
  };
  return (
    <div className="bb-add">
      <div className="bb-add-row">
        <span className="bb-add-label">{t('book.add')}</span>
        <button type="button" className="bb-button" onClick={() => addSimple('heading')}>
          <Heading size={14} aria-hidden /> {t('book.add.heading')}
        </button>
        <button type="button" className="bb-button" onClick={() => addSimple('text')}>
          <Pilcrow size={14} aria-hidden /> {t('book.add.text')}
        </button>
        <button type="button" className="bb-button" onClick={() => addSimple('pageBreak')}>
          <SeparatorHorizontal size={14} aria-hidden /> {t('book.add.pageBreak')}
        </button>
      </div>
      <form
        className="bb-add-row"
        onSubmit={(e) => {
          e.preventDefault();
          addBible();
        }}
      >
        <input
          className="bb-add-refs"
          value={refs}
          placeholder={t('book.passagesPlaceholder')}
          aria-label={t('book.add.bible')}
          aria-invalid={invalid}
          onChange={(e) => {
            setRefs(e.target.value);
            setInvalid(false);
          }}
        />
        <button type="submit" className="bb-button" disabled={!refs.trim()}>
          <Plus size={14} aria-hidden /> {t('book.add.bible')}
        </button>
      </form>
      {invalid && <small className="error">{t('book.passagesInvalid')}</small>}
      <p className="muted small">{t('book.add.quoteHint')}</p>
    </div>
  );
}

function Blocks({ project, versions, onError }: { project: BookProject; versions: VersionInfo[]; onError: (e: unknown) => void }) {
  const t = useT();
  const uiLang = useSettings((s) => s.uiLang);
  const defaultVersion = useSettings((s) => s.defaultVersion);
  const blocks = useUserData(() => bookApi.blocks(project.id), ['books'], [project.id]);
  const list = blocks.data ?? [];
  const [order, setOrder] = useState<BookBlock[] | null>(null);
  const shown = order ?? list;
  const drag = useRef<number | null>(null);
  const [mark, setMark] = useState<{ index: number; after: boolean } | null>(null);
  const [announce, setAnnounce] = useState('');
  useEffect(() => setOrder(null), [blocks.data]);
  // A draft saved while its block unmounts (deleted here, by undo or elsewhere) is dropped.
  const present = useRef(new Set<number>());
  present.current = new Set(shown.map((b) => b.id));
  /** Rejects only when the block changed elsewhere (the row offers keep mine / take current). */
  const saveBlock = (id: number, data: BlockData, base: BlockData): Promise<unknown> => {
    if (!present.current.has(id)) return Promise.resolve();
    return bookApi.updateBlock(id, data, base).catch((e: unknown) => {
      if (String(e) === 'changed elsewhere') throw e;
      onError(e);
    });
  };

  const move = (from: number, to: number) => {
    if (from === to || to < 0 || to >= shown.length) return;
    const next = moveItem(shown, from, to);
    setOrder(next);
    setAnnounce(t('book.moved', { kind: t(`book.kind.${shown[from]!.data.kind}`), n: to + 1, count: shown.length }));
    bookApi.reorder(project.id, next.map((b) => b.id)).catch((e) => {
      setOrder(null);
      onError(e);
    });
  };

  return (
    <section className="bb-blocks" aria-label={t('book.blocks')}>
      {blocks.data && shown.length === 0 && <p className="muted bb-empty">{t('book.empty')}</p>}
      <ol className="bb-list">
        {shown.map((b, i) => (
          <BlockRow
            key={b.id}
            block={b}
            index={i}
            count={shown.length}
            versions={versions}
            dropMark={mark && mark.index === i && drag.current !== null ? (mark.after ? 'after' : 'before') : null}
            onSave={saveBlock}
            onMove={move}
            onRemove={(id) => {
              present.current.delete(id);
              void bookApi.removeBlock(id).catch(onError);
            }}
            onDragStart={(index) => {
              drag.current = index;
            }}
            onDragOver={(index, after) => setMark((m) => (m && m.index === index && m.after === after ? m : { index, after }))}
            onDrop={(index, after) => {
              const from = drag.current;
              drag.current = null;
              setMark(null);
              if (from !== null) move(from, dropIndex(from, index, after));
            }}
            onDragEnd={() => {
              drag.current = null;
              setMark(null);
            }}
          />
        ))}
      </ol>
      <p className="sr-only" aria-live="polite">
        {announce}
      </p>
      <AddBar projectId={project.id} count={shown.length} versions={defaultVersions(defaultVersion, uiLang)} onError={onError} />
    </section>
  );
}

function Preview({ project, onError }: { project: BookProject; onError: (e: unknown) => void }) {
  const t = useT();
  const [preview, setPreview] = useState<PdfPreview | null>(null);
  const [busy, setBusy] = useState(false);
  const [rendering, setRendering] = useState(false);
  const [status, setStatus] = useState<string | null>(null);
  const key = `${project.id}:${project.updatedAt}:${project.blockCount}`;
  /** This panel's place in Rust's preview queue (a book builder elsewhere never cancels it). */
  const slot = useId();
  // One preview at a time: a change during a run asks for one more run afterwards.
  const running = useRef(false);
  const again = useRef(false);
  const current = useRef(project.id);
  current.current = project.id;
  const render = useRef<() => void>(() => undefined);
  render.current = () => {
    if (running.current) {
      again.current = true;
      return;
    }
    running.current = true;
    setRendering(true);
    const id = current.current;
    bookApi
      .render(id, slot)
      .then((p) => p && id === current.current && setPreview(p))
      .catch((e) => id === current.current && onError(e))
      .finally(() => {
        running.current = false;
        setRendering(false);
        if (again.current) {
          again.current = false;
          render.current();
        }
      });
  };

  useEffect(() => {
    if (!inTauri() || project.blockCount === 0) {
      setPreview(null);
      return;
    }
    const timer = setTimeout(() => render.current(), PREVIEW_DELAY_MS);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `key` covers id, updatedAt and blockCount; `render` reads the latest project
  }, [key]);

  const urls = useSvgUrls(preview?.svgPages ?? []);
  const run = async (f: () => Promise<string | null>) => {
    setStatus(null);
    setBusy(true);
    try {
      const s = await f();
      if (s) setStatus(s);
    } catch (e) {
      const exists = /\[book-exists\]\s*(.*)$/.exec(String(e));
      onError(exists ? t('book.exists', { path: exists[1]!.trim() }) : e);
    } finally {
      setBusy(false);
    }
  };
  const savePdf = () =>
    run(async () => {
      const target = await api.pickSaveTarget('pdf', fileName(project.title, 'pdf'));
      if (!target) return null;
      const saved = await bookApi.savePdf(project.id, target.ticket);
      return t('book.savedPdf', { path: saved.path, pages: saved.pageCount });
    });
  const print = () =>
    run(async () => {
      await bookApi.openPdf(project.id);
      return t('book.opened');
    });
  const saveMd = () =>
    run(async () => {
      const target = await api.pickSaveTarget('md', fileName(project.title, 'md'));
      if (!target) return null;
      return t('book.savedMd', { path: await bookApi.saveMarkdown(project.id, target.ticket) });
    });
  const toLibrary = () =>
    run(async () => {
      const path = await bookApi.libraryFile(project.id);
      await addPersonalBook(path, { title: project.title, author: project.author, lang: project.lang });
      return t('book.toLibraryDone');
    });
  const empty = project.blockCount === 0;

  return (
    <div className="bb-preview" aria-label={t('book.preview')} aria-busy={busy || rendering}>
      <div className="bb-preview-bar">
        <span>{preview ? t('book.pages', { n: preview.pageCount }) : t('book.preview')}</span>
        {rendering && <span className="muted">{t('book.rendering')}</span>}
      </div>
      <div className="bb-actions">
        <button type="button" className="bb-primary" disabled={empty || busy} onClick={() => void savePdf()}>
          <FileDown size={15} aria-hidden /> {t('book.savePdf')}
        </button>
        <button type="button" className="bb-secondary" disabled={empty || busy} onClick={() => void print()}>
          <Printer size={15} aria-hidden /> {t('book.print')}
        </button>
        <button type="button" className="bb-secondary" disabled={empty || busy} title={t('book.mdInfo')} onClick={() => void saveMd()}>
          <FileText size={15} aria-hidden /> {t('book.saveMd')}
        </button>
        <button type="button" className="bb-secondary" disabled={empty || busy} onClick={() => void toLibrary()}>
          <LibraryBig size={15} aria-hidden /> {t('book.toLibrary')}
        </button>
      </div>
      {status && <p className="bb-status">{status}</p>}
      {empty && <p className="muted bb-hint">{t('book.noBlocks')}</p>}
      <div className={`bb-pages${rendering ? ' stale' : ''}`}>
        {!empty &&
          urls.map((u, i) => <img key={u} src={u} className={`bb-page size-${project.pageSize}`} alt={t('book.page', { n: i + 1 })} draggable={false} />)}
        {!empty && preview && preview.pageCount > preview.svgPages.length && (
          <p className="muted bb-hint">{t('book.morePages', { shown: preview.svgPages.length, n: preview.pageCount })}</p>
        )}
      </div>
    </div>
  );
}

export function BookBuilderPanel(props: PanelProps) {
  const t = useT();
  const uiLang = useSettings((s) => s.uiLang);
  const projects = useUserData(() => bookApi.projects(), ['books'], []);
  const [versions, setVersions] = useState<VersionInfo[]>([]);
  const paramId = typeof props.params.projectId === 'number' ? props.params.projectId : null;
  const [selected, setSelected] = useState<number | null>(paramId);
  const [newTitle, setNewTitle] = useState('');
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const onError = (e: unknown) => setError(errorText(e, t));

  useEffect(() => {
    api.listVersions().then(setVersions).catch(onError);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- load once on mount; `onError` only sets the message
  }, []);
  // "Add to Book…" elsewhere opens the panel at that book.
  useEffect(() => {
    if (paramId !== null) setSelected(paramId);
  }, [paramId, props.params.nav]);

  const list = projects.data ?? [];
  const project = list.find((p) => p.id === selected) ?? list[0] ?? null;

  const choose = (id: number) => {
    setSelected(id);
    setConfirmDelete(false);
    setError(null);
    props.api.updateParameters({ ...props.params, projectId: id });
  };

  const create = async () => {
    try {
      const p = await bookApi.create(defaultSettings(newTitle.trim() || t('book.defaultTitle'), uiLang));
      setNewTitle('');
      choose(p.id);
    } catch (e) {
      onError(e);
    }
  };

  return (
    <div className="panel bookbuilder">
      <PanelHeader props={props}>
        <BookPlus size={15} aria-hidden />
        <span className="panel-title">{t('panel.bookbuilder')}</span>
      </PanelHeader>
      <div className="bb-body">
        <aside className="bb-side" aria-label={t('book.books')}>
          <p className="muted small bb-intro">{t('book.intro')}</p>
          <form
            className="bb-create"
            onSubmit={(e) => {
              e.preventDefault();
              void create();
            }}
          >
            <input value={newTitle} placeholder={t('book.newTitle')} aria-label={t('book.newTitle')} onChange={(e) => setNewTitle(e.target.value)} />
            <button type="submit" className="bb-icon" title={t('book.new')} aria-label={t('book.new')}>
              <Plus size={16} />
            </button>
          </form>
          {projects.data && list.length === 0 && <p className="muted small">{t('book.none')}</p>}
          <ul className="bb-books">
            {list.map((p) => (
              <li key={p.id}>
                <button type="button" className={`bb-book${project?.id === p.id ? ' active' : ''}`} aria-current={project?.id === p.id} onClick={() => choose(p.id)}>
                  <span className="bb-book-title">{p.title}</span>
                  <span className="muted small">{t('book.blocksCount', { n: p.blockCount })}</span>
                </button>
              </li>
            ))}
          </ul>
        </aside>
        {project ? (
          <>
            <main className="bb-main">
              <div className="bb-head">
                <h2 className="bb-title">{project.title}</h2>
                {inTauri() && project.blockCount > 0 && (
                  <button type="button" className="bb-icon" title={t('live.send.toLive')} aria-label={t('live.send.toLive')} onClick={() => void import('../../live/content/sendDocs').then((m) => m.bookToLive(project.id, project.title)).catch(onError)}>
                    <Radio size={15} />
                  </button>
                )}
                {confirmDelete ? (
                  <button type="button" className="bb-danger" autoFocus onBlur={() => setConfirmDelete(false)} onClick={() => void bookApi.remove(project.id).catch(onError)}>
                    {t('book.deleteConfirm')}
                  </button>
                ) : (
                  <button type="button" className="bb-icon" title={t('book.delete')} aria-label={t('book.delete')} onClick={() => setConfirmDelete(true)}>
                    <Trash2 size={15} />
                  </button>
                )}
              </div>
              {error && (
                <p className="error bb-error" role="alert">
                  {error}
                </p>
              )}
              <Settings key={project.id} project={project} onError={onError} />
              <Blocks project={project} versions={versions} onError={onError} />
            </main>
            <Preview project={project} onError={onError} />
          </>
        ) : (
          <main className="bb-main bb-placeholder">
            <p className="muted">{t('book.none')}</p>
          </main>
        )}
      </div>
    </div>
  );
}
