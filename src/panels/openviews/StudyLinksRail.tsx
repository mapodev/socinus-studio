/**
 * Context rail section "Atlas, synopsis, topics" (V040 features 7–10): the places named in the
 * verse, its synopsis section, its Nave topics and the OT quotation it holds or is quoted in, each
 * opening its panel. Nothing without the open data package or without any link.
 */
import './texts';
import './openviews.css';
import { useEffect, useState } from 'react';
import { useT } from '../../app/i18n';
import { useSettings, type LinkGroup } from '../../app/store';
import { showPassageIn } from '../../app/contextmenu/common';
import { openPanel } from '../../app/workspaceApi';
import { inTauri } from '../../ipc/api';
import { openViewsApi, type StudyLinks } from '../../ipc/openviews';
import { readingLabel } from '../plans/plans';
import { passageOf } from '../work/refs';

/** Opens a study panel: in the link group at the verse, else unlinked with the item selected. */
function show(kind: string, canonId: number, group: LinkGroup | null, params: Record<string, unknown>): void {
  if (group) showPassageIn(kind, group, passageOf(canonId, canonId), params);
  else openPanel(kind, { ...params, group: null });
}

export function StudyLinksRail({ canonId, group, className }: { canonId: number | null; group: LinkGroup | null; className?: string }) {
  const t = useT();
  const lang = useSettings((s) => s.uiLang);
  const [links, setLinks] = useState<StudyLinks | null>(null);

  useEffect(() => {
    if (canonId == null || !inTauri()) return;
    let live = true;
    openViewsApi
      .links(canonId)
      .then((l) => live && setLinks(l))
      .catch(() => live && setLinks(null));
    return () => {
      live = false;
    };
  }, [canonId]);

  if (canonId == null || !links?.available) return null;
  const { places, placesTotal, sections, topics, topicsTotal, quotes } = links;
  if (placesTotal === 0 && sections.length === 0 && topicsTotal === 0 && quotes.length === 0) return null;
  const rest = (shown: number, total: number) => (total > shown ? <span className="cx-muted">{t('ov.rail.andMore', { n: total - shown })}</span> : null);

  return (
    <section className={className}>
      <h3 className="cx-sec-title">{t('ov.rail.title')}</h3>
      {placesTotal > 0 && (
        <div className="ov-rail-row">
          <span className="ov-rail-label">{t('ov.rail.places')}</span>
          {places.map((p) => (
            <button key={p.id} type="button" className="cx-link" onClick={() => show('atlas', canonId, group, { place: p.id, socinian: null })}>
              {p.name}
            </button>
          ))}
          {rest(places.length, placesTotal)}
        </div>
      )}
      {sections.length > 0 && (
        <div className="ov-rail-row">
          <span className="ov-rail-label">{t('ov.rail.synopsis')}</span>
          {sections.map((s) => (
            <button key={s.id} type="button" className="cx-link" onClick={() => show('synopsis', canonId, group, { harmony: s.harmony, section: s.id })}>
              {s.no} · {s.title}
            </button>
          ))}
        </div>
      )}
      {topicsTotal > 0 && (
        <div className="ov-rail-row">
          <span className="ov-rail-label">{t('ov.rail.topics')}</span>
          {topics.map((x) => (
            <button key={x.id} type="button" className="cx-link" onClick={() => show('topical', canonId, group, { topic: x.id, query: '' })}>
              {x.topic}
            </button>
          ))}
          {rest(topics.length, topicsTotal)}
        </div>
      )}
      {quotes.length > 0 && (
        <div className="ov-rail-row">
          <span className="ov-rail-label">{t('ov.rail.quotes')}</span>
          {quotes.map((q) => (
            <button key={q.id} type="button" className="cx-link" onClick={() => show('quotes', canonId, group, { quote: q.id })}>
              {readingLabel([q.ntFrom, q.ntTo], lang)} ← {q.otRefs.map((r) => readingLabel(r, lang)).join('; ')}
            </button>
          ))}
        </div>
      )}
    </section>
  );
}
