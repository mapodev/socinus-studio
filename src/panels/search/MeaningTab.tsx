/**
 * Search tab "Meaning" (FEATURES L19, L22, L23, L24, B22): verses and work paragraphs ranked by
 * meaning, and "verses like this" for one verse (panel parameter `like` = canon id). Every item
 * is an existing passage; a click sets the passage of the link group or opens the work.
 */
import { useEffect, useMemo, useState } from 'react';
import { ArrowLeft, Search, X } from 'lucide-react';
import { api, type VersionInfo } from '../../ipc/api';
import { semanticApi, type ConceptResult, type ConceptScope, type ConceptVerse, type SimilarResult } from '../../ipc/semantic';
import { useLinks, useSettings } from '../../app/store';
import { useT } from '../../app/i18n';
import { errorText } from '../../app/userData';
import { getDockApi, openPanel, openWork } from '../../app/workspaceApi';
import { usePanelGroup } from '../PanelHeader';
import type { PanelProps } from '../registry';
import { excerptSegments } from '../guide/excerpt';
import { refLabel } from '../work/refs';
import { meaningVersions, pickVersion, sharedLabel, WORK_LANGS, workLangFor } from './meaning';
import './meaningTexts';
import { SaveSearchButton, useSavedRun } from './saved/SavedSearches';

function useDebounced<T>(value: T, ms: number): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const id = setTimeout(() => setV(value), ms);
    return () => clearTimeout(id);
  }, [value, ms]);
  return v;
}

function VerseRow({ v, extra, onGo }: { v: ConceptVerse; extra?: string; onGo: (v: ConceptVerse) => void }) {
  const t = useT();
  const uiLang = useSettings((s) => s.uiLang);
  return (
    <button type="button" className="meaning-hit" onClick={() => onGo(v)}>
      <span className="ref">
        {refLabel(v.canonId, v.canonId, uiLang)}
        {v.heading && <span className="meaning-heading">{v.heading}</span>}
      </span>
      <span className="txt">{v.text}</span>
      {(v.cited > 0 || extra) && (
        <span className="meaning-why">
          {v.cited > 0 && (v.cited === 1 ? t('meaning.cited1') : t('meaning.cited', { n: v.cited }))}
          {v.cited > 0 && extra ? ' · ' : ''}
          {extra}
        </span>
      )}
    </button>
  );
}

