/**
 * Start page: greeting, the one box (same engine as ⌘K), task starts with checklists (FEATURES L05),
 * "Continue" (passages, works, notes),
 * recent sessions (reopen a closed window's session),
 * the "Today" card (verse of the day + a short Socinian excerpt, chosen in Rust by date), quick
 * tiles for the tools, a dismissible pointer to the Socinus forum and a quiet content-status footer.
 */
import { useEffect, useId, useMemo, useRef, useState, type ComponentType } from 'react';
import {
  ArrowRight, BookCopy, BookOpen, BookPlus, BookText, ChartColumn, Columns2, Compass, Languages, LayoutTemplate, Library, LibraryBig, Link2, ListOrdered, NotebookPen,
  Presentation, Search, Share2, type LucideProps,
} from 'lucide-react';
import { api, inTauri, todayApi, userApi, type ContentStatus, type Today, type WorkInfo } from '../../ipc/api';
import { formatReference, fromCanonId } from '../../core/bibleref';
import { useT, type UiLang } from '../../app/i18n';
import { Floating } from '../../app/floating';
import { useLinks, useSettings } from '../../app/store';
import { openDocument, openPanel, openWork } from '../../app/workspaceApi';
import { formatKeys, runAction, sharePassage } from '../../app/actions';
import { PaletteResults, comboboxProps, paletteKeys } from '../../app/CommandPalette';
import { runPaletteItem, usePaletteItems } from '../../app/palette/usePaletteItems';
import { loadRecentWorks } from '../../app/recent';
import { PlaceOfferRow } from './PlaceOffer';
import { ForumCard } from './ForumCard';
import { TaskStarts } from './TaskStarts';
import { errorText, useUserData } from '../../app/userData';
import type { PanelProps } from '../registry';
import { usePanelVisible } from '../usePanelVisible';
import { continueItems, continueKindKey, greetingKey, localDate, relativeTime, type ContinueItem } from './home';
import { TodayReading } from '../plans/TodayReading';
import './texts';
import '../../app/templates/texts';
import './home.css';
import { TodayDevotions } from '../modules/MyContent';
import { RecentSessions } from '../../app/sessions/RecentSessions';

const refLang = (l: UiLang) => l;

let worksCache: Promise<WorkInfo[]> | null = null;
const works = () => (worksCache ??= api.listWorks().catch(() => []));

/** Coalesces the change bursts behind "Continue" (a chapter visit, every note autosave). */
const CONTINUE_DELAY = 500;

/**
 * "Continue": recent passages, works and notes. Reloads on history and document changes, coalesced,
 * and not while the start page is a background tab (it catches up when shown).
 */
function useContinue(lang: UiLang, visible: boolean): ContinueItem[] | null {
  const state = useUserData(
    async () => {
      if (!inTauri()) return [];
      const [history, docs, all] = await Promise.all([userApi.listHistory(30).catch(() => []), userApi.listDocuments().catch(() => []), works()]);
      return continueItems({ history, docs, works: all, recentWorks: loadRecentWorks(), lang: refLang(lang) }, 6);
    },
    ['history', 'documents'],
    [lang],
    { visible, delayMs: CONTINUE_DELAY },
  );
  return state.data ?? null;
}

