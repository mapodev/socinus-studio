/**
 * "On air" in the interpretation timeline (Live package S7): the verse's voices through the
 * centuries as a timeline segment — church fathers by author and year, Socinian voices by author,
 * work and year — with the first Socinian voice as the focus. Labels only: never an excerpt, a
 * father's quote, footnote or note (protected or third-party text).
 */
import { addTexts, translate, type UiLang } from '../../app/i18n';
import { useSettings } from '../../app/store';
import type { VerseTimeline } from '../../ipc/timeline';
import { OnAirButton } from '../../live/content/OnAirButton';
import { LiveDragHandle } from '../onair/DragHandle';
import { MAX_TIMELINE_EVENTS, newId, type RunTimeline, type RunTimelineEvent } from '../../live/scene/model';
import { refLabel } from '../work/refs';
import { datedVoices, groupFathers } from './model';

addTexts({
  de: { 'live.timeline.title': '{ref} durch die Jahrhunderte' },
  en: { 'live.timeline.title': '{ref} through the centuries' },
  pl: { 'live.timeline.title': '{ref} przez wieki' },
});

/** Fewest events a segment is offered with. */
export const MIN_SEGMENT_EVENTS = 2;

/**
 * The timeline entry of a verse's voices: fathers (author, earliest year) and dated Socinian voices
 * (author and work, year of the work or the author's death), oldest first, at most 12 around the
 * first Socinian voice (the focus; the last event without one). Null below two events.
 */
export function verseTimelineEntry(view: Pick<VerseTimeline, 'canonId' | 'fathers' | 'voices'>, lang: UiLang): RunTimeline | null {
  const events: (RunTimelineEvent & { socinian: boolean })[] = [];
  for (const f of groupFathers(view.fathers)) events.push({ year: f.year, label: f.author, socinian: false });
  const seen = new Set<string>();
  for (const { voice, date } of datedVoices(view.voices)) {
    const year = date.kind === 'work' ? date.year : date.kind === 'life' ? date.died : null;
    const label = [voice.author, voice.workTitle].filter(Boolean).join(', ');
    if (year == null || !label || seen.has(label)) continue;
    seen.add(label);
    events.push({ year, label, socinian: true });
  }
  if (events.length < MIN_SEGMENT_EVENTS) return null;
  events.sort((a, b) => a.year - b.year);
  const first = events.findIndex((e) => e.socinian);
  const focus = first >= 0 ? first : events.length - 1;
  const start = Math.min(Math.max(0, focus - Math.floor(MAX_TIMELINE_EVENTS / 2)), Math.max(0, events.length - MAX_TIMELINE_EVENTS));
  const kept = events.slice(start, start + MAX_TIMELINE_EVENTS);
  return {
    id: newId(),
    kind: 'timeline',
    title: translate(lang, 'live.timeline.title', { ref: refLabel(view.canonId, view.canonId, lang) }),
    events: kept.map(({ year, label }) => ({ year, label })),
    focus: focus - start,
  };
}

export function TimelineOnAir({ view }: { view: VerseTimeline | null }) {
  const lang = useSettings((s) => s.uiLang);
  const entry = view ? verseTimelineEntry(view, lang) : null;
  // Built again for every send and drag: each entry of the run sheet has its own id.
  const fresh = () => {
    const e = view ? verseTimelineEntry(view, lang) : null;
    return e ? [e] : [];
  };
  return (
    <>
      <OnAirButton build={fresh} disabled={!entry} />
      {entry ? <LiveDragHandle label={entry.title} entries={fresh} /> : null}
    </>
  );
}
