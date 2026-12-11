/**
 * Home › Continue: the reading place of another device of the sync file (spec §7.6).
 */
import { useEffect, useState } from 'react';
import { ArrowRight, MonitorSmartphone, X } from 'lucide-react';
import type { WorkInfo } from '../../ipc/api';
import { formatReference, fromCanonId } from '../../core/bibleref';
import { useT } from '../../app/i18n';
import { useLinks, useSettings } from '../../app/store';
import { openPanel, openWork } from '../../app/workspaceApi';
import { dismissOffer, usePlaceOffer } from '../../app/sync/place';
import { relativeTime } from './home';
import './texts';

/**
 * Where another device of the sync file read last (spec §7.6): one quiet row above "Continue",
 * opened only by a click, dismissible.
 */
export function PlaceOfferRow({ works }: { works: () => Promise<WorkInfo[]> }) {
  const t = useT();
  const lang = useSettings((s) => s.uiLang);
  const [offer, dismiss] = usePlaceOffer();
  const [work, setWork] = useState<WorkInfo | null>(null);
  useEffect(() => {
    if (!offer?.workSlug) return setWork(null);
    let alive = true;
    void works().then((all) => alive && setWork(all.find((w) => w.slug === offer.workSlug && w.lang === offer.lang) ?? null));
    return () => {
      alive = false;
    };
  }, [offer?.workSlug, offer?.lang, works]);
  if (!offer || (offer.workSlug && !work) || (!offer.workSlug && offer.canonId == null)) return null;
  const title =
    offer.canonId != null
      ? t('home.offer.verse', { ref: formatReference(offer.canonId, undefined, lang, 'long') })
      : t('home.offer.work', { title: work?.title ?? '' });
  const open = () => {
    dismissOffer(offer); // followed: the offer is done, also before this device's place reaches the file
    if (offer.canonId != null) {
      const v = fromCanonId(offer.canonId);
      useLinks.getState().setPassage('A', { book: v.book, chapter: v.chapter, verse: v.verse });
      openPanel('reader', {}, { reuse: true });
    } else if (work && offer.blockId != null) openWork(work.id, offer.blockId);
    dismiss();
  };
  return (
    <div className="home-offer">
      <button type="button" className="home-offer-go" onClick={open}>
        <span className="home-kind kind-offer" aria-hidden>
          <MonitorSmartphone size={15} />
        </span>
        <span className="home-continue-text">
          <span className="home-continue-title">{title}</span>
          <span className="home-continue-sub">
            {t('home.offer.from', { device: offer.deviceName })}
            {offer.edition && offer.canonId != null ? ` · ${offer.edition}` : ''}
            {offer.updatedAt > 0 ? ` · ${relativeTime(offer.updatedAt, lang)}` : ''}
          </span>
        </span>
        <ArrowRight size={14} className="home-go" aria-hidden />
      </button>
      <button type="button" className="home-offer-x" aria-label={t('home.offer.dismiss')} title={t('home.offer.dismiss')} onClick={dismiss}>
        <X size={14} aria-hidden />
      </button>
    </div>
  );
}
