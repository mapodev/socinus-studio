/**
 * Interpretation timeline (V040 feature 3): one verse through the centuries in three bands —
 * pre-Nicene citations (Ante-Nicene Fathers, open data package), the Socinian authors of the
 * library that cite the verse (one guarded excerpt per author, link into the work) and the
 * dossier. Follows the verse of its link group; opened from the context rail, the passage page and
 * the key passages of the witness view.
 */
import './timeline.css';
import './texts';
import { useEffect, useMemo, useState } from 'react';
import { ExternalLink, Scale } from 'lucide-react';
import { useLinks, useSettings } from '../../app/store';
import { plural, useT } from '../../app/i18n';
import { errorText } from '../../app/userData';
import { openDossier, openPanel, openWork } from '../../app/workspaceApi';
import { refAttrs } from '../../app/RefHoverCard';
import { timelineApi, type FatherCite, type VerseTimeline } from '../../ipc/timeline';
import { PanelHeader, usePanelGroup } from '../PanelHeader';
import type { PanelProps } from '../registry';
import { canonOfPassage } from '../context/rail';
import { excerptSegments } from '../guide/excerpt';
import { refLabel } from '../work/refs';
import { datedVoices, groupFathers, type VoiceDate } from './model';
import { TimelineOnAir } from './live';
import { FIND_ROOT } from '../../app/find/registry';

function Cite({ c }: { c: FatherCite }) {
  const t = useT();
  return (
    <li className="tl-cite">
      <div className="tl-cite-head">
        <span className="tl-work">{c.work}</span>
        {c.locus && <span className="tl-locus">{c.locus}</span>}
        <span className="tl-year">{t('timeline.circa', { y: c.year })}</span>
        <span className={`tl-match tl-match-${c.matched}`} title={t('timeline.match.hint')}>
          {t(`timeline.match.${c.matched}`)}
        </span>
      </div>
      <blockquote className="tl-quote" lang="en" title={t('timeline.translation')}>
        {c.quote}
      </blockquote>
      <details className="tl-more">
        <summary>{t('timeline.source')}</summary>
        {c.footnote && (
          <p>
            <span className="tl-label">{t('timeline.footnote')}:</span> <span lang="en">{c.footnote}</span>
          </p>
        )}
        {c.workNote && (
          <p lang="en" className="tl-worknote">
            {c.workNote}
          </p>
        )}
        <p>
          <span className="tl-label">ANF {c.volume}:</span> <span className="tl-url">{c.source}</span>
        </p>
        <p>
          <span className="tl-label">{t('timeline.dated')}:</span> <span className="tl-url">{c.dateSource}</span>
        </p>
      </details>
    </li>
  );
}

function DateMark({ d }: { d: VoiceDate }) {
  const t = useT();
  if (d.kind === 'work') return <span className="tl-year">{d.year}</span>;
  if (d.kind === 'life')
    return (
      <span className="tl-year tl-life" title={t('timeline.date.lifeHint')}>
        {t('timeline.date.life', { born: d.born ?? '?', died: d.died })}
      </span>
    );
  return null;
}

