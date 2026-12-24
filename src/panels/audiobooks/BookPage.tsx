/**
 * The page of one audiobook (plan 1.0.0 AB3): cover, title, progress and the main button; a newer
 * place of another device to continue at (AB4); chapters with their progress (a click plays from
 * there), bookmarks with notes, and the details of its files. Missing files are said with a way to
 * import them again; deleting asks first.
 */
import { memo, useEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent } from 'react';
import { ArrowLeft, BookmarkPlus, Check, FileUp, Pause, Play, RotateCcw, Trash2, TriangleAlert, X } from 'lucide-react';
import { confirmPart, confirmStep } from '../../app/confirm';
import { plural, useT } from '../../app/i18n';
import { useSettings } from '../../app/store';
import { useUi } from '../../app/ui';
import { errorText } from '../../app/userData';
import { formatBytes, formatClock, formatDuration, formatRate, fraction, languageName, remainingAt, whenPlayed } from '../../app/audio/format';
import { pickAudiobookFiles } from '../../app/audio/imports';
import { useCoverSrc } from '../../app/audio/library';
import { audioErrorText, livePosition, player, useAudio, useLivePosition } from '../../app/audio/store';
import { AUDIOBOOK_NOTE_MAX, audiobooksApi, type AudiobookBookmark, type AudiobookCatalogItem, type AudiobookDetail, type AudiobookOffer } from '../../ipc/api';
import { bookState, bookStorage, chapterAt, chapterHeard, chapterSpans, sortedBookmarks, type ChapterSpan } from './model';
import { OfferCard } from './Offer';
import { Cover, Equalizer, Progress, Tabs } from './ui';
import './panelTexts';

export type BookSection = 'chapters' | 'bookmarks' | 'details';
export const BOOK_SECTIONS: readonly BookSection[] = ['chapters', 'bookmarks', 'details'];

interface BookPageProps {
  detail: AudiobookDetail;
  catalog: AudiobookCatalogItem[];
  /** A newer place of another device (AB4). */
  offer: AudiobookOffer | null;
  section: BookSection;
  onSection: (s: BookSection) => void;
  /** Chapter to show (scrolled into view once per `nav`). */
  focusChapter: number | null;
  nav: number | null;
  onBack: () => void;
}

const reducedMotion = () => typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true;
/** A bookmark's note saves this long after the last keystroke (and on blur, and when its row goes). */
export const NOTE_SAVE_DELAY_MS = 800;

