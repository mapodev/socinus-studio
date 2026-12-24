/**
 * Personal book reader (DOCX, ODT, Markdown, text, HTML, PDF, EPUB): table of contents, one section at a time,
 * full-text search inside the book, internal links, and verse references in the text that move
 * the link group to the passage.
 */
import './modules.css';
import './texts';
import { useEffect, useEffectEvent, useMemo, useRef, useState, type MouseEvent } from 'react';
import { ChevronLeft, ChevronRight, Info } from 'lucide-react';
import { useT } from '../../app/i18n';
import { useSettings } from '../../app/store';
import { openPanel } from '../../app/workspaceApi';
import '../mybooks/texts';
import { modulesApi, parseRich, type BookSection, type EntryHit, type ModuleInfo, type TocEntry } from '../../ipc/modules';
import { PanelHeader, usePanelGroup } from '../PanelHeader';
import type { PanelProps } from '../registry';
import { RichText } from './RichText';
import { MeasuredList } from '../../app/virtual/MeasuredList';
import { opensWithTitle } from './rich';
import { useModuleImport } from './importStore';
import { useModuleError } from './moduleError';
import { FIND_ROOT } from '../../app/find/registry';
import { popupMenu } from '../../app/contextmenu/open';
import { inTauri } from '../../ipc/api';
import '../../live/content/sendTexts';

