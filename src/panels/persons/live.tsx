/**
 * "On air" in the history panel (Live package S7): the open person as a person card (portrait or
 * monogram, life dates, the app's own summary as the role) and, from the button's menu, the
 * person's life as a timeline segment. Free data of the app only.
 */
import { addTexts, translate, useT, type UiLang } from '../../app/i18n';
import { useSettings } from '../../app/store';
import { sentenceCut } from '../../live/content/from/word';
import { OnAirButton, sendEntries, type OnAirExtra } from '../../live/content/OnAirButton';
import { LiveDragHandle } from '../onair/DragHandle';
import { MAX_RUN_TITLE, MAX_TIMELINE_EVENTS, newId, type RunPerson, type RunTimeline } from '../../live/scene/model';
import { eventsForPerson, eventYear, lifeSpan, portraitOf, type Person } from './history';

addTexts({
  de: { 'live.persons.timeline': 'Lebenslauf auf den Stream', 'live.persons.timelineTitle': '{name}: Lebenslauf' },
  en: { 'live.persons.timeline': 'Life on the stream as a timeline', 'live.persons.timelineTitle': '{name}: a life' },
  pl: { 'live.persons.timeline': 'Życiorys na stream jako oś czasu', 'live.persons.timelineTitle': '{name}: życiorys' },
});

/** The person card's entry: name, life dates, the summary as the role, the portrait id when one is shipped. */
export function personEntry(p: Person, lang: UiLang): RunPerson {
  return {
    id: newId(),
    kind: 'person',
    name: p.name[lang],
    dates: lifeSpan(p, lang),
    role: sentenceCut(p.summary[lang], MAX_RUN_TITLE),
    portrait: portraitOf(p.id) ? p.id : null,
  };
}

/** Fewest events a timeline segment is offered with. */
export const MIN_TIMELINE_EVENTS = 3;

/** The person's events as a timeline segment (at most 12; the focus in the middle); null below three. */
export function personTimeline(p: Person, lang: UiLang): RunTimeline | null {
  const all = eventsForPerson(p.id);
  if (all.length < MIN_TIMELINE_EVENTS) return null;
  const start = Math.max(0, Math.floor((all.length - MAX_TIMELINE_EVENTS) / 2));
  const events = all.slice(start, start + MAX_TIMELINE_EVENTS);
  return {
    id: newId(),
    kind: 'timeline',
    title: translate(lang, 'live.persons.timelineTitle', { name: p.name[lang] }),
    events: events.map((e) => ({ year: e.year, label: eventLabel(e.title[lang], eventYear(e, lang), e.year) })),
    focus: Math.floor((events.length - 1) / 2),
  };
}

/** An event's label; a year label that differs from the year ("um 1560") goes in front. */
function eventLabel(title: string, yearLabel: string, year: number): string {
  return yearLabel !== String(year) ? `${yearLabel}: ${title}` : title;
}

export function PersonsOnAir({ person }: { person: Person | undefined }) {
  const t = useT();
  const lang = useSettings((s) => s.uiLang);
  const extras = (): OnAirExtra[] => {
    const timeline = person ? personTimeline(person, lang) : null;
    return [{ id: 'timeline', label: t('live.persons.timeline'), enabled: timeline != null, run: () => void sendEntries(() => (timeline ? [timeline] : []), 'show') }];
  };
  return (
    <>
      <OnAirButton build={() => (person ? [personEntry(person, lang)] : [])} extras={extras} disabled={!person} />
      {person ? <LiveDragHandle label={person.name[lang]} entries={() => [personEntry(person, lang)]} /> : null}
    </>
  );
}