export function BookPage({ detail: d, catalog, offer, section, onSection, focusChapter, nav, onBack }: BookPageProps) {
  const t = useT();
  const lang = useSettings((s) => s.uiLang);
  const cover = useCoverSrc(d);
  const loaded = useAudio((s) => s.player?.id === d.id);
  const status = useAudio((s) => (s.player?.id === d.id ? s.player.status : null));
  const rate = useAudio((s) => (s.player?.id === d.id ? s.player.rate : d.rate));
  const live = useLivePosition(loaded ? 250 : 60_000);
  const position = loaded ? live : d.positionMs;
  const playing = status === 'playing';
  const spans = useMemo(() => chapterSpans(d.chapters, d.totalMs), [d.chapters, d.totalMs]);
  const missing = d.parts.some((p) => p.missing);
  const state = bookState(d);
  // Played to its end: stored as finished, or the player has just stopped there.
  const finished = status === 'finished' || (state === 'finished' && !loaded);
  const heard = finished ? 1 : fraction(position, d.totalMs);
  const edition = d.catalogId ? (catalog.find((c) => c.id === d.catalogId) ?? null) : null;
  const [error, setError] = useState<string | null>(null);
  const [focusBookmark, setFocusBookmark] = useState<string | null>(null);

  const act = async (f: () => Promise<unknown>) => {
    setError(null);
    try {
      await f();
    } catch (e) {
      setError(audioErrorText(e));
    }
  };

  const main = () => {
    if (finished) return void player.play(d.id, 0);
    if (loaded) return void player.toggle();
    void player.play(d.id, null);
  };
  const mainLabel = playing ? t('audio.np.pause') : finished ? t('audiobooks.listenAgain') : loaded || state === 'listening' ? t('audiobooks.resume') : t('audiobooks.play');

  const addBookmark = () =>
    act(async () => {
      const s = useAudio.getState();
      const at = s.player?.id === d.id ? livePosition(s) : d.positionMs;
      const b = await audiobooksApi.addBookmark(d.id, at);
      setFocusBookmark(b.id);
      onSection('bookmarks');
    });

  const remove = async () => {
    if (!(await confirmStep(t('audiobooks.delete.confirm', { title: confirmPart(d.title) }), t('audiobooks.delete.ok')))) return;
    await act(async () => {
      await audiobooksApi.remove(d.id);
      onBack();
    });
  };

  const langName = d.lang ? languageName(d.lang, lang) : null;

  return (
    <div className="ab-book">
      <button type="button" className="ab-back" onClick={onBack}>
        <ArrowLeft size={14} aria-hidden /> {t('audiobooks.back')}
      </button>
      <header className="ab-hero">
        {cover && <img className="ab-hero-bg" src={cover} alt="" aria-hidden draggable={false} />}
        <Cover src={cover} title={d.title} className="ab-hero-cover" />
        <div className="ab-hero-text">
          {edition && <span className="ab-eyebrow">{t('audiobooks.cat.edition')}</span>}
          <h2 className="ab-hero-title">{d.title}</h2>
          {d.author && <p className="ab-hero-author">{d.author}</p>}
          <p className="ab-hero-meta">
            {[langName, formatDuration(d.totalMs, lang), t(plural('audiobooks.n.chapters', spans.length, lang), { n: spans.length })].filter(Boolean).join(' · ')}
          </p>
          <Progress value={heard} className="ab-hero-progress" label={t('audiobooks.heard', { pct: Math.round(heard * 100) })} />
          <p className="ab-hero-status">
            {finished ? (
              <>
                <Check size={13} aria-hidden /> {t('audiobooks.state.finished')}
              </>
            ) : (
              <>
                {loaded && <Equalizer playing={playing} />}
                {t('audiobooks.heard', { pct: Math.round(heard * 100) })} · {t('audiobooks.leftAt', { time: formatClock(remainingAt(d.totalMs, position, rate)), rate: formatRate(rate, lang) })}
              </>
            )}
          </p>
          <div className="ab-hero-actions">
            <button type="button" className="ab-btn ab-btn-primary ab-btn-play" onClick={main} disabled={missing}>
              {playing ? <Pause size={16} aria-hidden /> : finished ? <RotateCcw size={16} aria-hidden /> : <Play size={16} aria-hidden />}
              <span>{mainLabel}</span>
            </button>
            <button type="button" className="ab-btn" onClick={() => void addBookmark()}>
              <BookmarkPlus size={15} aria-hidden /> {t('audiobooks.bm.add')}
            </button>
            <span className="ab-hero-spacer" />
            <button type="button" className="ab-icon" onClick={() => void pickAudiobookFiles()} aria-label={t('audiobooks.replace')} title={t('audiobooks.replace')}>
              <FileUp size={16} aria-hidden />
            </button>
            <button type="button" className="ab-icon ab-icon-danger" onClick={() => void remove()} aria-label={t('audiobooks.delete')} title={t('audiobooks.delete')}>
              <Trash2 size={16} aria-hidden />
            </button>
          </div>
        </div>
      </header>

      {offer && !missing && <OfferCard key={offer.updatedAt} offer={offer} />}
      {missing && (
        <div className="ab-banner" role="alert">
          <TriangleAlert size={16} aria-hidden />
          <span>{t('audiobooks.missing.text')}</span>
          <button type="button" className="ab-btn" onClick={() => void pickAudiobookFiles()}>
            {t('audiobooks.missing.reimport')}
          </button>
        </div>
      )}
      {error && (
        <p className="ab-error" role="alert">
          {error}
        </p>
      )}

      <Tabs
        className="ab-sections"
        label={d.title}
        value={section}
        onChange={onSection}
        tabs={[
          { key: 'chapters', label: <>{t('audiobooks.sec.chapters')} <span className="ab-tab-n">{spans.length}</span></> },
          { key: 'bookmarks', label: <>{t('audiobooks.sec.bookmarks')} <span className="ab-tab-n">{d.bookmarks.length}</span></> },
          { key: 'details', label: t('audiobooks.sec.details') },
        ]}
      />
      <div className="ab-section" key={section} role="tabpanel" aria-label={t(`audiobooks.sec.${section}`)}>
        {section === 'chapters' && <ChapterList book={d} spans={spans} position={position} loaded={loaded} playing={playing} focus={focusChapter} nav={nav} />}
        {section === 'bookmarks' && <BookmarkList book={d} spans={spans} focus={focusBookmark} onFocused={() => setFocusBookmark(null)} onError={setError} />}
        {section === 'details' && <Details book={d} edition={edition} />}
      </div>
    </div>
  );
}