export function BookPanel(props: PanelProps) {
  const t = useT();
  const explain = useModuleError();
  const [group] = usePanelGroup(props);
  const uiLang = useSettings((s) => s.uiLang);
  const revision = useModuleImport((s) => s.revision);
  const moduleId = (props.params.moduleId as number | undefined) ?? null;
  const [books, setBooks] = useState<ModuleInfo[]>([]);
  const [toc, setToc] = useState<TocEntry[]>([]);
  const [section, setSection] = useState<BookSection | null>(null);
  const [pendingAnchor, setPendingAnchor] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [hits, setHits] = useState<EntryHit[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const main = useRef<HTMLDivElement>(null);

  useEffect(() => {
    modulesApi
      .list()
      .then((l) => setBooks(l.filter((m) => m.kind === 'book' && m.enabled)))
      .catch(() => setBooks([]));
  }, [revision]);

  const book = books.find((b) => b.id === moduleId) ?? null;

  /** The newest section request: an older answer that arrives later (quick clicks, another book) is dropped. */
  const sectionRequest = useRef(0);
  const show = (sectionId: number | null, anchor: string | null) => {
    if (moduleId == null) return;
    const request = ++sectionRequest.current;
    modulesApi
      .bookSection(moduleId, sectionId, sectionId == null ? anchor : null)
      .then((s) => {
        if (request !== sectionRequest.current) return;
        setSection(s);
        // TOC anchors are element ids; link anchors are `doc#id`.
        setPendingAnchor(anchor == null ? null : anchor.includes('#') ? anchor.split('#').pop()! : sectionId != null ? anchor : null);
        setError(null);
        if (!anchor) main.current?.scrollTo({ top: 0 });
      })
      .catch((e) => request === sectionRequest.current && setError(explain(e)));
  };

  // Non-reactive parts of the effects below: the section to open is read when the book or the
  // navigation request changes, not whenever the params change.
  const explainNow = useEffectEvent((e: unknown) => explain(e));
  const showInitial = useEffectEvent(() => show((props.params.sectionId as number | undefined) ?? null, null));

  useEffect(() => {
    if (moduleId == null) return;
    setSection(null);
    setHits(null);
    setQuery('');
    let live = true;
    modulesApi
      .bookToc(moduleId)
      .then((toc) => {
        if (!live) return;
        setToc(toc);
        setError(null);
      })
      .catch((e) => live && setError(explainNow(e)));
    showInitial();
    return () => {
      live = false;
    };
  }, [moduleId, props.params.nav]);

  // Scroll to an anchor (TOC entry or internal link) once the section is rendered.
  useEffect(() => {
    if (!pendingAnchor || !main.current) return;
    const el = main.current.querySelector(`[data-anchor="${CSS.escape(pendingAnchor)}"]`);
    if (el) {
      el.scrollIntoView({ block: 'start' });
      el.classList.add('flash');
      setTimeout(() => el.classList.remove('flash'), 1400);
    }
    setPendingAnchor(null);
  }, [section, pendingAnchor]);

  useEffect(() => {
    const q = query.trim();
    if (!q || moduleId == null) {
      setHits(null);
      return;
    }
    let live = true;
    const timer = setTimeout(() => {
      modulesApi
        .search(q, { id: moduleId, limit: 80 })
        .then((h) => live && setHits(h))
        .catch((e) => live && setError(explainNow(e)));
    }, 180);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [query, moduleId]);

  /** Internal link `doc#frag`: scroll if the target is on screen, else load its section. */
  const onAnchor = (a: string) => {
    const frag = a.includes('#') ? a.split('#').pop()! : null;
    if (frag && main.current?.querySelector(`[data-anchor="${CSS.escape(frag)}"]`)) {
      setPendingAnchor(frag);
      return;
    }
    show(null, a);
  };

  const lang = book?.lang || uiLang;

  /**
   * The selection's menu (owner decision O10, livestream package S4): copy, and a passage of the
   * book on air or into the Live Studio's run sheet as a text card with title and author.
   */
  const onContextMenu = (e: MouseEvent) => {
    // Only a selection wholly inside this book's text (not one dragged on into another panel).
    const sel = window.getSelection();
    const range = sel && sel.rangeCount > 0 ? sel.getRangeAt(0) : null;
    if (!book || !range || !main.current?.contains(range.commonAncestorContainer)) return;
    const text = range.toString().trim();
    if (!text) return;
    e.preventDefault();
    const passage = { title: book.title || book.sourceName, author: book.author || null, text };
    const send = (verb: 'show' | 'queue') => () => import('../../live/content/sendDocs').then((m) => m.passageToLive(passage, verb)).catch((err: unknown) => setError(explain(err)));
    void popupMenu(
      [
        { type: 'item', id: 'copy', label: t('live.send.copy'), enabled: true, run: () => navigator.clipboard.writeText(text).catch(() => undefined) },
        { type: 'separator' },
        { type: 'item', id: 'live.show', label: t('live.send.showPassage'), enabled: inTauri(), run: send('show') },
        { type: 'item', id: 'live.queue', label: t('live.send.queuePassage'), enabled: inTauri(), run: send('queue') },
      ],
      (n) => void n.run?.(),
      { x: e.clientX, y: e.clientY },
    );
  };
  // A section that opens with its heading shows that heading (with its links) as the title.
  const blocks = useMemo(() => (section ? parseRich(section.body) : []), [section]);
  const head = section && opensWithTitle(blocks, section.title) ? blocks.slice(0, 1) : null;
  const rest = head ? blocks.slice(1) : blocks;

  return (
    <div className="panel book">
      <PanelHeader props={props}>
        <span className="panel-title">{t('panel.book')}</span>
        <select
          className="rd-version"
          value={moduleId ?? ''}
          onChange={(e) => props.api.updateParameters({ ...props.params, moduleId: e.target.value ? Number(e.target.value) : null, nav: Date.now() })}
          aria-label={t('book.mine')}
          title={books.find((b) => b.id === moduleId)?.title ?? t('book.mine')}
        >
          <option value="" disabled>
            {t('book.mine')}
          </option>
          {books.map((b) => (
            <option key={b.id} value={b.id}>
              {b.title}
            </option>
          ))}
        </select>
        {book && (
          <button type="button" className="icon-btn" title={t('books.info')} aria-label={t('books.info')} onClick={() => openPanel('mybooks', { select: book.id }, { reuse: true })}>
            <Info size={15} aria-hidden />
          </button>
        )}
      </PanelHeader>
      {moduleId == null || !book ? (
        <p className="mb-empty">{t('book.pick')}</p>
      ) : (
        <div className="mb-wrap">
          <nav className="mb-side" aria-label={t('modules.book.toc')}>
            <input type="search" value={query} placeholder={t('book.search')} spellCheck={false} onChange={(e) => setQuery(e.target.value)} aria-label={t('book.search')} />
            {hits ? (
              hits.length === 0 ? (
                <p className="muted mb-empty">{t('book.noHits')}</p>
              ) : (
                hits.map((h) => (
                  <button key={h.id} type="button" className="mb-hit" onClick={() => show(h.id, null)}>
                    <span className="mb-hit-title">{h.title}</span>
                    <span className="mb-hit-snippet">{h.snippet}</span>
                  </button>
                ))
              )
            ) : (
              <MeasuredList
                className="mb-toc"
                scroll="parent"
                count={toc.length}
                estimate={30}
                resetKey={moduleId}
                itemKey={(i) => i}
                render={(i) => {
                  const e = toc[i]!;
                  return (
                    <button
                      type="button"
                      className={`mb-toc-item l${Math.min(3, e.level)}${section?.id === e.sectionId && !e.anchor ? ' on' : ''}`}
                      onClick={() => (section?.id === e.sectionId && e.anchor ? setPendingAnchor(e.anchor) : show(e.sectionId, e.anchor))}
                    >
                      {e.title}
                    </button>
                  );
                }}
              />
            )}
          </nav>
          <div className="mb-main" ref={main} {...FIND_ROOT} onContextMenu={onContextMenu}>
            {error && <p className="mm-error">{error}</p>}
            {section && (
              <>
                {head ? (
                  <RichText body={head} group={group} lang={lang} onAnchor={onAnchor} detectRefs={!book?.stats.refsLinked} className="mb-section-head" />
                ) : (
                  <h2 className="mb-section-title">{section.title}</h2>
                )}
                <div className="mb-section-meta">
                  {section.page != null ? t('book.page', { n: section.page }) : `${section.index} / ${section.count}`}
                  {book.author ? ` · ${book.author}` : ''}
                </div>
                <RichText body={rest} group={group} lang={lang} onAnchor={onAnchor} detectRefs={!book?.stats.refsLinked} />
                <div className="mb-nav">
                  <button type="button" className="mm-btn" disabled={section.prev == null} onClick={() => show(section.prev, null)}>
                    <ChevronLeft size={14} /> {t('book.prev')}
                  </button>
                  <button type="button" className="mm-btn" disabled={section.next == null} onClick={() => show(section.next, null)}>
                    {t('book.next')} <ChevronRight size={14} />
                  </button>
                </div>
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
