/**
 * Topic paths panel (FEATURES L25): the six guided paths of Socinus Bible. A path shows its leading
 * question and introduction, then the stations in order: Bible passages (open in the reader), why
 * the station stands there, and the work passage that expounds it (opens the work at that block).
 */
import { useEffect, useState } from 'react';
import { ArrowLeft, ArrowRight, BookText, Signpost } from 'lucide-react';
import { inTauri, locateApi, type LocatedWork } from '../../ipc/api';
import { addTexts, useT } from '../../app/i18n';
import { useSettings } from '../../app/store';
import { openWork } from '../../app/workspaceApi';
import { PanelHeader } from '../PanelHeader';
import type { PanelProps } from '../registry';
import { openReading } from '../plans/openReading';
import { readingLabel } from '../plans/plans';
import { TOPIC_PATHS, pathById, stationLocator, type TopicPath } from './topics';
import './topics.css';

addTexts({
  de: {
    'panel.topics': 'Themenpfade',
    'topics.intro': 'Geführte Wege durch die Kernfragen der sozinianischen Lehre. Jede Station führt zu Bibelstellen und zu der Stelle in einem Werk, die sie auslegt.',
    'topics.stations': '{n} Stationen',
    'topics.back': 'Alle Themenpfade',
    'topics.station': 'Station {n}',
    'topics.workMissing': 'Diese Werkstelle fehlt im Inhaltspaket.',
    'topics.source': 'Die Stationen folgen den Themenseiten von sozinianismus.de.',
  },
  en: {
    'panel.topics': 'Topic paths',
    'topics.intro': 'Guided ways through the core questions of Socinian teaching. Each station leads to Bible passages and to the passage in a work that expounds them.',
    'topics.stations': '{n} stations',
    'topics.back': 'All topic paths',
    'topics.station': 'Station {n}',
    'topics.workMissing': 'This work passage is missing from the content package.',
    'topics.source': 'The stations follow the topic pages of socinianism.com.',
  },
  pl: {
    'panel.topics': 'Ścieżki tematyczne',
    'topics.intro': 'Prowadzone drogi przez kluczowe pytania nauki socyniańskiej. Każda stacja prowadzi do miejsc w Biblii i do miejsca w dziele, które je objaśnia.',
    'topics.stations': 'Stacje: {n}',
    'topics.back': 'Wszystkie ścieżki',
    'topics.station': 'Stacja {n}',
    'topics.workMissing': 'Tego miejsca w dziele brak w pakiecie treści.',
    'topics.source': 'Stacje odpowiadają stronom tematycznym socynianizm.pl.',
  },
});

/** Work passages of all stations of a path (one call), `undefined` while loading. */
function useStationWorks(path: TopicPath | undefined): (LocatedWork | null)[] | undefined {
  const lang = useSettings((s) => s.uiLang);
  const [works, setWorks] = useState<(LocatedWork | null)[] | undefined>(undefined);
  useEffect(() => {
    setWorks(undefined);
    if (!path || !inTauri()) return;
    const locators = path.stations.map((s) => stationLocator(s, lang));
    const asked = locators.flatMap((l) => (l ? [l] : []));
    let alive = true;
    locateApi
      .works(asked)
      .then((found) => {
        if (!alive) return;
        let i = 0;
        setWorks(locators.map((l) => (l ? (found[i++] ?? null) : null)));
      })
      .catch(() => alive && setWorks(locators.map(() => null)));
    return () => {
      alive = false;
    };
  }, [path, lang]);
  return works;
}

function PathView({ path, onBack }: { path: TopicPath; onBack: () => void }) {
  const t = useT();
  const lang = useSettings((s) => s.uiLang);
  const works = useStationWorks(path);
  return (
    <article className="topic-path">
      <button type="button" className="topic-link" onClick={onBack}>
        <ArrowLeft size={14} /> {t('topics.back')}
      </button>
      <h2 className="topic-title">{path.title[lang]}</h2>
      <p className="topic-question">{path.question[lang]}</p>
      <p className="topic-intro">{path.intro[lang]}</p>
      <ol className="topic-stations">
        {path.stations.map((st, i) => {
          const work = works?.[i];
          return (
            <li key={st.id} className="topic-station" data-station={st.id}>
              <span className="topic-station-no" aria-label={t('topics.station', { n: i + 1 })}>
                {i + 1}
              </span>
              <div className="topic-station-body">
                {st.refs.length > 0 && (
                  <div className="topic-refs">
                    {st.refs.map((r) => (
                      <button key={`${r[0]}-${r[1]}`} type="button" className="plan-ref" onClick={() => openReading(r)}>
                        {readingLabel(r, lang)}
                      </button>
                    ))}
                  </div>
                )}
                <p className="topic-why">{st.why[lang]}</p>
                {st.work && work && (
                  <button type="button" className="topic-work" onClick={() => openWork(work.workId, work.blockId)}>
                    <BookText size={14} aria-hidden />
                    <span>
                      <span className="topic-work-author">{work.workAuthor ?? ''}</span>
                      <span className="topic-work-title">
                        {work.workTitle}
                        {work.sectionTitle ? ` – ${work.sectionTitle}` : ''}
                      </span>
                    </span>
                  </button>
                )}
                {st.work && works && !work && <p className="muted small">{t('topics.workMissing')}</p>}
              </div>
            </li>
          );
        })}
      </ol>
      <p className="muted small">{t('topics.source')}</p>
    </article>
  );
}

export function TopicsPanel(props: PanelProps) {
  const t = useT();
  const lang = useSettings((s) => s.uiLang);
  const pathId = typeof props.params.pathId === 'string' ? props.params.pathId : null;
  const path = pathId ? pathById(pathId) : undefined;
  const setPath = (id: string | null) => props.api.updateParameters({ ...props.params, pathId: id });
  return (
    <div className="panel topics">
      <PanelHeader props={props}>
        <Signpost size={15} aria-hidden />
        <span className="panel-title">{t('panel.topics')}</span>
      </PanelHeader>
      <div className="topics-scroll">
        <div className="topics-page">
          {path ? (
            <PathView path={path} onBack={() => setPath(null)} />
          ) : (
            <>
              <p className="topic-intro">{t('topics.intro')}</p>
              <ul className="topic-list">
                {TOPIC_PATHS.map((p) => (
                  <li key={p.id}>
                    <button type="button" onClick={() => setPath(p.id)}>
                      <span className="topic-list-title">{p.title[lang]}</span>
                      <span className="topic-list-question">{p.question[lang]}</span>
                      <span className="muted small">{t('topics.stations', { n: p.stations.length })}</span>
                      <ArrowRight size={15} className="topic-go" aria-hidden />
                    </button>
                  </li>
                ))}
              </ul>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
