/**
 * Topical concordance (V040 feature 9): Nave's Topical Bible (1896/1903), searchable by topic, its
 * references grouped by the editor's sub-headings. Doctrinal topics say plainly that they give the
 * editor's view and link the dispute dossiers on their verses. Follows the link group: without a
 * search, the topics of the reader's verse are listed.
 */
import '../openviews/texts';
import '../openviews/openviews.css';
import { useEffect, useState } from 'react';
import { Scale, Tags } from 'lucide-react';
import { inTauri } from '../../ipc/api';
import { openViewsApi, type NaveTopic, type TopicHit } from '../../ipc/openviews';
import { useLinks, useSettings } from '../../app/store';
import { useT } from '../../app/i18n';
import { errorText } from '../../app/userData';
import { openDossier } from '../../app/workspaceApi';
import { PanelHeader, usePanelGroup } from '../PanelHeader';
import type { PanelProps } from '../registry';
import { readingLabel } from '../plans/plans';
import { Attribution, Missing, RefLink } from '../openviews/shared';

export function TopicalPanel(props: PanelProps) {
  const t = useT();
  const lang = useSettings((s) => s.uiLang);
  const [group] = usePanelGroup(props);
  const linked = useLinks((s) => (group ? s.passage[group] : null));
  const p = props.params;
  const topicId = typeof p.topic === 'number' ? p.topic : null;
  const setParams = (patch: Record<string, unknown>) => props.api.updateParameters({ ...props.params, ...patch });

  const [query, setQuery] = useState(typeof p.query === 'string' ? p.query : '');
  const [hits, setHits] = useState<TopicHit[] | null>(null);
  const [atVerse, setAtVerse] = useState<TopicHit[] | null>(null);
  const [topic, setTopic] = useState<NaveTopic | null>(null);
  const [missing, setMissing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!inTauri() || !query.trim()) {
      setHits(null);
      return;
    }
    let live = true;
    const timer = setTimeout(() => {
      openViewsApi
        .naveSearch(query, 50)
        .then((h) => live && (setHits(h), setError(null)))
        .catch((e: unknown) => live && setError(errorText(e, t)));
    }, 150);
    return () => {
      live = false;
      clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query]);

  const canon = linked?.verse ? linked.book * 1_000_000 + linked.chapter * 1000 + linked.verse : null;
  const canonTo = linked?.verse ? canon! + Math.max(0, (linked.verseTo ?? linked.verse) - linked.verse) : null;
  useEffect(() => {
    if (!inTauri() || canon == null || canonTo == null) {
      setAtVerse(null);
      return;
    }
    let live = true;
    openViewsApi
      .naveTopicsAt(canon, canonTo)
      .then((h) => live && (setAtVerse(h), setError(null)))
      .catch((e: unknown) => live && setError(errorText(e, t)));
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [canon, canonTo]);

  useEffect(() => {
    if (!inTauri()) return;
    // An empty search tells whether the package has the data at all.
    openViewsApi
      .naveSearch('a', 1)
      .then((h) => setMissing(h.length === 0))
      .catch(() => setMissing(false));
  }, []);

  useEffect(() => {
    if (!inTauri() || topicId == null) {
      setTopic(null);
      return;
    }
    let live = true;
    openViewsApi
      .naveTopic(topicId, lang)
      .then((x) => live && (setTopic(x), setError(null)))
      .catch((e: unknown) => live && setError(errorText(e, t)));
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [topicId, lang]);

  const list = query.trim() ? hits : atVerse;
  const heading = query.trim() ? null : canon != null ? t('nave.atVerse', { ref: readingLabel([canon, canonTo ?? canon], lang) }) : null;
  const shownRefs = topic ? topic.groups.reduce((n, g) => n + g.refs.length, 0) : 0;

  return (
    <div className="panel ov-panel">
      <PanelHeader props={props}>
        <Tags size={15} aria-hidden />
        <span className="panel-title">{t('panel.topical')}</span>
      </PanelHeader>
      {error && <p className="error ov-message">{error}</p>}
      {missing ? (
        <Missing />
      ) : (
        <div className="ov-split">
          <nav className="ov-nav" aria-label={t('panel.topical')}>
            <input
              className="ov-search wide"
              type="search"
              value={query}
              placeholder={t('nave.search')}
              aria-label={t('nave.search')}
              onChange={(e) => {
                setQuery(e.target.value);
                setParams({ query: e.target.value });
              }}
            />
            {heading && <p className="ov-part">{heading}</p>}
            {!list && !heading && <p className="muted ov-message">{t('nave.pick')}</p>}
            {list && list.length === 0 && <p className="muted ov-message">{t('ov.none')}</p>}
            <ul className="ov-list">
              {(list ?? []).map((h) => (
                <li key={h.id}>
                  <button type="button" className={`ov-row${h.id === topicId ? ' active' : ''}`} onClick={() => setParams({ topic: h.id })}>
                    <span className="ov-row-main">{h.topic}</span>
                    <span className="ov-row-meta">{h.refs}</span>
                  </button>
                </li>
              ))}
            </ul>
          </nav>
          <article className="ov-detail">
            {!topic ? (
              <p className="muted ov-message">{t('nave.pick')}</p>
            ) : (
              <>
                <h2 className="ov-title">{topic.topic}</h2>
                <p className="muted small">{t('nave.refs', { n: topic.total })}</p>
                {topic.doctrinal && <p className="ov-notice">{t('nave.doctrinal')}</p>}
                {topic.dossiers.length > 0 && (
                  <section className="ov-card">
                    <h3 className="ov-card-title">{t('nave.dossiers')}</h3>
                    {topic.dossiers.map((d) => (
                      <button key={d.id} type="button" className="ov-dossier" onClick={() => openDossier(d.id)}>
                        <Scale size={14} aria-hidden />
                        <span>
                          <strong>{d.label}</strong> · {d.question}
                        </span>
                      </button>
                    ))}
                  </section>
                )}
                {topic.seeAlso.length > 0 && (
                  <p className="ov-see">
                    <span className="muted">{t('nave.seeAlso')}: </span>
                    {topic.seeAlso.map((s) => (
                      <button key={s.id} type="button" className="ov-chip" onClick={() => setParams({ topic: s.id })}>
                        {s.topic}
                      </button>
                    ))}
                  </p>
                )}
                {topic.groups.map((g, i) => (
                  <section key={i} className="ov-group">
                    <h3 className="ov-group-title">{g.subtopic || t('nave.direct')}</h3>
                    <div className="ov-refs">
                      {g.refs.map(([a, b]) => (
                        <RefLink key={`${a}-${b}`} from={a} to={b} group={group} />
                      ))}
                    </div>
                  </section>
                ))}
                {topic.truncated && <p className="muted small">{t('nave.truncated', { shown: shownRefs, total: topic.total })}</p>}
              </>
            )}
            <Attribution text={t('nave.attribution')} />
          </article>
        </div>
      )}
    </div>
  );
}
