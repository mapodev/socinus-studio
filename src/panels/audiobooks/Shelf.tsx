/**
 * The shelf of the audiobooks panel (plan 1.0.0 AB3): the newer places of other devices (AB4,
 * "continue at chapter 12, 3:10"), "continue listening" with the book last played, then every book
 * as a card with its cover, progress and when it was last played; search and order. Without books:
 * what can be imported and how.
 */
import { useMemo, useState, type CSSProperties } from 'react';
import { FolderOpen, Headphones, Pause, Play, Search, TriangleAlert, Upload } from 'lucide-react';
import { plural, useT } from '../../app/i18n';
import { useSettings } from '../../app/store';
import { formatClock, fraction, remainingAt, whenPlayed } from '../../app/audio/format';
import { pickAudiobookFiles, pickAudiobookFolder } from '../../app/audio/imports';
import { player, useAudio, useLivePosition } from '../../app/audio/store';
import type { AudiobookItem, AudiobookOffer } from '../../ipc/api';
import { OfferCard } from './Offer';
import { bookState, continueBook, filterBooks, SHELF_ORDERS, sortBooks, type ShelfOrder } from './model';
import { Cover, Equalizer, Progress } from './ui';
import './panelTexts';

interface ShelfProps {
  books: AudiobookItem[];
  /** Newer places of other devices (AB4), already without the book playing. */
  offers: AudiobookOffer[];
  order: ShelfOrder;
  onOrder: (o: ShelfOrder) => void;
  onOpen: (id: string) => void;
}

export function Shelf({ books, offers, order, onOrder, onOpen }: ShelfProps) {
  const t = useT();
  const lang = useSettings((s) => s.uiLang);
  const [query, setQuery] = useState('');
  const shown = useMemo(() => sortBooks(filterBooks(books, query), order, lang), [books, query, order, lang]);
  const next = useMemo(() => continueBook(books), [books]);

  if (books.length === 0) return <EmptyShelf />;
  return (
    <div className="ab-shelf">
      {!query &&
        offers.map((o, i) => {
          const book = books.find((b) => b.id === o.audiobookId);
          return book ? <OfferCard key={`${o.audiobookId}:${o.updatedAt}`} offer={o} book={book} index={i} onOpenBook={onOpen} /> : null;
        })}
      {next && !query && <ContinueCard book={next} onOpen={onOpen} />}
      <div className="ab-shelf-bar">
        <label className="ab-search">
          <Search size={14} aria-hidden />
          <input type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t('audiobooks.shelf.search')} aria-label={t('audiobooks.shelf.search')} />
        </label>
        <label className="ab-order">
          <span className="sr-only">{t('audiobooks.shelf.order')}</span>
          <select value={order} onChange={(e) => onOrder(e.target.value as ShelfOrder)} aria-label={t('audiobooks.shelf.order')}>
            {SHELF_ORDERS.map((o) => (
              <option key={o} value={o}>
                {t(`audiobooks.order.${o}`)}
              </option>
            ))}
          </select>
        </label>
        <span className="ab-count">{t(plural('audiobooks.n.books', shown.length, lang), { n: shown.length })}</span>
      </div>
      {shown.length === 0 ? (
        <p className="ab-none">{t('audiobooks.shelf.none', { q: query.trim() })}</p>
      ) : (
        <ul className="ab-grid">
          {shown.map((b, i) => (
            <BookCard key={b.id} book={b} index={i} onOpen={onOpen} />
          ))}
        </ul>
      )}
    </div>
  );
}

/** The loaded book's live position, or the stored one; `ended`: the player stopped at its end. */
function useBookPosition(book: AudiobookItem): { position: number; loaded: boolean; playing: boolean; ended: boolean; rate: number } {
  const loaded = useAudio((s) => s.player?.id === book.id);
  const playing = useAudio((s) => s.player?.id === book.id && s.player.status === 'playing');
  const ended = useAudio((s) => s.player?.id === book.id && s.player.status === 'finished');
  const rate = useAudio((s) => (s.player?.id === book.id ? s.player.rate : book.rate));
  const live = useLivePosition(loaded ? 1000 : 60_000);
  return { position: loaded ? live : book.positionMs, loaded, playing, ended, rate };
}