// ---- chapters ------------------------------------------------------------------------------------

function ChapterList({ book, spans, position, loaded, playing, focus, nav }: { book: AudiobookDetail; spans: ChapterSpan[]; position: number; loaded: boolean; playing: boolean; focus: number | null; nav: number | null }) {
  const current = chapterAt(spans, position);
  const list = useRef<HTMLOListElement>(null);
  const finished = book.finishedAt != null && !loaded;
  // Opened at a chapter (palette, link): that one; otherwise the chapter of the position.
  useEffect(() => {
    const target = focus ?? current;
    const row = list.current?.querySelector<HTMLElement>(`[data-chapter="${target}"]`);
    row?.scrollIntoView({ block: 'center', behavior: reducedMotion() ? 'auto' : 'smooth' });
    // Only when the page opens or a link points at a chapter, not while the position moves.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [book.id, focus, nav]);
  return (
    <ol className="ab-chapters" ref={list}>
      {spans.map((s) => {
        const isCurrent = !finished && s.index === current && position > 0;
        const done = finished || (!isCurrent && position >= s.endMs);
        return <ChapterRow key={s.index} bookId={book.id} span={s} state={isCurrent ? 'current' : done ? 'done' : 'ahead'} heard={isCurrent ? chapterHeard(s, position) : 0} playing={isCurrent && playing} disabled={book.parts.some((p) => p.missing)} focused={focus === s.index} />;
      })}
    </ol>
  );
}

const ChapterRow = memo(function ChapterRow({ bookId, span, state, heard, playing, disabled, focused }: { bookId: string; span: ChapterSpan; state: 'done' | 'current' | 'ahead'; heard: number; playing: boolean; disabled: boolean; focused: boolean }) {
  const t = useT();
  const n = span.index + 1;
  const title = span.title.trim() || t('audiobooks.chapter.untitled', { n });
  return (
    <li className={`ab-ch is-${state}${focused ? ' is-focused' : ''}`} data-chapter={span.index} style={{ '--heard': heard } as CSSProperties}>
      <button type="button" className="ab-ch-btn" onClick={() => void player.play(bookId, span.startMs)} disabled={disabled} aria-current={state === 'current' ? 'true' : undefined} aria-label={t('audiobooks.chapter.play', { n, title })}>
        <span className="ab-ch-no" aria-hidden>
          {state === 'current' ? <Equalizer playing={playing} /> : state === 'done' ? <Check size={13} /> : n}
        </span>
        <span className="ab-ch-title">{title}</span>
        <span className="ab-ch-dur">{formatClock(span.endMs - span.startMs)}</span>
        <Play size={13} className="ab-ch-go" aria-hidden />
      </button>
      {state === 'current' && <span className="ab-ch-bar" aria-hidden />}
    </li>
  );
});

// ---- bookmarks -----------------------------------------------------------------------------------

function BookmarkList({ book, spans, focus, onFocused, onError }: { book: AudiobookDetail; spans: ChapterSpan[]; focus: string | null; onFocused: () => void; onError: (e: string | null) => void }) {
  const t = useT();
  const marks = useMemo(() => sortedBookmarks(book.bookmarks), [book.bookmarks]);
  /** Whether it was deleted: a row whose bookmark stays goes on saving its note. */
  const remove = async (b: AudiobookBookmark): Promise<boolean> => {
    onError(null);
    try {
      await audiobooksApi.deleteBookmark(b.id);
      useUi.getState().showNotice({
        text: t('audiobooks.bm.deleted'),
        action: { label: t('audiobooks.bm.undo'), run: () => void audiobooksApi.addBookmark(book.id, b.positionMs, b.note).catch((e: unknown) => onError(audioErrorText(e))) },
      });
      return true;
    } catch (e) {
      onError(audioErrorText(e));
      return false;
    }
  };
  if (marks.length === 0) return <p className="ab-none">{t('audiobooks.bm.empty')}</p>;
  return (
    <ul className="ab-bookmarks">
      {marks.map((b) => (
        <BookmarkRow key={b.id} book={book} mark={b} spans={spans} autoFocus={focus === b.id} onFocused={onFocused} onDelete={(note) => remove({ ...b, note })} onError={onError} />
      ))}
    </ul>
  );
}

function BookmarkRow({ book, mark, spans, autoFocus, onFocused, onDelete, onError }: { book: AudiobookDetail; mark: AudiobookBookmark; spans: ChapterSpan[]; autoFocus: boolean; onFocused: () => void; onDelete: (note: string | null) => Promise<boolean>; onError: (e: string | null) => void }) {
  const t = useT();
  const [note, setNote] = useState(mark.note ?? '');
  const [saving, setSaving] = useState(false);
  const area = useRef<HTMLTextAreaElement>(null);
  // The stored note: the book's details reload a moment after a save, so `mark` lags behind.
  const stored = useRef(mark.note ?? null);
  /** The note as typed, for the delayed save and the save when the row goes. */
  const latest = useRef(note);
  latest.current = note;
  /** Deleted from this row: nothing to save any more. */
  const gone = useRef(false);
  /**
   * Notes this row saved whose details reload may still come: a reload of an earlier save that
   * lands after a later one started brings back older text and must not reset the field (QA2 #14).
   */
  const echoes = useRef<(string | null)[]>([]);
  const chapter = spans[chapterAt(spans, mark.positionMs)];
  useEffect(() => {
    const incoming = mark.note ?? null;
    // The reload after this row's own save brings back what was saved: it must not reset what is
    // being typed meanwhile. A change from elsewhere (undo, another window) is shown.
    if (incoming === stored.current) {
      echoes.current = [];
      return;
    }
    if (echoes.current.includes(incoming)) return;
    stored.current = incoming;
    setNote(incoming ?? '');
  }, [mark.note]);
  useEffect(() => {
    if (!autoFocus) return;
    area.current?.focus();
    area.current?.closest('li')?.scrollIntoView({ block: 'nearest', behavior: reducedMotion() ? 'auto' : 'smooth' });
    onFocused();
  }, [autoFocus, onFocused]);
  const save = async () => {
    // A bookmark being deleted takes its note along (undo restores it): nothing to save (QA2 #14).
    if (gone.current) return;
    const next = latest.current.trim() === '' ? null : latest.current;
    if (stored.current === next) return;
    const before = stored.current;
    stored.current = next;
    echoes.current.push(next);
    setSaving(true);
    try {
      await audiobooksApi.setBookmarkNote(mark.id, next);
      onError(null);
    } catch (e) {
      echoes.current = echoes.current.filter((x) => x !== next);
      stored.current = before;
      // Deleted while the save ran (the blur before the Delete click starts one): not an error.
      if (!gone.current) onError(errorText(e, t));
    } finally {
      setSaving(false);
    }
  };
  // Saved a moment after typing stops, not only on blur.
  useEffect(() => {
    if ((note.trim() === '' ? null : note) === stored.current) return;
    const timer = window.setTimeout(() => void save(), NOTE_SAVE_DELAY_MS);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `save` reads the latest note itself
  }, [note]);
  // The row goes while the note is focused (⌘W, the panel or window closes): no blur comes, so the
  // change is saved here; a failure is said in a notice, the row being gone.
  useEffect(
    () => () => {
      if (gone.current) return;
      const next = latest.current.trim() === '' ? null : latest.current;
      if (next === stored.current) return;
      stored.current = next;
      // The row also goes when the bookmark was deleted elsewhere (undo, another window): no error then.
      void audiobooksApi.setBookmarkNote(mark.id, next).catch((e: unknown) => {
        if (!String(e).includes('not found')) useUi.getState().showNotice({ text: audioErrorText(e), error: true });
      });
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps -- one row is one bookmark (keyed by its id)
    [],
  );
  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      area.current?.blur();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      setNote(stored.current ?? '');
      area.current?.blur();
    }
  };
  const left = AUDIOBOOK_NOTE_MAX - note.length;
  return (
    <li className={`ab-bm${autoFocus ? ' is-new' : ''}`}>
      <button type="button" className="ab-bm-time" onClick={() => void player.play(book.id, mark.positionMs)} disabled={book.parts.some((p) => p.missing)} aria-label={t('audiobooks.bm.play', { time: formatClock(mark.positionMs) })}>
        <Play size={12} aria-hidden />
        <span>{formatClock(mark.positionMs)}</span>
      </button>
      <div className="ab-bm-body">
        {chapter && <span className="ab-bm-chapter">{chapter.title.trim() || t('audiobooks.chapter.untitled', { n: chapter.index + 1 })}</span>}
        <textarea
          ref={area}
          className="ab-bm-note"
          value={note}
          rows={note.includes('\n') || note.length > 70 ? 3 : 1}
          maxLength={AUDIOBOOK_NOTE_MAX}
          placeholder={t('audiobooks.bm.notePlaceholder')}
          aria-label={t('audiobooks.bm.note')}
          aria-busy={saving}
          onChange={(e) => setNote(e.target.value)}
          onBlur={() => void save()}
          onKeyDown={onKey}
        />
        {left < 200 && <span className="ab-bm-left">{t('audiobooks.bm.left', { n: left })}</span>}
      </div>
      <button type="button" className="ab-icon" onClick={() => {
          gone.current = true;
          void onDelete(note.trim() === '' ? null : note).then((deleted) => {
            gone.current = deleted;
          });
        }} aria-label={t('audiobooks.bm.delete')} title={t('audiobooks.bm.delete')}>
        <X size={15} aria-hidden />
      </button>
    </li>
  );
}

// ---- details -------------------------------------------------------------------------------------

function Details({ book, edition }: { book: AudiobookDetail; edition: AudiobookCatalogItem | null }) {
  const t = useT();
  const lang = useSettings((s) => s.uiLang);
  const storage = bookStorage(book);
  const size = storage.storedBytes + storage.inPlaceBytes;
  const formats = [...new Set(book.parts.map((p) => `${p.container.toUpperCase()} · ${p.codec.toUpperCase()}`))].join(', ');
  const date = (ms: number) => new Intl.DateTimeFormat(lang, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(ms));
  const rows: [string, string][] = [
    [t('audiobooks.d.author'), book.author ?? '—'],
    [t('audiobooks.d.lang'), book.lang ? languageName(book.lang, lang) : '—'],
    [t('audiobooks.d.duration'), `${formatDuration(book.totalMs, lang)} (${formatClock(book.totalMs)})`],
    [t('audiobooks.d.chapters'), `${book.chapters.length} · ${t(`audiobooks.src.${book.chapterSource}`)}`],
    [t('audiobooks.d.delivery'), book.parts.length <= 1 ? t('audiobooks.delivery.complete') : t(plural('audiobooks.n.parts', book.parts.length, lang), { n: book.parts.length })],
    [t('audiobooks.d.formats'), formats || '—'],
    [t('audiobooks.d.size'), formatBytes(size, lang)],
    [t('audiobooks.d.storage'), storage.inPlaceBytes === 0 ? t('audiobooks.storage.copied') : storage.storedBytes === 0 ? t('audiobooks.storage.inPlace') : t('audiobooks.storage.mixed')],
    [t('audiobooks.d.edition'), edition ? `${edition.title} (${edition.lang.toUpperCase()})` : t('audiobooks.d.foreign')],
    [t('audiobooks.d.added'), date(book.createdAt)],
    [t('audiobooks.d.lastPlayed'), book.lastPlayedAt != null ? whenPlayed(book.lastPlayedAt, lang) : '—'],
  ];
  return (
    <div className="ab-details">
      <dl className="ab-dl">
        {rows.map(([k, v]) => (
          <div key={k} className="ab-dl-row">
            <dt>{k}</dt>
            <dd>{v}</dd>
          </div>
        ))}
      </dl>
      <h3 className="ab-h3">{t('audiobooks.d.files')}</h3>
      <ol className="ab-files">
        {book.parts.map((p) => (
          <li key={p.partNo} className={p.missing ? 'is-missing' : undefined}>
            <span className="ab-file-name">{p.fileName}</span>
            <span className="ab-file-meta">
              {p.missing && (
                <>
                  <TriangleAlert size={12} aria-hidden /> {t('audiobooks.missing')} ·{' '}
                </>
              )}
              {formatClock(p.durationMs)} · {formatBytes(p.sizeBytes, lang)}
            </span>
          </li>
        ))}
      </ol>
    </div>
  );
}
