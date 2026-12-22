/**
 * Persons & history panel (FEATURES L53, L74): life pictures of the library's authors with portrait
 * (where a public-domain one exists, else a monogram), dates, biography, significance, works,
 * places and their events; a timeline of the movement; a schematic map without a map service.
 * Params: `personId` (person page), `view` ('persons' | 'timeline' | 'map'), `placeId` (map).
 */
import { useEffect, useState } from 'react';
import { ArrowLeft, BookText, Users } from 'lucide-react';
import { api, inTauri, type WorkInfo } from '../../ipc/api';
import { useT, type UiLang } from '../../app/i18n';
import { useSettings } from '../../app/store';
import { openWork } from '../../app/workspaceApi';
import { PanelHeader } from '../PanelHeader';
import type { PanelProps } from '../registry';
import {
  MAP, PERSONS, PLACES, TIMELINE, editionFor, eventYear, eventsForPerson, eventsForPlace, lifeEventText, lifeSpan, paragraphs, personById,
  personsAt, placeById, portraitOf, type Person, type TimelineEvent,
} from './history';
import './texts';
import './persons.css';
import { FIND_ROOT } from '../../app/find/registry';
import { PersonsOnAir } from './live';

type View = 'persons' | 'timeline' | 'map';

let worksCache: Promise<WorkInfo[]> | null = null;
const libraryWorks = () => (worksCache ??= inTauri() ? api.listWorks().catch(() => []) : Promise.resolve([]));

function useWorks(): WorkInfo[] {
  const [works, setWorks] = useState<WorkInfo[]>([]);
  useEffect(() => {
    let alive = true;
    void libraryWorks().then((w) => alive && setWorks(w));
    return () => {
      alive = false;
    };
  }, []);
  return works;
}

function Avatar({ person, size }: { person: Person; size: 'thumb' | 'header' }) {
  const portrait = portraitOf(person.id);
  const [failed, setFailed] = useState(false);
  if (portrait && !failed) {
    return <img className={`person-${size}`} src={size === 'thumb' ? portrait.thumb : portrait.header} alt="" onError={() => setFailed(true)} />;
  }
  return (
    <span className={`person-${size} person-monogram`} aria-hidden>
      {person.initials}
    </span>
  );
}

/** Schematic map; `highlight` places are emphasised, `selected` is ringed. */
function HistoryMap({ highlight, selected, onSelect, lang }: { highlight?: readonly string[]; selected?: string | null; onSelect: (id: string) => void; lang: UiLang }) {
  const t = useT();
  return (
    <svg className="history-map" viewBox={`0 0 ${MAP.width} ${MAP.height}`} role="img" aria-label={t('persons.map')}>
      <rect className="map-land" x={0} y={0} width={MAP.width} height={MAP.height} />
      {MAP.seas.map((d, i) => (
        <path key={`s${i}`} className="map-sea" d={d} />
      ))}
      {MAP.islands.map((d, i) => (
        <path key={`i${i}`} className="map-land" d={d} />
      ))}
      {MAP.rivers.map((d, i) => (
        <path key={`r${i}`} className="map-river" d={d} />
      ))}
      {PLACES.map((p) => {
        const on = !highlight || highlight.includes(p.id);
        const cls = `map-place${on ? ' on' : ''}${selected === p.id ? ' selected' : ''}`;
        return (
          <g key={p.id} className={cls} onClick={() => onSelect(p.id)} role="button" aria-label={p.name[lang]} tabIndex={0}
            onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && onSelect(p.id)}>
            <circle cx={p.x} cy={p.y} r={selected === p.id ? 9 : 6} />
            <text x={p.side === 'left' ? p.x - 12 : p.x + 12} y={p.y + 5} textAnchor={p.side === 'left' ? 'end' : 'start'}>
              {p.name[lang]}
            </text>
          </g>
        );
      })}
    </svg>
  );
}

function EventList({ events, lang, onPerson }: { events: readonly TimelineEvent[]; lang: UiLang; onPerson: (id: string) => void }) {
  return (
    <ol className="history-events">
      {events.map((e) => (
        <li key={e.id}>
          <span className="history-year">{eventYear(e, lang)}</span>
          <div>
            <h4>{e.title[lang]}</h4>
            <p>{e.text[lang]}</p>
            {e.persons.length > 0 && (
              <span className="person-chips">
                {e.persons.map((id) => {
                  const p = personById(id);
                  return p ? (
                    <button key={id} type="button" className="person-chip" onClick={() => onPerson(id)}>
                      {p.name[lang]}
                    </button>
                  ) : null;
                })}
              </span>
            )}
          </div>
        </li>
      ))}
    </ol>
  );
}