function BookCard({ book, index, onOpen }: { book: AudiobookItem; index: number; onOpen: (id: string) => void }) {
  const t = useT();
  const lang = useSettings((s) => s.uiLang);
  const { position, loaded, playing, ended, rate } = useBookPosition(book);
  const state = bookState(book);
  const done = ended || (state === 'finished' && !loaded);
  const heard = done ? 1 : fraction(position, book.totalMs);
  const meta = book.missing
    ? t('audiobooks.missing')
    : done
      ? t('audiobooks.state.finished')
      : state === 'new' && !loaded
        ? t('audiobooks.state.new')
        : t('audio.np.left', { time: formatClock(remainingAt(book.totalMs, position, rate)) });
  return (
    <li className={`ab-card${loaded ? ' is-loaded' : ''}${book.missing ? ' is-missing' : ''}`} style={{ '--i': Math.min(index, 16) } as CSSProperties}>
      <button type="button" className="ab-card-open" onClick={() => onOpen(book.id)}>
        <span className="ab-card-art">
          <Cover book={book} title={book.title} className="ab-card-cover" />
          {heard > 0 && <Progress value={heard} className="ab-card-progress" />}
        </span>
        <span className="ab-card-title">{book.title}</span>
        {book.author && <span className="ab-card-author">{book.author}</span>}
        <span className={`ab-card-meta${state === 'new' && !loaded ? ' is-new' : ''}`}>
          {book.missing && <TriangleAlert size={11} aria-hidden />}
          {loaded && <Equalizer playing={playing} />}
          {meta}
          {book.lastPlayedAt != null && !book.missing && <span className="ab-card-when"> · {whenPlayed(book.lastPlayedAt, lang)}</span>}
        </span>
      </button>
      {!book.missing && (
        <button
          type="button"
          className="ab-card-play"
          onClick={() => void (loaded ? player.toggle() : player.play(book.id))}
          aria-label={t(playing ? 'audio.np.pause' : 'audiobooks.playBook', { title: book.title })}
        >
          {playing ? <Pause size={18} aria-hidden /> : <Play size={18} aria-hidden className="ab-play-i" />}
        </button>
      )}
    </li>
  );
}

function ContinueCard({ book, onOpen }: { book: AudiobookItem; onOpen: (id: string) => void }) {
  const t = useT();
  const lang = useSettings((s) => s.uiLang);
  const { position, loaded, playing, rate } = useBookPosition(book);
  const heard = fraction(position, book.totalMs);
  return (
    <section className="ab-continue" aria-label={t('audiobooks.continue')}>
      <Cover book={book} title={book.title} className="ab-continue-cover" />
      <div className="ab-continue-text">
        <span className="ab-eyebrow">{t('audiobooks.continue')}</span>
        <button type="button" className="ab-continue-title" onClick={() => onOpen(book.id)}>
          {book.title}
        </button>
        {book.author && <span className="ab-continue-author">{book.author}</span>}
        <Progress value={heard} className="ab-continue-progress" label={t('audiobooks.heard', { pct: Math.round(heard * 100) })} />
        <span className="ab-continue-meta">
          {t('audiobooks.heard', { pct: Math.round(heard * 100) })} · {t('audio.np.left', { time: formatClock(remainingAt(book.totalMs, position, rate)) })}
          {book.lastPlayedAt != null && <> · {whenPlayed(book.lastPlayedAt, lang)}</>}
        </span>
      </div>
      <button type="button" className="ab-continue-play" onClick={() => void (loaded ? player.toggle() : player.play(book.id))}>
        {playing ? <Pause size={18} aria-hidden /> : <Play size={18} aria-hidden />}
        <span>{t(playing ? 'audio.np.pause' : 'audiobooks.resume')}</span>
      </button>
    </section>
  );
}

function EmptyShelf() {
  const t = useT();
  return (
    <div className="ab-empty">
      <span className="ab-empty-art" aria-hidden>
        <Headphones size={34} />
      </span>
      <h2 className="ab-empty-title">{t('audiobooks.empty.title')}</h2>
      <p className="ab-empty-text">{t('audiobooks.empty.text')}</p>
      <div className="ab-empty-actions">
        <button type="button" className="ab-btn ab-btn-primary" onClick={() => void pickAudiobookFiles()}>
          <Upload size={15} aria-hidden /> {t('audiobooks.import.files')}
        </button>
        <button type="button" className="ab-btn" onClick={() => void pickAudiobookFolder()}>
          <FolderOpen size={15} aria-hidden /> {t('audiobooks.import.folder')}
        </button>
      </div>
      <p className="ab-empty-hint">{t('audiobooks.empty.drop')}</p>
    </div>
  );
}