export function MeaningTab({ props }: { props: PanelProps }) {
  const t = useT();
  const uiLang = useSettings((s) => s.uiLang);
  const defaultVersion = useSettings((s) => s.defaultVersion);
  const setPassage = useLinks((s) => s.setPassage);
  const [group] = usePanelGroup(props);

  const [input, setInput] = useState((props.params.query as string | undefined) ?? '');
  const [like, setLike] = useState<number | null>((props.params.like as number | undefined) ?? null);
  // Opened with a verse ("verses like this") or with a query (one box); `nav` repeats the same request.
  useEffect(() => {
    const l = props.params.like as number | null | undefined;
    const q = props.params.query as string | undefined;
    if (l) setLike(l);
    else if (q) {
      setInput(q);
      setLike(null);
    }
  }, [props.params.like, props.params.query, props.params.nav]);

  const [versions, setVersions] = useState<VersionInfo[]>([]);
  const usable = useMemo(() => meaningVersions(versions), [versions]);
  const [wanted, setWanted] = useState<string | null>((props.params.version as string | undefined) ?? defaultVersion);
  const version = pickVersion(usable, wanted, uiLang);
  const [scope, setScope] = useState<ConceptScope>('all');
  const [workLang, setWorkLang] = useState(workLangFor(uiLang));
  const [result, setResult] = useState<ConceptResult | null>(null);
  const [similar, setSimilar] = useState<SimilarResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const savedNote = useSavedRun(props, ['meaning'], (r) => {
    setLike(null);
    setInput(r.query);
    if (r.filters.version) setWanted(r.filters.version);
    setScope(r.filters.area ?? 'all');
    if (r.filters.lang) setWorkLang(r.filters.lang);
  });

  useEffect(() => {
    api.listVersions().then(setVersions).catch(() => undefined);
  }, []);

  const debounced = useDebounced(input.trim(), 300);

  useEffect(() => {
    if (like != null || !debounced || !version) {
      setResult(null);
      return;
    }
    let alive = true;
    setLoading(true);
    // Verses follow the edition's language; works follow the chosen work language.
    const lang = scope === 'bible' ? (usable.find((v) => v.code === version)?.lang ?? uiLang) : workLang;
    semanticApi
      .conceptSearch(debounced, scope, lang, version, 50)
      .then((r) => {
        if (!alive) return;
        setResult(r);
        setError(null);
      })
      .catch((e: unknown) => alive && setError(errorText(e, t)))
      .finally(() => alive && setLoading(false));
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [debounced, scope, version, workLang, like]);

  useEffect(() => {
    if (like == null || !version) {
      setSimilar(null);
      return;
    }
    let alive = true;
    setLoading(true);
    semanticApi
      .similarVerses(like, uiLang, version, 30)
      .then((r) => {
        if (!alive) return;
        setSimilar(r);
        setError(null);
      })
      .catch((e: unknown) => alive && setError(errorText(e, t)))
      .finally(() => alive && setLoading(false));
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [like, version]);

  const goVerse = (v: ConceptVerse) => {
    setPassage(group ?? 'A', { book: v.book, chapter: v.chapter, verse: v.verse });
    const dock = getDockApi();
    if (dock && !dock.panels.some((p) => p.api.component === 'reader')) openPanel('reader', { version });
  };

  const versionSelect = (
    <select aria-label={t('search.version')} value={version ?? ''} onChange={(e) => setWanted(e.target.value)}>
      {usable.map((v) => (
        <option key={v.code} value={v.code}>
          {v.code} · {v.title}
        </option>
      ))}
    </select>
  );

  if (like != null) {
    return (
      <>
        <div className="meaning-like-head">
          <button type="button" className="icon-btn" onClick={() => setLike(null)} aria-label={t('meaning.like.back')} title={t('meaning.like.back')}>
            <ArrowLeft size={15} />
          </button>
          <strong>{t('meaning.like.title', { ref: refLabel(like, like, uiLang) })}</strong>
        </div>
        <div className="search-filters">{versionSelect}</div>
        {similar?.source && <p className="meaning-source">{similar.source.text}</p>}
        <p className="muted meaning-note">{t('meaning.like.explain')}</p>
        {error && <p className="search-note">{error}</p>}
        {loading && !similar && <p className="muted">{t('search.loading')}</p>}
        <div className="meaning-list">
          {similar?.verses.map((v) => (
            <VerseRow key={v.canonId} v={v} onGo={goVerse} extra={v.shared.length > 0 ? t('meaning.like.shared', { words: sharedLabel(v.shared) }) : undefined} />
          ))}
          {similar && similar.verses.length === 0 && <p className="muted search-empty">{t('meaning.empty')}</p>}
        </div>
      </>
    );
  }

  const verses = result?.verses ?? [];
  const works = result?.works ?? [];
  return (
    <>
      <div className="search-input-wrap">
        <div className="search-input">
          <Search size={15} />
          <input autoFocus value={input} placeholder={t('meaning.placeholder')} aria-label={t('meaning.placeholder')} spellCheck={false} onChange={(e) => setInput(e.target.value)} />
          {input && (
            <button type="button" className="icon-btn" onClick={() => setInput('')} aria-label={t('search.clear')} title={t('search.clear')}>
              <X size={14} />
            </button>
          )}
        </div>
      </div>
      <div className="search-filters">
        <div className="meaning-scope" role="group">
          {(['bible', 'works', 'all'] as ConceptScope[]).map((s) => (
            <button key={s} type="button" className={scope === s ? 'on' : ''} aria-pressed={scope === s} onClick={() => setScope(s)}>
              {t(`meaning.scope.${s}`)}
            </button>
          ))}
        </div>
        {scope !== 'works' && versionSelect}
        {scope !== 'bible' && (
          <select aria-label={t('meaning.works.lang')} title={t('meaning.works.lang')} value={workLang} onChange={(e) => setWorkLang(e.target.value)}>
            {WORK_LANGS.map((l) => (
              <option key={l} value={l}>
                {l.toUpperCase()}
              </option>
            ))}
          </select>
        )}
        <SaveSearchButton draft={{ kind: 'meaning', query: input, filters: { area: scope, version: scope !== 'works' ? (version ?? undefined) : undefined, lang: scope !== 'bible' ? workLang : undefined } }} />
      </div>
      {savedNote}
      <div className="search-status">
        {loading ? <span className="muted">{t('search.loading')}</span> : result && !result.noMeaning ? <span className="muted">{t('search.ms', { ms: result.ms })}</span> : null}
        <span className="muted meaning-note">{t('meaning.note')}</span>
      </div>
      {error && <p className="search-note">{error}</p>}
      {result?.noMeaning && <p className="muted search-empty">{t('meaning.noMeaning')}</p>}
      {result && !result.noMeaning && verses.length === 0 && works.length === 0 && <p className="muted search-empty">{t('meaning.empty')}</p>}
      <div className="meaning-list">
        {verses.length > 0 && (
          <section>
            {scope === 'all' && <h3 className="meaning-sec">{t('meaning.verses')}</h3>}
            {verses.map((v) => (
              <VerseRow key={v.canonId} v={v} onGo={goVerse} />
            ))}
          </section>
        )}
        {works.length > 0 && (
          <section>
            {scope === 'all' && <h3 className="meaning-sec">{t('meaning.works')}</h3>}
            {works.map((w) => (
              <button key={w.blockId} type="button" className="meaning-hit" onClick={() => openWork(w.workId, w.blockId)}>
                <span className="ref">
                  {w.workTitle}
                  {w.sectionTitle ? ` · ${w.sectionTitle}` : ''}
                </span>
                <span className="txt">
                  {excerptSegments(w.excerpt).map((s, i) => (s.highlighted ? <mark key={i}>{s.text}</mark> : <span key={i}>{s.text}</span>))}
                </span>
              </button>
            ))}
          </section>
        )}
      </div>
    </>
  );
}
