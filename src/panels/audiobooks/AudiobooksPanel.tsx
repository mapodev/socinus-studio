/**
 * The audiobooks panel (plan 1.0.0 AB3, ADR 0011): the shelf and each book's page, the catalogue of
 * published audiobooks, the library's statistics, the settings, and the import of chosen or dropped
 * files. Playback itself runs in Rust and shows in the top bar ("now playing"); this panel only
 * starts it and follows it.
 *
 * Parameters (saved with the layout): `view` (library, catalogue, stats), `bookId` (the open book),
 * `order` (of the shelf); links add `chapter`, `tab` (a section of the book page) and the `nav`
 * nonce. Import requests never travel in parameters (`app/audio/imports.ts`).
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { FolderOpen, Settings2, Upload } from 'lucide-react';
import { useT } from '../../app/i18n';
import { errorText, LIST_DELAY_MS, useUserData } from '../../app/userData';
import { catalogList } from '../../app/audio/library';
import { pickAudiobookFiles, pickAudiobookFolder, takeAudioImport, useAudioImport } from '../../app/audio/imports';
import { connectAudio, useAudio } from '../../app/audio/store';
import { audiobooksApi, inTauri, type AudiobookCatalogItem } from '../../ipc/api';
import { PanelHeader } from '../PanelHeader';
import { usePanelVisible } from '../usePanelVisible';
import type { PanelProps } from '../registry';
import { BOOK_SECTIONS, BookPage, type BookSection } from './BookPage';
import { Catalogue } from './Catalogue';
import { ImportDialog } from './ImportDialog';
import { visibleOffers } from './Offer';
import { SHELF_ORDERS, type ShelfOrder } from './model';
import { SettingsPopover } from './SettingsPopover';
import { Shelf } from './Shelf';
import { Statistics } from './Statistics';
import { Tabs } from './ui';
import './texts';
import './panelTexts';
import '../../app/audio/texts';
import './audiobooks.css';

export type AudiobooksView = 'library' | 'catalogue' | 'stats';
const VIEWS: readonly AudiobooksView[] = ['library', 'catalogue', 'stats'];

const asView = (v: unknown): AudiobooksView => (VIEWS.includes(v as AudiobooksView) ? (v as AudiobooksView) : 'library');
const asOrder = (v: unknown): ShelfOrder => (SHELF_ORDERS.includes(v as ShelfOrder) ? (v as ShelfOrder) : 'recent');
const asSection = (v: unknown): BookSection | null => (BOOK_SECTIONS.includes(v as BookSection) ? (v as BookSection) : null);

export function AudiobooksPanel(props: PanelProps) {
  const t = useT();
  const visible = usePanelVisible(props.api);
  const p = props.params;
  const nav = (p.nav as number | undefined) ?? null;
  const [view, setView] = useState<AudiobooksView>(() => (p.bookId ? 'library' : asView(p.view)));
  const [bookId, setBookId] = useState<string | null>(() => (typeof p.bookId === 'string' ? p.bookId : null));
  const [section, setSection] = useState<BookSection>(() => asSection(p.tab) ?? 'chapters');
  const [focusChapter, setFocusChapter] = useState<number | null>(() => (typeof p.chapter === 'number' ? p.chapter : null));
  const [order, setOrder] = useState<ShelfOrder>(() => asOrder(p.order));
  const [importReq, setImportReq] = useState<{ paths: string[]; open: boolean } | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const settingsBtn = useRef<HTMLButtonElement>(null);
  const body = useRef<HTMLDivElement>(null);

  // The player's events reach this window even without the top bar (a panel in a floating window).
  useEffect(() => connectAudio(), []);

  // A link (palette, menu, "now playing", a notice) points at a book, a chapter or a section.
  useEffect(() => {
    if (nav == null) return;
    const id = typeof p.bookId === 'string' ? p.bookId : null;
    const tab = asSection(p.tab);
    let nextView = view;
    let nextBook = bookId;
    if (id) {
      nextView = 'library';
      nextBook = id;
      setView('library');
      setBookId(id);
      setSection(tab ?? 'chapters');
      setFocusChapter(typeof p.chapter === 'number' ? p.chapter : null);
    } else if (VIEWS.includes(p.tab as AudiobooksView)) {
      nextView = p.tab as AudiobooksView;
      setView(nextView);
    }
    // The link is used up: the parameters hold the panel's own state again (a link without a book,
    // such as a drop, keeps the open book), and its chapter, section and nonce are not saved with the
    // layout (a restart must not follow the link again: QA2 #5).
    props.api.updateParameters({ ...p, view: nextView, bookId: nextBook, order, chapter: null, tab: null, nav: null });
    // Only a new link moves the panel; its own parameter writes do not.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [nav]);

  // What the panel shows goes into its parameters (restored with the layout).
  useEffect(() => {
    if (p.view === view && (p.bookId ?? null) === bookId && (p.order ?? 'recent') === order) return;
    // Dockview merges parameters: `p` of this render may still hold a link the nav effect used up in
    // the same commit (a panel opened by a link), so its parts are cleared here too (QA2 #5).
    props.api.updateParameters({ ...p, view, bookId, order, chapter: null, tab: null, nav: null });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- push only the panel's own state
  }, [view, bookId, order]);

  // Files chosen in a dialog or dropped on the window wait here until no import is open.
  const request = useAudioImport((s) => s.request);
  useEffect(() => {
    if (!request || importReq) return;
    const r = takeAudioImport();
    if (r) setImportReq({ paths: r.paths, open: r.open === true });
  }, [request, importReq]);

  // The list follows the library and the player (a book started, paused or stopped saved its place).
  const playerKey = useAudio((s) => `${s.player?.id ?? ''}|${s.player?.status ?? ''}`);
  const list = useUserData(() => (inTauri() ? audiobooksApi.list() : Promise.resolve([])), ['audiobooks'], [playerKey], { delayMs: LIST_DELAY_MS, visible });
  const detail = useUserData(() => (bookId && inTauri() ? audiobooksApi.get(bookId) : Promise.resolve(null)), ['audiobooks'], [bookId, playerKey], { visible });
  // Newer places of other devices (AB4): after a sync cycle (area "all") and with the player.
  const offerList = useUserData(() => (inTauri() ? audiobooksApi.offers() : Promise.resolve([])), ['audiobooks'], [playerKey], { delayMs: LIST_DELAY_MS, visible });
  const playingId = useAudio((s) => (s.player?.status === 'playing' ? s.player.id : null));
  const offers = visibleOffers(offerList.data ?? [], playingId);
  const [catalog, setCatalog] = useState<AudiobookCatalogItem[] | null>(null);
  useEffect(() => {
    if (view !== 'catalogue' || catalog) return;
    let alive = true;
    catalogList()
      .then((c) => alive && setCatalog(c))
      .catch(() => alive && setCatalog([]));
    return () => {
      alive = false;
    };
  }, [view, catalog]);
  // The book page needs the edition of its book from the catalogue too.
  useEffect(() => {
    if (!bookId || catalog) return;
    let alive = true;
    catalogList()
      .then((c) => alive && setCatalog(c))
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [bookId, catalog]);

  // A book that was deleted (here or elsewhere) closes its page.
  const missingBook = bookId != null && detail.error != null && /not.found/i.test(String(detail.error));
  useEffect(() => {
    if (missingBook) setBookId(null);
  }, [missingBook]);

  const openBook = useCallback((id: string) => {
    setView('library');
    setBookId(id);
    setSection('chapters');
    setFocusChapter(null);
    body.current?.scrollTo({ top: 0 });
  }, []);
  const back = useCallback(() => {
    setBookId(null);
    setFocusChapter(null);
  }, []);
  const closeSettings = useCallback(() => setSettingsOpen(false), []);
  const books = list.data ?? [];

  return (
    <div className="panel ab-panel">
      <PanelHeader props={props}>
        <span className="panel-title">{t('panel.audiobooks')}</span>
        <Tabs
          className="ab-views"
          label={t('panel.audiobooks')}
          value={view}
          onChange={(v) => {
            setView(v);
            if (v === 'library' && view === 'library') back();
          }}
          tabs={VIEWS.map((v) => ({ key: v, label: t(`audiobooks.view.${v}`) }))}
        />
        <span className="ab-head-spacer" />
        <span className="toolbar-group">
          <button type="button" className="icon-btn" onClick={() => void pickAudiobookFiles()} aria-label={t('audiobooks.import.files')} title={t('audiobooks.import.files')}>
            <Upload size={16} aria-hidden />
          </button>
          <button type="button" className="icon-btn" onClick={() => void pickAudiobookFolder()} aria-label={t('audiobooks.import.folder')} title={t('audiobooks.import.folder')}>
            <FolderOpen size={16} aria-hidden />
          </button>
          <button ref={settingsBtn} type="button" className={`icon-btn${settingsOpen ? ' active' : ''}`} onClick={() => setSettingsOpen((o) => !o)} aria-expanded={settingsOpen} aria-haspopup="dialog" aria-label={t('audiobooks.settings')} title={t('audiobooks.settings')}>
            <Settings2 size={16} aria-hidden />
          </button>
        </span>
      </PanelHeader>
      <div className="ab-body" ref={body}>
        <div className="ab-view" key={view === 'library' ? `library:${bookId ?? ''}` : view}>
          {list.error != null && !list.data ? (
            <p className="ab-error" role="alert">
              {errorText(list.error, t)}
            </p>
          ) : view === 'library' ? (
            bookId ? (
              detail.data && detail.data.id === bookId ? (
                <BookPage detail={detail.data} catalog={catalog ?? []} offer={offers.find((o) => o.audiobookId === bookId) ?? null} section={section} onSection={setSection} focusChapter={focusChapter} nav={nav} onBack={back} />
              ) : detail.error != null && !missingBook ? (
                <p className="ab-error" role="alert">
                  {errorText(detail.error, t)}
                </p>
              ) : (
                <p className="ab-none">{t('audiobooks.loading')}</p>
              )
            ) : list.data ? (
              <Shelf books={books} offers={offers} order={order} onOrder={setOrder} onOpen={openBook} />
            ) : (
              <p className="ab-none">{t('audiobooks.loading')}</p>
            )
          ) : view === 'catalogue' ? (
            <Catalogue catalog={catalog} books={books} onOpenBook={openBook} />
          ) : (
            <Statistics books={books} onOpenBook={openBook} />
          )}
        </div>
      </div>
      {settingsOpen && <SettingsPopover anchor={settingsBtn} books={books} onClose={closeSettings} />}
      {importReq && <ImportDialog paths={importReq.paths} openWhenDone={importReq.open} onClose={() => setImportReq(null)} onOpenBook={openBook} />}
    </div>
  );
}
