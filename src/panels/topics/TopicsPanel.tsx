/**
 * Topic paths panel (FEATURES L25): the six guided paths of Socinus Bible and the user's own paths
 * (A7). A curated path shows its leading question and introduction, then the stations in order:
 * Bible passages (open in the reader), why the station stands there, and the work passage that
 * expounds it (opens the work at that block). Every path, curated or own, can be walked station by
 * station (`Walk`); a curated path can be duplicated to edit.
 *
 * Params: `pathId` (curated path), `own` (own path id), `step` (walking: station index; absent =
 * the path page), `addStation` (+ `nav`: the palette action "Add Current Location to Topic Path…").
 */
import { useEffect, useMemo, useState } from 'react';
import { ArrowLeft, ArrowRight, BookText, Copy, Footprints, Signpost } from 'lucide-react';
import { inTauri, locateApi, topicPathsApi, type LocatedWork, type StationInput } from '../../ipc/api';
import { useT } from '../../app/i18n';
import './texts';
import './ownTexts';
import { useSettings } from '../../app/store';
import { errorText, useUserData } from '../../app/userData';
import { openWork } from '../../app/workspaceApi';
import { PanelHeader } from '../PanelHeader';
import type { PanelProps } from '../registry';
import { openReading } from '../plans/openReading';
import { readingLabel } from '../plans/plans';
import { TOPIC_PATHS, pathById, stationLocator, type TopicPath } from './topics';
import { clampStep, curatedSteps, curatedToInput, locatorKey, ownSteps, type LabelContext } from './own';
import { OwnList, OwnPathView, PendingAdd, useLabelContext } from './OwnPaths';
import { Walk } from './Walk';
import './topics.css';
import { FIND_ROOT } from '../../app/find/registry';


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

/** Curated work passages by locator key (labels and opening while walking). */
function locatedMap(path: TopicPath, lang: LabelContext['lang'], works: (LocatedWork | null)[] | undefined): Map<string, LocatedWork | null> {
  const out = new Map<string, LocatedWork | null>();
  path.stations.forEach((st, i) => {
    const l = stationLocator(st, lang);
    if (l) out.set(locatorKey(l), works?.[i] ?? null);
  });
  return out;
}

function PathView({ path, works, onBack, onWalk, onDuplicate }: { path: TopicPath; works: (LocatedWork | null)[] | undefined; onBack: () => void; onWalk: () => void; onDuplicate: () => void }) {
  const t = useT();
  const lang = useSettings((s) => s.uiLang);
  return (
    <article className="topic-path">
      <button type="button" className="topic-link" onClick={onBack}>
        <ArrowLeft size={14} /> {t('topics.back')}
      </button>
      <h2 className="topic-title">{path.title[lang]}</h2>
      <p className="topic-question">{path.question[lang]}</p>
      <p className="topic-intro">{path.intro[lang]}</p>
      <div className="topic-toolbar">
        <button type="button" className="topic-btn topic-primary topic-walk-start" onClick={onWalk}>
          <Footprints size={14} aria-hidden /> {t('topics.own.walk')}
        </button>
        <button type="button" className="topic-btn topic-duplicate" disabled={inTauri() && works === undefined} onClick={onDuplicate}>
          <Copy size={14} aria-hidden /> {t('topics.own.duplicate')}
        </button>
      </div>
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
  const own = typeof props.params.own === 'number' ? props.params.own : null;
  const path = pathId && own == null ? pathById(pathId) : undefined;
  const pending = (props.params.addStation as StationInput | null | undefined) ?? null;
  const [message, setMessage] = useState<{ text: string; error: boolean } | null>(null);
  const say = (text: string, error = false) => setMessage({ text, error });
  const setParams = (patch: Record<string, unknown>) => props.api.updateParameters({ ...props.params, ...patch });
  const setPath = (id: string | null) => setParams({ pathId: id, own: null, step: null });
  const openOwn = (id: number | null) => setParams({ own: id, pathId: null, step: null });
  const setStep = (step: number | null) => setParams({ step });

  const base = useLabelContext();
  const works = useStationWorks(path);
  const located = useMemo(() => (path ? locatedMap(path, lang, works) : undefined), [path, lang, works]);
  const ctx = useMemo<LabelContext>(() => ({ ...base, located }), [base, located]);
  const ownPath = useUserData(() => (own != null ? topicPathsApi.get(own) : Promise.resolve(null)), ['topicpaths'], [own]);

  const curatedWalk = path ? curatedSteps(path, lang) : [];
  const ownWalk = ownPath.data && own != null ? ownSteps(ownPath.data) : [];
  const steps = path ? curatedWalk : ownWalk;
  const step = clampStep(props.params.step, steps.length);
  // A curated walk starts once its work passages are located (so they move along from the first station).
  const ready = path ? !inTauri() || works !== undefined : ownPath.data != null;

  const duplicate = () => {
    if (!path) return;
    topicPathsApi.create(curatedToInput(path, lang, works ?? [], t('topics.own.copySuffix'))).then(
      (p) => {
        say(t('topics.own.duplicated', { title: p.title }));
        openOwn(p.id);
      },
      (e: unknown) => say(errorText(e, t), true),
    );
  };

  let body;
  if (step != null && ready) {
    const title = path ? path.title[lang] : (ownPath.data?.title ?? '');
    body = <Walk title={title} steps={steps} step={step} onStep={setStep} ctx={ctx} />;
  } else if (path) {
    body = <PathView path={path} works={works} onBack={() => setPath(null)} onWalk={() => setStep(0)} onDuplicate={duplicate} />;
  } else if (own != null) {
    body = <OwnPathView id={own} ctx={ctx} say={say} onBack={() => openOwn(null)} onWalk={() => setStep(0)} />;
  } else {
    body = (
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
        <OwnList onOpen={(id) => openOwn(id)} say={say} />
      </>
    );
  }
  return (
    <div className="panel topics">
      <PanelHeader props={props}>
        <Signpost size={15} aria-hidden />
        <span className="panel-title">{t('panel.topics')}</span>
      </PanelHeader>
      <div className="topics-scroll" {...FIND_ROOT}>
        <div className="topics-page">
          {pending && (
            <PendingAdd
              key={String(props.params.nav ?? '')}
              station={pending}
              ctx={ctx}
              say={say}
              onDone={(id) => setParams(id != null ? { addStation: null, own: id, pathId: null, step: null } : { addStation: null })}
            />
          )}
          {message && (
            <p className={message.error ? 'topic-error' : 'topic-message'} role={message.error ? 'alert' : 'status'}>
              {message.text}
            </p>
          )}
          {body}
        </div>
      </div>
    </div>
  );
}