function OneBox() {
  const t = useT();
  const [query, setQuery] = useState('');
  const [index, setIndex] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const items = usePaletteItems(query, query.trim().length > 0);
  const listId = useId();
  useEffect(() => setIndex(0), [query, items.length]);
  useEffect(() => {
    const id = window.setTimeout(() => input.current?.focus({ preventScroll: true }), 50);
    return () => window.clearTimeout(id);
  }, []);
  const run = (item: (typeof items)[number]) => {
    runPaletteItem(item, query);
    setQuery('');
  };
  const examples = [t('home.example.1'), t('home.example.2'), t('home.example.3'), t('home.example.4')];
  return (
    <div className="home-box-wrap">
      <div ref={box} className={`home-box${query ? ' open' : ''}`}>
        <Search size={20} className="home-box-icon" aria-hidden />
        <input
          ref={input}
          value={query}
          placeholder={t('home.box')}
          aria-label={t('home.box')}
          {...comboboxProps(listId, Math.min(items.length, 8), index)}
          spellCheck={false}
          autoCorrect="off"
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Escape') setQuery('');
            else paletteKeys(e, items, index, setIndex, run);
          }}
        />
        <kbd>{formatKeys('mod+k')}</kbd>
      </div>
      {query.trim() ? (
        <Floating anchor={box} matchWidth>
          <PaletteResults id={listId} className="home-results" items={items.slice(0, 8)} index={index} setIndex={setIndex} onRun={run} showSections={false} />
        </Floating>
      ) : (
        <div className="home-examples">
          <span className="muted">{t('home.examples')}</span>
          {examples.map((ex) => (
            <button key={ex} type="button" className="home-example" onClick={() => { setQuery(ex); input.current?.focus(); }}>
              {ex}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

const KIND_ICON: Record<ContinueItem['kind'], ComponentType<LucideProps>> = { passage: BookOpen, work: BookText, note: NotebookPen };

function Continue({ visible }: { visible: boolean }) {
  const t = useT();
  const lang = useSettings((s) => s.uiLang);
  const items = useContinue(lang, visible);
  const setPassage = useLinks((s) => s.setPassage);
  const open = (it: ContinueItem) => {
    if (it.kind === 'passage' && it.passage) {
      setPassage('A', it.passage);
      openPanel('reader', {}, { reuse: true });
    } else if (it.kind === 'work' && it.workId != null) openWork(it.workId, it.blockId ?? undefined);
    else if (it.kind === 'note' && it.documentId != null) openDocument(it.documentId, it.documentKind);
  };
  return (
    <section className="home-section">
      <h2 className="home-h">{t('home.continue')}</h2>
      <PlaceOfferRow works={works} />
      {items && items.length === 0 && (
        <div className="home-empty">
          <p className="muted">{t('home.continue.empty')}</p>
          <button type="button" className="home-link" onClick={() => { setPassage('A', { book: 43, chapter: 1 }); openPanel('reader', {}, { reuse: true }); }}>
            {t('home.continue.start')} <ArrowRight size={14} />
          </button>
        </div>
      )}
      <ul className="home-continue">
        {(items ?? []).map((it) => {
          const Icon = KIND_ICON[it.kind];
          return (
            <li key={it.key}>
              <button type="button" onClick={() => open(it)}>
                <span className={`home-kind kind-${it.kind}`} aria-hidden>
                  <Icon size={15} />
                </span>
                <span className="home-continue-text">
                  <span className="home-continue-title">{it.title}</span>
                  <span className="home-continue-sub">
                    {it.subtitle ? `${it.subtitle} · ` : `${t(continueKindKey(it))} · `}
                    {relativeTime(it.at, lang)}
                  </span>
                </span>
                <ArrowRight size={14} className="home-go" aria-hidden />
              </button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/** `day`: today's date (`localDate`); a new day loads its verse in a session left open overnight. */
function TodayCard({ day }: { day: string }) {
  const t = useT();
  const lang = useSettings((s) => s.uiLang);
  const version = useSettings((s) => s.defaultVersion);
  const [today, setToday] = useState<Today | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!inTauri()) {
      setFailed(true);
      return;
    }
    let alive = true;
    todayApi
      .today(day, lang, version)
      .then((d) => alive && (setToday(d), setFailed(false)))
      .catch(() => alive && setFailed(true));
    return () => {
      alive = false;
    };
  }, [day, lang, version]);

  const verse = today?.verse;
  const ex = today?.excerpt;
  const ref = verse ? formatReference(verse.canonId, undefined, refLang(lang), 'long') : '';
  const goVerse = () => {
    if (!verse) return;
    const v = fromCanonId(verse.canonId);
    useLinks.getState().setPassage('A', { book: v.book, chapter: v.chapter, verse: v.verse });
    openPanel('reader', {}, { reuse: true });
  };
  return (
    <section className="home-section home-today" aria-label={t('home.today')}>
      <h2 className="home-h">
        {t('home.today')}
        <span className="home-date">{new Intl.DateTimeFormat(lang, { weekday: 'long', day: 'numeric', month: 'long' }).format(new Date())}</span>
      </h2>
      {failed && <p className="muted">{t('home.today.unavailable')}</p>}
      {!failed && !today && <div className="home-skeleton" aria-hidden />}
      {verse && (
        <figure className="today-verse">
          <figcaption className="today-label">{t('home.today.verse')}</figcaption>
          <blockquote>{verse.text}</blockquote>
          <div className="today-source">
            <button type="button" className="today-ref" onClick={goVerse}>
              {ref}
            </button>
            <span className="muted"> · {verse.version}</span>
            <span className="today-actions">
              <button type="button" className="home-link" onClick={goVerse}>
                {t('home.today.read')}
              </button>
              <button
                type="button"
                className="icon-btn"
                title={t('home.today.share')}
                aria-label={t('home.today.share')}
                onClick={() => {
                  const v = fromCanonId(verse.canonId);
                  sharePassage({ book: v.book, chapter: v.chapter, verseFrom: v.verse, canonFrom: verse.canonId, canonTo: verse.canonId } as Parameters<typeof sharePassage>[0]);
                }}
              >
                <Share2 size={14} />
              </button>
            </span>
          </div>
        </figure>
      )}
      {!ex && today?.excerptPause && <p className="muted">{errorText(today.excerptPause, t)}</p>}
      {ex && (
        <figure className="today-excerpt">
          <figcaption className="today-label">
            {t('home.today.voice')}
            {ex.citesVerse && <span className="muted"> · {t('home.today.cites')}</span>}
          </figcaption>
          <blockquote>
            {ex.cutStart ? '… ' : ''}
            {ex.text}
            {ex.cutEnd ? ' …' : ''}
          </blockquote>
          <button type="button" className="today-work" onClick={() => openWork(ex.workId, ex.blockId)}>
            <span className="today-author">{ex.workAuthor ?? ''}</span>
            <span className="today-title">
              {ex.workTitle}
              {ex.sectionTitle ? ` – ${ex.sectionTitle}` : ''}
            </span>
          </button>
        </figure>
      )}
      <TodayDevotions />
      <TodayReading />
    </section>
  );
}

interface Tile {
  id: string;
  labelKey: string;
  icon: ComponentType<LucideProps>;
  run: () => void;
}

function Tiles() {
  const t = useT();
  const tiles: Tile[] = useMemo(
    () => [
      { id: 'reader', labelKey: 'home.tile.read', icon: BookOpen, run: () => openPanel('reader', {}, { reuse: true }) },
      { id: 'search', labelKey: 'panel.search', icon: Search, run: () => openPanel('search', {}, { reuse: true }) },
      { id: 'library', labelKey: 'panel.library', icon: Library, run: () => openPanel('library', {}, { reuse: true }) },
      { id: 'mybooks', labelKey: 'panel.mybooks', icon: LibraryBig, run: () => openPanel('mybooks', {}, { reuse: true }) },
      {
        id: 'work',
        labelKey: 'home.tile.work',
        icon: BookText,
        run: () => {
          const last = loadRecentWorks()[0];
          if (last) openWork(last.workId, last.blockId ?? undefined);
          else openPanel('library', {}, { reuse: true });
        },
      },
      { id: 'parallel', labelKey: 'home.tile.parallel', icon: BookCopy, run: () => runAction('layout-parallel') },
      { id: 'templates', labelKey: 'home.tile.templates', icon: LayoutTemplate, run: () => runAction('workspace-templates') },
      { id: 'guide', labelKey: 'panel.guide', icon: Compass, run: () => openPanel('guide', {}, { reuse: true }) },
      { id: 'wordstudy', labelKey: 'panel.wordstudy', icon: ChartColumn, run: () => openPanel('wordstudy', {}, { reuse: true }) },
      { id: 'lexicon', labelKey: 'panel.lexicon', icon: Languages, run: () => openPanel('lexicon', {}, { reuse: true }) },
      { id: 'crossrefs', labelKey: 'panel.crossrefs', icon: Link2, run: () => openPanel('crossrefs', {}, { reuse: true }) },
      { id: 'compare', labelKey: 'panel.compare', icon: Columns2, run: () => openPanel('compare', {}, { reuse: true }) },
      { id: 'notes', labelKey: 'panel.notes', icon: NotebookPen, run: () => openPanel('notes', {}, { reuse: true }) },
      { id: 'collections', labelKey: 'panel.collections', icon: ListOrdered, run: () => openPanel('collections', {}, { reuse: true }) },
      { id: 'bookbuilder', labelKey: 'panel.bookbuilder', icon: BookPlus, run: () => openPanel('bookbuilder', {}, { reuse: true }) },
      { id: 'slides', labelKey: 'panel.slides', icon: Presentation, run: () => openPanel('slides', {}, { reuse: true }) },
      { id: 'share', labelKey: 'panel.share', icon: Share2, run: () => runAction('share') },
    ],
    [],
  );
  return (
    <section className="home-section">
      <h2 className="home-h">{t('home.tools')}</h2>
      <div className="home-tiles">
        {tiles.map(({ id, labelKey, icon: Icon, run }) => (
          <button key={id} type="button" className="home-tile" onClick={run}>
            <Icon size={20} strokeWidth={1.6} aria-hidden />
            <span className="home-tile-label">{t(labelKey)}</span>
          </button>
        ))}
      </div>
    </section>
  );
}

function StatusFooter() {
  const t = useT();
  const [status, setStatus] = useState<ContentStatus | null>(null);
  const [count, setCount] = useState<number | null>(null);
  useEffect(() => {
    if (!inTauri()) return;
    api.contentStatus().then(setStatus).catch(() => setStatus(null));
    void works().then((w) => setCount(w.length));
  }, []);
  return (
    <footer className="home-foot">
      {status && !status.ok && <span className="error">{t('content.missing')}: {status.error}</span>}
      {status?.ok && status.openData === 'unavailable' && <span className="error">{t('content.openUnavailable')}</span>}
      {status?.ok && (
        <span>
          <span className="home-dot" aria-hidden />
          {t('home.status.ok')}
          {count ? ` · ${t('home.status.works', { n: count })}` : ''} · {t('home.status.files', { n: status.files.length })}
          {status.buildId ? <span className="home-build"> · {status.buildId.slice(0, 8)}</span> : null}
        </span>
      )}
      <span className="home-foot-links">
        <button type="button" onClick={() => runAction('shortcuts')}>
          {t('home.shortcuts')} <kbd>{formatKeys('mod+/')}</kbd>
        </button>
        <button type="button" onClick={() => runAction('settings')}>
          {t('home.settings')} <kbd>{formatKeys('mod+,')}</kbd>
        </button>
      </span>
    </footer>
  );
}

export function HomePanel(props: PanelProps) {
  const t = useT();
  const visible = usePanelVisible(props.api);
  // The app stays open for days (tray): greeting and verse of the day follow the clock.
  const [hour, setHour] = useState(() => new Date().getHours());
  const [day, setDay] = useState(() => localDate(new Date()));
  useEffect(() => {
    const id = window.setInterval(() => {
      const now = new Date();
      setHour(now.getHours());
      setDay(localDate(now));
    }, 60_000);
    return () => window.clearInterval(id);
  }, []);
  return (
    <div className="panel home">
      <div className="home-scroll">
        <div className="home-page">
          <header className="home-hero">
            <h1 className="home-greeting">{t(greetingKey(hour))}</h1>
            <OneBox />
          </header>
          <TaskStarts />
          <div className="home-grid">
            <Continue visible={visible} />
            <TodayCard day={day} />
          </div>
          <RecentSessions />
          <Tiles />
          <ForumCard />
          <StatusFooter />
        </div>
      </div>
    </div>
  );
}
