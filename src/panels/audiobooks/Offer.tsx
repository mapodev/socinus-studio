/**
 * "Continue at chapter 12, 3:10" (plan 1.0.0 AB4, acceptance 14): another device has a newer place
 * of a book held here. "Continue there" plays from that place; "Stay here" keeps this device's
 * place and declines the offer until a newer place arrives (`audiobook_offer_decline`; nothing is
 * written for the other devices). Shown on the shelf for every book with an offer and on the
 * book's page.
 */
import { useState, type CSSProperties } from 'react';
import { MonitorSmartphone, Play } from 'lucide-react';
import { useT } from '../../app/i18n';
import { useSettings } from '../../app/store';
import { formatClock, formatRate, whenPlayed } from '../../app/audio/format';
import { audioErrorText, player, useAudio } from '../../app/audio/store';
import { audiobooksApi, type AudiobookItem, type AudiobookOffer } from '../../ipc/api';
import { Cover } from './ui';
import './panelTexts';

interface OfferCardProps {
  offer: AudiobookOffer;
  /** The book, for its cover and title (the shelf); none on the book's own page. */
  book?: AudiobookItem | null;
  /** Position in a list (staggered entrance). */
  index?: number;
  onOpenBook?: (id: string) => void;
}

/** The offers to show: not for the book playing right now (its own place is about to be newer). */
export function visibleOffers(offers: readonly AudiobookOffer[], playingId: string | null): AudiobookOffer[] {
  return offers.filter((o) => o.audiobookId !== playingId);
}

export function OfferCard({ offer, book, index = 0, onOpenBook }: OfferCardProps) {
  const t = useT();
  const lang = useSettings((s) => s.uiLang);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const loadedRate = useAudio((s) => (s.player?.id === offer.audiobookId ? s.player.rate : null));
  const place = t('audiobooks.offer.at', {
    n: offer.chapterIndex + 1,
    time: formatClock(offer.chapterOffsetMs),
  });
  const from = offer.device ? t('audiobooks.offer.from', { device: offer.device }) : t('audiobooks.offer.fromOther');

  const run = async (f: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await f();
    } catch (e) {
      setError(audioErrorText(e));
    } finally {
      setBusy(false);
    }
  };
  const go = () =>
    run(async () => {
      // A failed start says so itself (the player's notice): no speed change after it, no second notice.
      if (!(await player.play(offer.audiobookId, offer.positionMs))) return;
      // a book already loaded keeps its speed on a seek: take the other device's
      if (loadedRate != null && Math.abs(loadedRate - offer.rate) > 0.001) await player.rate(offer.rate);
    });
  const stay = () => run(() => audiobooksApi.declineOffer(offer.audiobookId, offer.updatedAt));

  return (
    <section className="ab-offer" style={{ '--i': index } as CSSProperties} aria-label={t('audiobooks.offer.label')}>
      <span className="ab-offer-glow" aria-hidden />
      {book ? (
        <button type="button" className="ab-offer-cover" onClick={() => onOpenBook?.(book.id)} aria-label={book.title} tabIndex={-1}>
          <Cover book={book} title={book.title} className="ab-offer-art" />
        </button>
      ) : (
        <span className="ab-offer-icon" aria-hidden>
          <MonitorSmartphone size={20} />
        </span>
      )}
      <div className="ab-offer-text">
        <span className="ab-offer-from">
          {book && <MonitorSmartphone size={13} aria-hidden />}
          {from} · {whenPlayed(offer.updatedAt, lang)}
          {Math.abs(offer.rate - 1) > 0.001 && ` · ${formatRate(offer.rate, lang)}`}
        </span>
        {book && (
          <button type="button" className="ab-offer-title" onClick={() => onOpenBook?.(book.id)}>
            {book.title}
          </button>
        )}
        <span className="ab-offer-place">
          {place}
          {offer.chapterTitle && <span className="ab-offer-chapter"> – {offer.chapterTitle}</span>}
        </span>
        {error && (
          <span className="ab-error ab-offer-error" role="alert">
            {error}
          </span>
        )}
      </div>
      <div className="ab-offer-actions">
        <button type="button" className="ab-btn ab-btn-primary" onClick={() => void go()} disabled={busy}>
          <Play size={15} aria-hidden /> {t('audiobooks.offer.continue')}
        </button>
        <button type="button" className="ab-btn" onClick={() => void stay()} disabled={busy}>
          {t('audiobooks.offer.stay')}
        </button>
      </div>
    </section>
  );
}
