/**
 * "My books" (F13, Logos "Persönliche Bücher" — but easy to find): the shelf of the user's own
 * books. Adding is one step — drop files anywhere on the window, pick a file, or paste the
 * clipboard (⌘⇧V here; HTML of a copied page or plain text) — and the bibliographic data can be
 * edited afterwards; the three-step form like Logos (information → file → compile) stays optional.
 * Details of a book (open, update from the changed file, other file, delete), sorting and a type
 * filter, and a search over titles and the text of all books. Every change is one undo entry (⌘Z).
 */
import './mybooks.css';
import './texts';
import './palette';
import '../modules/modules.css';
import { useCallback, useEffect, useEffectEvent, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { BookMarked, ClipboardPaste, FilePlus2, FileText, Plus, RefreshCw, Search, Trash2 } from 'lucide-react';
import { formatKeys, matchesKeys } from '../../app/actions';
import { useT } from '../../app/i18n';
import { useSettings } from '../../app/store';
import { undoEntry } from '../../app/undo';
import { openPanel } from '../../app/workspaceApi';
import { inTauri } from '../../ipc/api';
import { BOOK_FORMATS_LABEL, BOOK_TYPES, booksApi, type BookMeta, type PersonalBook } from '../../ipc/books';
import { moduleErrorCode, modulesApi, type EntryHit, type ImportProgress } from '../../ipc/modules';
import { PanelHeader } from '../PanelHeader';
import type { PanelProps } from '../registry';
import { useModuleError } from '../modules/moduleError';
import { baseName, emptyMeta, filterShelf, langOptions, metaChanged, metaOf, SHELF_SORTS, shelfErrorKey, sortShelf, type ShelfSort } from './model';
import { useShelf } from './useShelf';
import { useShelfRequests, withChosenFile } from './requests';

/** New book from the clipboard while the shelf has the focus. */
const PASTE_KEYS = 'mod+shift+v';

/** Opens a book in the book reader (optionally at a section). */
export function openBook(id: number, sectionId?: number): void {
  openPanel('book', { moduleId: id, sectionId, nav: Date.now() }, { reuse: true });
}

type Mode = { kind: 'none' } | { kind: 'new' } | { kind: 'book'; id: number };


/** Module error texts, with the shelf's own wording where the module manager's would mislead. */
function useShelfError(): (e: unknown) => string {
  const t = useT();
  const explain = useModuleError();
  return (e) => {
    const key = shelfErrorKey(e);
    return key ? t(key) : explain(e);
  };
}

export function MyBooksPanel(props: PanelProps) {
  const t = useT();
  const { books, loaded } = useShelf();
  const [mode, setMode] = useState<Mode>({ kind: 'none' });
  const [query, setQuery] = useState('');
  const [hits, setHits] = useState<EntryHit[] | null>(null);
  const [deleted, setDeleted] = useState<{ title: string; entry: number | null } | null>(null);
  const [sort, setSort] = useState<ShelfSort>('new');
  const [typeFilter, setTypeFilter] = useState('');
  const [job, setJob] = useState<{ done: number; total: number } | null>(null);
  const [jobErrors, setJobErrors] = useState<string[]>([]);
  const explain = useShelfError();
  const select = props.params.select as number | undefined;
  const create = props.params.create as number | undefined;
  /** Files Rust no longer knows as chosen or dropped (see `addFiles`): the user can choose them again. */
  const [repick, setRepick] = useState<string[]>([]);

  /** One step: each file becomes a book with what it declares; the data can be edited afterwards. */
  const addFiles = async (paths: string[]) => {
    if (paths.length === 0) return;
    const errors: string[] = [];
    const done: { last: number | null } = { last: null };
    /** Compiles one file; false when Rust does not know it as chosen or dropped (`[module:pick]`). */
    const one = async (path: string, i: number, total: number): Promise<boolean> => {
      setJob({ done: i, total });
      try {
        const info = await booksApi.create(path, emptyMeta());
        done.last = info.id;
        if (info.stats.truncated > 0) errors.push(`${info.title}: ${t('books.truncated')}`);
      } catch (e) {
        if (moduleErrorCode(e) === 'pick') return false;
        errors.push(`${baseName(path)}: ${explain(e)}`);
      }
      return true;
    };
    const again: string[] = [];
    for (let i = 0; i < paths.length; i++) {
      if (!(await one(paths[i]!, i, paths.length))) again.push(paths[i]!);
    }
    // Rust reads only files chosen in its dialog or dropped onto the window in this run (ADR 0009).
    // A file it does not know is never a dead end: the dialog opens at it, one click adds it.
    let left: string[] = [];
    if (again.length > 0) {
      setJob(null);
      const chosen = (await (again.length === 1 ? booksApi.pickFile(again[0]).then((p) => (p ? [p] : null)) : booksApi.pickFiles(again[0])).catch(() => null)) ?? [];
      for (let i = 0; i < chosen.length; i++) {
        if (!(await one(chosen[i]!, i, chosen.length))) errors.push(`${baseName(chosen[i]!)}: ${t('modules.err.pick')}`);
      }
      // The same name may come back in another Unicode form or case (ADR 0009).
      const same = (p: string) => baseName(p).normalize('NFC').toLowerCase();
      const names = new Set(chosen.map(same));
      left = again.filter((p) => !names.has(same(p)));
      for (const p of left) errors.push(`${baseName(p)}: ${t('books.notAdded')}`);
    }
    setRepick(left);
    setJob(null);
    setJobErrors(errors);
    if (done.last != null) {
      setMode({ kind: 'book', id: done.last });
      if (paths.length === 1) openBook(done.last);
    }
  };
  /** "Add file …": one or several documents from Rust's dialog, each becomes a book. */
  const pickAndAdd = async () => {
    const paths = await booksApi.pickFiles().catch(() => null);
    if (paths && paths.length > 0) await addFiles(paths);
  };
  const pasteBook = async () => {
    setJob({ done: 0, total: 1 });
    setJobErrors([]);
    try {
      const info = await booksApi.fromClipboard(t('books.pasteTitle', { date: new Date().toLocaleDateString() }));
      if (info.stats.truncated > 0) setJobErrors([`${info.title}: ${t('books.truncated')}`]);
      setMode({ kind: 'book', id: info.id });
      openBook(info.id);
    } catch (e) {
      setJobErrors([explain(e)]);
    } finally {
      setJob(null);
    }
  };
  // Requests from outside (files dropped onto the window, menu, library), each taken once from
  // this window's queue (never from the saved panel parameters) and handled one after another.
  const seq = useShelfRequests((s) => s.seq);
  // Up to 0.3.1 such requests stayed in the saved parameters (with the paths of dropped files) and
  // ran again at every start; remove them from sessions saved by those versions.
  useEffect(() => {
    if (['drop', 'add', 'paste', 'nav'].some((k) => k in props.params)) props.api.updateParameters({ drop: undefined, add: undefined, paste: undefined, nav: undefined });
  }, []); // eslint-disable-line react-hooks/exhaustive-deps -- one-time cleanup of legacy parameters at mount
  const chain = useRef<Promise<unknown>>(Promise.resolve());
  const takeRequests = useEffectEvent(() => {
    for (const r of useShelfRequests.getState().take()) {
      const run = r.kind === 'files' ? () => addFiles(r.paths) : r.kind === 'pick' ? pickAndAdd : pasteBook;
      chain.current = chain.current.then(run, run);
    }
  });
  useEffect(() => takeRequests(), [seq]);
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (matchesKeys(PASTE_KEYS, e) && !job) {
      e.preventDefault();
      void pasteBook();
    }
  };

  useEffect(() => {
    if (select != null) setMode({ kind: 'book', id: select });
  }, [select]);
  useEffect(() => {
    if (create != null) setMode({ kind: 'new' });
  }, [create]);
  // A vanished book (deleted, undone) falls back to the list.
  useEffect(() => {
    if (!loaded) return;
    if (mode.kind === 'book' && !books.some((b) => b.id === mode.id)) setMode({ kind: 'none' });
  }, [loaded, books, mode]);

  const typeLabel = useCallback((k: string) => t(`books.type.${k}`), [t]);
  const shown = useMemo(() => sortShelf(filterShelf(books, query, typeLabel), sort, typeFilter, typeLabel), [books, query, sort, typeFilter, typeLabel]);
  const typesInUse = useMemo(() => BOOK_TYPES.filter((k) => books.some((b) => b.bookType === k)), [books]);

  useEffect(() => {
    const q = query.trim();
    if (q.length < 2 || !inTauri()) {
      setHits(null);
      return;
    }
    let live = true;
    const timer = setTimeout(() => {
      modulesApi
        .search(q, { kinds: ['book'], limit: 40 })
        .then((h) => live && setHits(h))
        .catch(() => live && setHits([]));
    }, 200);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [query]);

  const current = mode.kind === 'book' ? (books.find((b) => b.id === mode.id) ?? null) : null;

  return (
    <div className="panel mybooks" onKeyDown={onKeyDown}>
      <PanelHeader props={props}>
        <span className="panel-title">{t('panel.mybooks')}</span>
        {books.length > 0 && <span className="bk-count">{books.length === 1 ? t('books.count1') : t('books.count', { n: books.length })}</span>}
        <span className="bk-head-actions">
          <button type="button" className="mm-btn primary" disabled={job != null} onClick={() => void pickAndAdd()} title={t('books.addFileHint')}>
            <FilePlus2 size={14} aria-hidden /> {t('books.addFile')}
          </button>
          <button type="button" className="mm-btn" disabled={job != null} onClick={() => void pasteBook()} title={`${t('books.paste')} (${formatKeys(PASTE_KEYS)}) – ${t('books.pasteNote')}`}>
            <ClipboardPaste size={14} aria-hidden /> {t('books.pasteShort')}
          </button>
        </span>
      </PanelHeader>
      {(job || jobErrors.length > 0) && (
        <div className={`bk-job${jobErrors.length > 0 ? ' err' : ''}`} role="status">
          {job ? (
            <span>{job.total > 1 ? t('books.adding', { n: job.done + 1, total: job.total }) : t('books.addingOne')}</span>
          ) : (
            <>
              <ul>
                {jobErrors.map((e) => (
                  <li key={e}>{e}</li>
                ))}
              </ul>
              {repick.length > 0 && (
                <button
                  type="button"
                  className="mm-btn primary"
                  onClick={() => {
                    const files = repick;
                    setRepick([]);
                    setJobErrors([]);
                    void (files.length === 1 ? booksApi.pickFile(files[0]).then((p) => (p ? [p] : null)) : booksApi.pickFiles(files[0]))
                      .catch(() => null)
                      .then((chosen) => addFiles(chosen ?? []));
                  }}
                >
                  <FilePlus2 size={14} aria-hidden /> {t('books.chooseAgain')}
                </button>
              )}
              <button
                type="button"
                className="mm-btn"
                onClick={() => {
                  setJobErrors([]);
                  setRepick([]);
                }}
              >
                {t('books.dismiss')}
              </button>
            </>
          )}
        </div>
      )}
      <div className="bk-wrap">
        <nav className="bk-shelf" aria-label={t('books.shelf')}>
          <label className="bk-filter">
            <Search size={14} aria-hidden />
            <input type="search" value={query} placeholder={t('books.filter')} spellCheck={false} onChange={(e) => setQuery(e.target.value)} aria-label={t('books.filter')} />
          </label>
          {books.length > 1 && (
            <div className="bk-order">
              <label>
                <span>{t('books.sort')}</span>
                <select value={sort} onChange={(e) => setSort(e.target.value as ShelfSort)}>
                  {SHELF_SORTS.map((k) => (
                    <option key={k} value={k}>
                      {t(`books.sort.${k}`)}
                    </option>
                  ))}
                </select>
              </label>
              {typesInUse.length > 0 && (
                <label>
                  <span>{t('books.field.type')}</span>
                  <select value={typeFilter} onChange={(e) => setTypeFilter(e.target.value)}>
                    <option value="">{t('books.allTypes')}</option>
                    {typesInUse.map((k) => (
                      <option key={k} value={k}>
                        {typeLabel(k)}
                      </option>
                    ))}
                  </select>
                </label>
              )}
            </div>
          )}
          {loaded && books.length === 0 && <p className="bk-muted">{t('books.empty')}</p>}
          <ul className="bk-list">
            {shown.map((b) => (
              <li key={b.id}>
                <button
                  type="button"
                  className={`bk-item${current?.id === b.id ? ' on' : ''}`}
                  aria-current={current?.id === b.id ? 'true' : undefined}
                  onClick={() => setMode({ kind: 'book', id: b.id })}
                  onDoubleClick={() => openBook(b.id)}
                >
                  <span className="bk-spine" data-type={b.bookType || 'none'} aria-hidden />
                  <span className="bk-item-text">
                    <span className="bk-item-title" lang={b.lang || undefined}>
                      {b.title}
                    </span>
                    <span className="bk-item-sub">
                      {[b.author, b.bookType ? typeLabel(b.bookType) : ''].filter(Boolean).join(' · ') || b.format.toUpperCase()}
                    </span>
                  </span>
                  {b.sourceState === 'changed' && <span className="bk-dot" title={t('books.state.changed')} aria-label={t('books.state.changed')} />}
                </button>
              </li>
            ))}
          </ul>
          {hits && (
            <section className="bk-hits" aria-label={t('books.textHits')}>
              <h3>{t('books.textHits')}</h3>
              {hits.length === 0 ? (
                <p className="bk-muted">{t('books.noHits')}</p>
              ) : (
                hits.map((h) => (
                  <button key={`${h.module.id}-${h.id}`} type="button" className="bk-hit" onClick={() => openBook(h.module.id, h.id)}>
                    <span className="bk-hit-book">
                      {h.module.title} · {h.title}
                    </span>
                    <span className="bk-hit-snippet">{h.snippet}</span>
                  </button>
                ))
              )}
            </section>
          )}
        </nav>
        <section className="bk-detail">
          {deleted && (
            <div className="bk-notice" role="status">
              <span>{t('books.deleted', { title: deleted.title })}</span>
              <button
                type="button"
                className="mm-btn"
                onClick={() => {
                  setDeleted(null);
                  // Exactly this delete, not whatever ⌘Z would undo now.
                  void undoEntry(deleted.entry);
                }}
              >
                {t('books.undo')}
              </button>
            </div>
          )}
          {mode.kind === 'new' ? (
            <NewBook
              onDone={(id) => setMode({ kind: 'book', id })}
              onCancel={() => setMode({ kind: 'none' })}
            />
          ) : current ? (
            <BookDetail
              key={current.id}
              book={current}
              onDeleted={(title, entry) => {
                setDeleted({ title, entry });
                setMode({ kind: 'none' });
              }}
            />
          ) : (
            <div className="bk-intro">
              <BookMarked size={28} aria-hidden />
              <p>{t('books.intro')}</p>
              <p className="bk-muted">{t('books.dropHint', { keys: formatKeys(PASTE_KEYS) })}</p>
              <p className="bk-muted">{t('books.pasteNote')}</p>
              <div className="mm-actions">
                <button type="button" className="mm-btn primary" disabled={job != null} onClick={() => void pickAndAdd()}>
                  <FilePlus2 size={14} aria-hidden /> {t('books.addFile')}
                </button>
                <button type="button" className="mm-btn" disabled={job != null} onClick={() => void pasteBook()}>
                  <ClipboardPaste size={14} aria-hidden /> {t('books.paste')}
                </button>
                <button type="button" className="mm-btn" onClick={() => setMode({ kind: 'new' })}>
                  <Plus size={14} aria-hidden /> {t('books.withDetails')}
                </button>
              </div>
              <p className="bk-formats">{BOOK_FORMATS_LABEL}</p>
            </div>
          )}
        </section>
      </div>
    </div>
  );
}

/** Import progress of the running compile (module import events). */
function useCompileProgress(busy: boolean): ImportProgress | null {
  const [p, setP] = useState<ImportProgress | null>(null);
  useEffect(() => {
    if (!busy || !inTauri()) {
      setP(null);
      return;
    }
    let off: (() => void) | null = null;
    let live = true;
    modulesApi
      .onProgress((x) => live && x.token.startsWith('book-') && setP(x))
      .then((f) => {
        if (live) off = f;
        else f();
      })
      .catch(() => undefined);
    return () => {
      live = false;
      off?.();
    };
  }, [busy]);
  return p;
}

function Progress({ busy }: { busy: boolean }) {
  const t = useT();
  const p = useCompileProgress(busy);
  if (!busy) return null;
  return (
    <div className="mm-progress" role="status">
      <div className="mm-progress-text">
        <span>{t('books.working')}</span>
        <span>{p ? `${p.percent} %` : ''}</span>
      </div>
      <div className="mm-bar">
        <span style={{ width: `${p?.percent ?? 4}%` }} />
      </div>
    </div>
  );
}

/** Title, author, copyright, type, language (and description) of a book. */
function MetaFields({ meta, set, placeholders }: { meta: BookMeta; set: (m: BookMeta) => void; placeholders?: boolean }) {
  const t = useT();
  const auto = placeholders ? t('books.field.auto') : undefined;
  const field = (k: 'title' | 'author' | 'license', label: string) => (
    <label className={`bk-field ${k}`}>
      <span>{label}</span>
      <input value={meta[k]} placeholder={auto} spellCheck={false} onChange={(e) => set({ ...meta, [k]: e.target.value })} />
    </label>
  );
  return (
    <div className="bk-fields">
      {field('title', t('books.field.title'))}
      {field('author', t('books.field.author'))}
      {field('license', t('books.field.license'))}
      <label className="bk-field">
        <span>{t('books.field.type')}</span>
        <select value={meta.bookType} onChange={(e) => set({ ...meta, bookType: e.target.value as BookMeta['bookType'] })}>
          <option value="">–</option>
          {BOOK_TYPES.map((k) => (
            <option key={k} value={k}>
              {t(`books.type.${k}`)}
            </option>
          ))}
        </select>
      </label>
      <label className="bk-field">
        <span>{t('books.field.lang')}</span>
        <select value={meta.lang} onChange={(e) => set({ ...meta, lang: e.target.value })}>
          <option value="">{placeholders ? t('books.field.auto') : '–'}</option>
          {langOptions(meta.lang).map((l) => {
            const key = `books.lang.${l}`;
            const label = t(key);
            return (
              <option key={l} value={l}>
                {label === key ? l : label}
              </option>
            );
          })}
        </select>
      </label>
      <label className="bk-field description">
        <span>{t('books.field.description')}</span>
        <textarea value={meta.description} rows={2} onChange={(e) => set({ ...meta, description: e.target.value })} />
      </label>
    </div>
  );
}

function NewBook({ onDone, onCancel }: { onDone: (id: number) => void; onCancel?: () => void }) {
  const t = useT();
  const explain = useShelfError();
  const [meta, setMeta] = useState<BookMeta>(emptyMeta());
  const [path, setPath] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const pick = async () => {
    const p = await booksApi.pickFile().catch(() => null);
    if (p) {
      setPath(p);
      setError(null);
    }
  };
  const compile = async () => {
    if (!path) return;
    setBusy(true);
    setError(null);
    try {
      const info = await withChosenFile(path, (p) => booksApi.create(p, meta));
      if (info) {
        onDone(info.id);
        openBook(info.id);
      }
    } catch (e) {
      setError(explain(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="bk-form">
      <h2 className="bk-h">{t('books.new')}</h2>
      <p className="bk-lead">{t('books.intro')}</p>
      <ol className="bk-steps">
        <li>
          <h3>
            <span className="bk-n">1</span> {t('books.step.info')}
          </h3>
          <MetaFields meta={meta} set={setMeta} placeholders />
        </li>
        <li>
          <h3>
            <span className="bk-n">2</span> {t('books.step.file')}
          </h3>
          <div className="bk-file">
            <button type="button" className="mm-btn" onClick={() => void pick()} disabled={busy}>
              <FileText size={14} aria-hidden /> {t('books.pick')}
            </button>
            <span className={path ? 'bk-file-name' : 'bk-muted'}>{path ? baseName(path) : t('books.noFile')}</span>
          </div>
          <p className="bk-formats">{BOOK_FORMATS_LABEL}</p>
        </li>
        <li>
          <h3>
            <span className="bk-n">3</span> {t('books.step.compile')}
          </h3>
          <div className="mm-actions">
            <button type="button" className="mm-btn primary" disabled={!path || busy} onClick={() => void compile()}>
              {t('books.create')}
            </button>
            {onCancel && (
              <button type="button" className="mm-btn" disabled={busy} onClick={onCancel}>
                {t('books.cancel')}
              </button>
            )}
          </div>
          <Progress busy={busy} />
          {error && <p className="mm-error">{error}</p>}
        </li>
      </ol>
    </div>
  );
}

function BookDetail({ book, onDeleted }: { book: PersonalBook; onDeleted: (title: string, entry: number | null) => void }) {
  const t = useT();
  const explain = useShelfError();
  const lang = useSettings((s) => s.uiLang);
  const [meta, setMeta] = useState<BookMeta>(() => metaOf(book));
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const saved = metaOf(book);
  // Undo/redo or another window changed the data: show it unless the user is editing.
  useEffect(() => {
    setMeta((m) => (metaChanged(m, saved) ? m : saved));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- runs on the field values; `saved` is a new object every render
  }, [book.title, book.author, book.license, book.lang, book.description, book.bookType]);

  const run = async (f: () => Promise<unknown>, done?: string) => {
    setBusy(true);
    setError(null);
    setNote(null);
    try {
      await f();
      if (done) setNote(done);
    } catch (e) {
      setError(explain(e));
    } finally {
      setBusy(false);
    }
  };
  const updateFrom = async (other: boolean) => {
    const path = other ? await booksApi.pickFile().catch(() => null) : null;
    if (other && !path) return;
    await run(() => (path ? withChosenFile(path, (p) => booksApi.update(book.id, p)) : booksApi.update(book.id, null)), t('books.updated'));
  };
  const compiled = new Intl.DateTimeFormat(lang, { dateStyle: 'long', timeStyle: 'short' }).format(new Date(book.importedAt));
  const refs = book.stats.refs ?? 0;

  return (
    <div className="bk-form">
      <header className="bk-head">
        <span className="bk-cover" data-type={book.bookType || 'none'} aria-hidden>
          <BookMarked size={22} />
        </span>
        <div className="bk-head-text">
          <h2 className="bk-h" lang={book.lang || undefined}>
            {book.title}
          </h2>
          {book.author && <div className="bk-author">{book.author}</div>}
          <div className="bk-facts">
            <span>{t('books.compiled', { date: compiled })}</span>
            <span>{book.stats.pages > 0 ? t('modules.stat.pages', { n: book.stats.pages }) : t('books.sections', { n: book.stats.entries })}</span>
            <span>{refs === 1 ? t('books.refs1') : t('books.refs', { n: refs.toLocaleString(lang) })}</span>
          </div>
          {book.stats.truncated > 0 && (
            <p className="bk-warn" role="status">
              {t('books.truncated')}
            </p>
          )}
        </div>
      </header>
      <div className="mm-actions">
        <button type="button" className="mm-btn primary" onClick={() => openBook(book.id)}>
          <BookMarked size={14} aria-hidden /> {t('books.open')}
        </button>
        <button
          type="button"
          className="mm-btn"
          disabled={busy || book.sourceState === 'unknown' || book.sourceState === 'missing'}
          title={t('books.update.hint')}
          onClick={() => void updateFrom(false)}
        >
          <RefreshCw size={14} aria-hidden /> {t('books.update')}
        </button>
        <button type="button" className="mm-btn" disabled={busy} onClick={() => void updateFrom(true)}>
          <FileText size={14} aria-hidden /> {t('books.otherFile')}
        </button>
        <button
          type="button"
          className="mm-btn danger"
          disabled={busy}
          onClick={() =>
            void run(async () => {
              const entry = await booksApi.remove(book.id);
              onDeleted(book.title, entry);
            })
          }
        >
          <Trash2 size={14} aria-hidden /> {t('books.delete')}
        </button>
      </div>
      <Progress busy={busy} />
      {error && <p className="mm-error">{error}</p>}
      {note && !error && (
        <p className="bk-note" role="status">
          {note}
        </p>
      )}
      <div className="bk-source">
        <span className="bk-label">{t('books.source')}</span>
        <span>{book.sourceState === 'unknown' ? t('books.source.unknown') : book.sourceFile}</span>
        {book.sourceState === 'changed' && <span className="bk-badge">{t('books.state.changed')}</span>}
        {book.sourceState === 'missing' && <span className="bk-badge warn">{t('books.state.missing')}</span>}
        <span className="mm-format">{book.format.toUpperCase()}</span>
      </div>
      <h3 className="bk-sub">{t('books.step.info')}</h3>
      <MetaFields meta={meta} set={setMeta} />
      <div className="mm-actions">
        <button type="button" className="mm-btn" disabled={busy || !meta.title.trim() || !metaChanged(meta, saved)} onClick={() => void run(() => booksApi.setMeta(book.id, meta), t('books.saved'))}>
          {t('books.save')}
        </button>
      </div>
    </div>
  );
}