function PersonPage({ person, onBack, onPerson, onPlace }: { person: Person; onBack: () => void; onPerson: (id: string) => void; onPlace: (id: string) => void }) {
  const t = useT();
  const lang = useSettings((s) => s.uiLang);
  const works = useWorks();
  const portrait = portraitOf(person.id);
  const born = lifeEventText(person.born, lang);
  const died = lifeEventText(person.died, lang);
  const editions = person.works.map((slug) => editionFor(works, slug, lang)).filter((w): w is WorkInfo => w !== undefined);
  const events = eventsForPerson(person.id);
  return (
    <article className="person-page" data-person={person.id}>
      <button type="button" className="history-link" onClick={onBack}>
        <ArrowLeft size={14} /> {t('persons.back')}
      </button>
      <header className="person-head">
        <figure className="person-portrait">
          <Avatar person={person} size="header" />
          {portrait && (
            <figcaption>
              {portrait.technique[lang]}, {portrait.date}. Rijksmuseum Amsterdam, {portrait.objectNumber} ({t('persons.publicDomain')})
            </figcaption>
          )}
        </figure>
        <div className="person-head-text">
          <h2>{person.name[lang]}</h2>
          <p className="person-span">{lifeSpan(person, lang)}</p>
          <p className="person-summary">{person.summary[lang]}</p>
          <p className="muted small">{person.otherNames}</p>
          <dl className="person-dates">
            <dt>{t('persons.born')}</dt>
            <dd>{born ?? t('persons.unknown')}</dd>
            <dt>{t('persons.died')}</dt>
            <dd>{died ?? t('persons.unknown')}</dd>
          </dl>
        </div>
      </header>
      <section>
        <h3 className="history-h">{t('persons.life')}</h3>
        {paragraphs(person.bio[lang]).map((p, i) => (
          <p key={i} className="person-text">
            {p}
          </p>
        ))}
      </section>
      <section>
        <h3 className="history-h">{t('persons.significance')}</h3>
        {paragraphs(person.significance[lang]).map((p, i) => (
          <p key={i} className="person-text">
            {p}
          </p>
        ))}
      </section>
      {editions.length > 0 && (
        <section>
          <h3 className="history-h">{t('persons.works')}</h3>
          <ul className="person-works">
            {editions.map((w) => (
              <li key={w.id}>
                <button type="button" onClick={() => openWork(w.id)}>
                  <BookText size={14} aria-hidden />
                  <span>{w.title}</span>
                  <span className="muted small">{w.lang.toUpperCase()}</span>
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}
      {person.places.length > 0 && (
        <section>
          <h3 className="history-h">{t('persons.places')}</h3>
          <HistoryMap highlight={person.places} onSelect={onPlace} lang={lang} />
          <span className="person-chips">
            {person.places.map((id) => {
              const p = placeById(id);
              return p ? (
                <button key={id} type="button" className="person-chip" onClick={() => onPlace(id)}>
                  {p.name[lang]}
                </button>
              ) : null;
            })}
          </span>
        </section>
      )}
      {events.length > 0 && (
        <section>
          <h3 className="history-h">{t('persons.timeline')}</h3>
          <EventList events={events} lang={lang} onPerson={onPerson} />
        </section>
      )}
    </article>
  );
}

export function PersonsPanel(props: PanelProps) {
  const t = useT();
  const lang = useSettings((s) => s.uiLang);
  const personId = typeof props.params.personId === 'string' ? props.params.personId : null;
  const placeId = typeof props.params.placeId === 'string' ? props.params.placeId : null;
  const view: View = props.params.view === 'timeline' || props.params.view === 'map' ? props.params.view : 'persons';
  const nav = (next: { personId?: string | null; view?: View; placeId?: string | null }) =>
    props.api.updateParameters({ ...props.params, personId: null, placeId: null, ...next });
  const person = personId ? personById(personId) : undefined;
  const place = placeId ? placeById(placeId) : undefined;
  const openPerson = (id: string) => nav({ personId: id, view });
  const openPlace = (id: string) => nav({ view: 'map', placeId: id });

  return (
    <div className="panel persons">
      <PanelHeader props={props}>
        <Users size={15} aria-hidden />
        <span className="panel-title">{t('panel.persons')}</span>
        <PersonsOnAir person={person} />
      </PanelHeader>
      <div className="persons-scroll" {...FIND_ROOT}>
        <div className="persons-page">
          {person ? (
            <PersonPage person={person} onBack={() => nav({ view })} onPerson={openPerson} onPlace={openPlace} />
          ) : (
            <>
              <div className="history-tabs" role="tablist">
                {(['persons', 'timeline', 'map'] as View[]).map((v) => (
                  <button key={v} type="button" role="tab" aria-selected={view === v} onClick={() => nav({ view: v })}>
                    {t(`persons.tab.${v}`)}
                  </button>
                ))}
              </div>
              {view === 'persons' && (
                <ul className="person-list">
                  {PERSONS.map((p) => (
                    <li key={p.id}>
                      <button type="button" onClick={() => openPerson(p.id)} data-person={p.id}>
                        <Avatar person={p} size="thumb" />
                        <span className="person-list-text">
                          <span className="person-list-name">{p.name[lang]}</span>
                          <span className="muted small">{lifeSpan(p, lang)}</span>
                          <span className="person-list-summary">{p.summary[lang]}</span>
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
              {view === 'timeline' && <EventList events={TIMELINE} lang={lang} onPerson={openPerson} />}
              {view === 'map' && (
                <div className="history-map-view">
                  <HistoryMap selected={placeId} onSelect={(id) => nav({ view: 'map', placeId: id })} lang={lang} />
                  <p className="muted small">{t('persons.mapNote')}</p>
                  {place ? (
                    <section className="place-info">
                      <h3>{place.name[lang]}</h3>
                      <p>{place.text[lang]}</p>
                      <span className="person-chips">
                        {personsAt(place.id).map((p) => (
                          <button key={p.id} type="button" className="person-chip" onClick={() => openPerson(p.id)}>
                            {p.name[lang]}
                          </button>
                        ))}
                      </span>
                      <EventList events={eventsForPlace(place.id)} lang={lang} onPerson={openPerson} />
                    </section>
                  ) : (
                    <p className="muted">{t('persons.mapChoose')}</p>
                  )}
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