export function TimelinePanel(props: PanelProps) {
  const t = useT();
  const [group] = usePanelGroup(props);
  const uiLang = useSettings((s) => s.uiLang);
  const passage = useLinks((s) => (group ? s.passage[group] : null));
  const canonId = group ? canonOfPassage(passage) : ((props.params.canonId as number | undefined) ?? null);
  const [data, setData] = useState<VerseTimeline | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (canonId == null) return;
    let live = true;
    timelineApi
      .forVerse(canonId, uiLang)
      .then((d) => {
        if (!live) return;
        setData(d);
        setError(null);
      })
      .catch((e: unknown) => live && setError(errorText(e, t)));
    return () => {
      live = false;
    };
    // One call per verse and language (each spends excerpt budget); `t` changes only with `uiLang`.
  }, [canonId, uiLang, t]);

  const view = data && data.canonId === canonId ? data : null;
  const fathers = useMemo(() => groupFathers(view?.fathers ?? []), [view]);
  const voices = useMemo(() => datedVoices(view?.voices ?? []), [view]);

  return (
    <div className="panel tl-panel">
      <PanelHeader props={props}>
        <span className="panel-title">{t('panel.timeline')}</span>
        {canonId != null && (
          <span className="tl-verse" {...refAttrs(canonId, canonId, group)}>
            {refLabel(canonId, canonId, uiLang)}
          </span>
        )}
        <TimelineOnAir view={view} />
      </PanelHeader>
      <div className="tl-body" {...FIND_ROOT}>
        {canonId == null && <p className="tl-explain">{t('timeline.pick')}</p>}
        {error && <p className="error">{error}</p>}
        {canonId != null && !view && !error && <p className="tl-explain">{t('timeline.loading')}</p>}
        {view && (
          <ol className="tl-bands">
            <li className="tl-band tl-band-fathers">
              <h2 className="tl-band-title">{t('timeline.fathers')}</h2>
              {!view.fathersAvailable && <p className="tl-muted">{t('timeline.fathers.missing')}</p>}
              {view.fathersAvailable && view.fathersTotal === 0 && <p className="tl-muted">{t('timeline.fathers.none')}</p>}
              {view.fathersTotal > 0 && (
                <p className="tl-summary">
                  {t('timeline.fathers.summary', { passages: t(plural('timeline.fathers.passages', view.fathersTotal, uiLang), { n: view.fathersTotal }), authors: t(plural('timeline.fathers.authors', fathers.length, uiLang), { n: fathers.length }) })}
                  {view.fathersTotal > view.fathers.length && <> · {t('timeline.fathers.capped', { shown: view.fathers.length, total: view.fathersTotal })}</>}
                </p>
              )}
              {fathers.map((g) => (
                <section key={g.author} className="tl-author">
                  <h3>
                    {g.author} <span className="tl-dates">{g.authorDates}</span>
                  </h3>
                  <ul className="tl-cites">
                    {g.cites.map((c, i) => (
                      <Cite key={i} c={c} />
                    ))}
                  </ul>
                </section>
              ))}
              {view.fathersTotal > 0 && <p className="tl-attribution">{t('timeline.attribution')}</p>}
            </li>

            <li className="tl-band tl-band-socinians">
              <h2 className="tl-band-title">{t('timeline.socinians')}</h2>
              {view.langFallback && <p className="tl-muted">{t('timeline.fallback')}</p>}
              {view.voicesTotal === 0 && <p className="tl-muted">{t('timeline.socinians.none')}</p>}
              {view.voicesTotal > 0 && <p className="tl-summary">{t(plural('timeline.socinians.summary', view.voicesTotal, uiLang), { n: view.voicesTotal })}</p>}
              <ul className="tl-voices">
                {voices.map(({ voice: v, date }) => (
                  <li key={v.blockId}>
                    <button type="button" className="tl-voice" onClick={() => openWork(v.workId, v.blockId)}>
                      <span className="tl-voice-head">
                        <DateMark d={date} />
                        <span className="tl-author-name">{v.author}</span>
                        <span className="tl-work">{v.workTitle}</span>
                      </span>
                      {v.sectionTitle && <span className="tl-locus">{v.sectionTitle}</span>}
                      <span className="tl-excerpt" lang={v.workLang}>
                        {excerptSegments(v.excerpt).map((s, i) => (s.highlighted ? <mark key={i}>{s.text}</mark> : <span key={i}>{s.text}</span>))}
                      </span>
                      {v.passages > 1 && <span className="tl-muted">{t(plural('timeline.socinians.passages', v.passages, uiLang), { n: v.passages })}</span>}
                    </button>
                  </li>
                ))}
              </ul>
              {view.voicesTotal > view.voices.length && (
                <button type="button" className="tl-link" onClick={() => openPanel('context', { group, canonId }, { reuse: true })}>
                  <ExternalLink size={13} aria-hidden /> {t(plural('timeline.socinians.more', view.voicesTotal, uiLang), { n: view.voicesTotal })}
                </button>
              )}
            </li>

            <li className="tl-band tl-band-dossier">
              <h2 className="tl-band-title">{t('timeline.dossier')}</h2>
              {view.dossiers.length === 0 && <p className="tl-muted">{t('timeline.dossier.none')}</p>}
              {view.dossiers.map((d) => (
                <button key={d.id} type="button" className="tl-dossier" onClick={() => openDossier(d.id)}>
                  <Scale size={15} aria-hidden />
                  <span className="tl-dossier-body">
                    <span className="tl-dossier-label">
                      {d.label} · {d.groupTitle}
                    </span>
                    <span className="tl-dossier-title">{d.title}</span>
                    <span className="tl-dossier-question">{d.question}</span>
                  </span>
                </button>
              ))}
            </li>
          </ol>
        )}
      </div>
    </div>
  );
}
