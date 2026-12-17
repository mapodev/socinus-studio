/**
 * Echoes in the library (FEATURES B21b): for a paragraph of a work (or a passage of a note), the
 * paragraphs of other authors' works that say something similar, grouped by author — best match
 * first, or on a timeline "before / after" the source work. Each echo is a short verbatim excerpt
 * with its source, its similarity and why it matched (shared Bible references and key words);
 * a click opens the other work at that paragraph in a work panel of its own, next to the source.
 *
 * Params: `{ workId, blockId }` or `{ text, lang, cut? }`, plus `scope?`, `scopeLabel?`,
 * `sameAuthor?`, `order?`, `linked?` (the work panel echoes open in), `nav?`. Bounds and the read
 * throttle are those of the cited answers (Rust `commands/echoes.rs`).
 */
import './echoes.css';
import './texts';
import { useEffect, useRef, useState } from 'react';
import { ArrowRight, BookOpenText, Waves, X } from 'lucide-react';
import { echoesApi, ECHO_PAGE, type Echo, type EchoResult } from '../../ipc/api';
import { plural, useT } from '../../app/i18n';
import { useSettings } from '../../app/store';
import { errorText } from '../../app/userData';
import { openWorkBeside } from '../../app/workspaceApi';
import { PanelHeader, usePanelGroup } from '../PanelHeader';
import type { PanelProps } from '../registry';
import { excerptSegments } from '../guide/excerpt';
import { refLabel } from '../work/refs';
import { refAttrs } from '../../app/RefHoverCard';
import { FIND_ROOT } from '../../app/find/registry';
import { scopeKey, scopeLabel } from '../answer/scope';
import { arrange, originKey, parseEchoParams, percent, type EchoOrder, type Era } from './model';

function EchoCard({ e, onOpen }: { e: Echo; onOpen: (e: Echo) => void }) {
  const t = useT();
  const uiLang = useSettings((s) => s.uiLang);
  return (
    <article className="ech-card" data-block={e.blockId}>
      <p className="ech-excerpt">
        {excerptSegments(e.excerpt).map((s, i) => (s.highlighted ? <mark key={i}>{s.text}</mark> : <span key={i}>{s.text}</span>))}
      </p>
      {(e.sharedRefs.length > 0 || e.sharedTerms.length > 0) && (
        <div className="ech-why">
          {e.sharedRefs.length > 0 && (
            <span className="ech-why-row" title={t('echoes.refs')}>
              <span className="ech-why-label">{t('echoes.refs')}:</span>
              {e.sharedRefs.map((r) => (
                <span key={`${r.canonFrom}-${r.canonTo}`} className="ech-ref" {...refAttrs(r.canonFrom, r.canonTo)}>
                  {refLabel(r.canonFrom, r.canonTo, uiLang)}
                </span>
              ))}
            </span>
          )}
          {e.sharedTerms.length > 0 && (
            <span className="ech-why-row" title={t('echoes.terms')}>
              <span className="ech-why-label">{t('echoes.terms')}:</span>
              {e.sharedTerms.map((w) => (
                <span key={w} className="ech-term">
                  {w}
                </span>
              ))}
            </span>
          )}
        </div>
      )}
      <button type="button" className="ech-source" onClick={() => onOpen(e)} title={t('echoes.open')}>
        <BookOpenText size={13} />
        <span className="ech-work">{e.workTitle}</span>
        {e.year != null && <span className="ech-year">{e.year}</span>}
        {e.sectionTitle && <span className="ech-section">{e.sectionTitle}</span>}
        <span className="ech-score">{t('echoes.score', { n: percent(e.score) })}</span>
        <ArrowRight size={13} className="ech-go" />
      </button>
    </article>
  );
}

function eraTitle(era: Era, year: number | null, t: ReturnType<typeof useT>): string | null {
  if (era === 'all') return null;
  return t(`echoes.era.${era}`, { year: year ?? '' });
}

export function EchoesPanel(props: PanelProps) {
  const t = useT();
  const uiLang = useSettings((s) => s.uiLang);
  const [group] = usePanelGroup(props);
  const params = parseEchoParams(props.params);
  const key = originKey(params);
  const chip = params.scope.kind === 'all' ? null : scopeLabel(params.scope, t, (base, n) => plural(base, n, uiLang), props.params.scopeLabel as string | null | undefined);
  const [result, setResult] = useState<EchoResult | null>(null);
  const [echoes, setEchoes] = useState<Echo[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const linked = useRef<string | null>(typeof props.params.linked === 'string' ? props.params.linked : null);
  const paramsRef = useRef(props.params);
  paramsRef.current = props.params;

  const ask = (cursor: number) => {
    const o = params.origin;
    if (!o) return Promise.resolve(null);
    return o.kind === 'block'
      ? echoesApi.workEchoes(o.workId, o.blockId, { scope: params.scope, sameAuthor: params.sameAuthor, cursor, limit: ECHO_PAGE })
      : echoesApi.textEchoes(o.text, o.lang, { scope: params.scope, cursor, limit: ECHO_PAGE });
  };

  useEffect(() => {
    setResult(null);
    setEchoes([]);
    setError(null);
    if (!params.origin) return;
    let alive = true;
    setLoading(true);
    ask(0)
      .then((r) => {
        if (!alive || !r) return;
        setResult(r);
        setEchoes(r.echoes);
      })
      .catch((e: unknown) => alive && setError(errorText(e, t)))
      .finally(() => alive && setLoading(false));
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `key` stands for origin, scope and author choice; `nav` asks again
  }, [key, props.params.nav]);

  const more = () => {
    if (result?.next == null) return;
    setLoading(true);
    ask(result.next)
      .then((r) => {
        if (!r) return;
        setEchoes((old) => [...old, ...r.echoes]);
        setResult((old) => (old ? { ...old, next: r.next } : r));
      })
      .catch((e: unknown) => setError(errorText(e, t)))
      .finally(() => setLoading(false));
  };

  const update = (patch: Record<string, unknown>) => props.api.updateParameters({ ...paramsRef.current, ...patch });
  const setOrder = (order: EchoOrder) => update({ order });

  const open = (e: Echo) => {
    const id = openWorkBeside(linked.current, e.workId, e.blockId, group ?? null);
    if (id && id !== linked.current) {
      linked.current = id;
      update({ linked: id });
    }
  };

  const sourceYear = result?.source?.year ?? null;
  const sections = arrange(echoes, params.order, sourceYear);
  const origin = params.origin;

  return (
    <div className="panel ech-panel">
      <PanelHeader props={props}>
        <span className="panel-title">{t('panel.echoes')}</span>
      </PanelHeader>
      <div className="ech-body" {...FIND_ROOT}>
        {!origin && <p className="ech-explain">{t('echoes.empty')}</p>}
        {origin && (
          <header className="ech-head">
            <Waves size={16} aria-hidden="true" />
            {origin.kind === 'block' ? (
              <p className="ech-of">
                {t('echoes.ofBlock')}{' '}
                <span className="ech-of-work">{result?.source?.workTitle ?? '…'}</span>
                {result?.source?.author && <span className="ech-of-author"> · {result.source.author}</span>}
                {sourceYear != null && <span className="ech-of-year"> · {sourceYear}</span>}
              </p>
            ) : (
              <p className="ech-of">
                {t('echoes.ofText')}: <q className="ech-of-text">{Array.from(origin.text).slice(0, 140).join('')}{Array.from(origin.text).length > 140 ? '…' : ''}</q>
              </p>
            )}
          </header>
        )}
        {origin?.kind === 'text' && props.params.cut === true && <p className="ech-explain">{t('echoes.cut')}</p>}
        {origin && (
          <div className="ech-controls">
            <span className="ech-order" role="radiogroup" aria-label={t('echoes.order')}>
              {(['score', 'timeline'] as const).map((o) => (
                <button key={o} type="button" role="radio" aria-checked={params.order === o} className={`ech-order-btn${params.order === o ? ' on' : ''}`} onClick={() => setOrder(o)}>
                  {t(`echoes.order.${o}`)}
                </button>
              ))}
            </span>
            {origin.kind === 'block' && (
              <label className="ech-same">
                <input type="checkbox" checked={params.sameAuthor} onChange={(ev) => update({ sameAuthor: ev.target.checked })} />
                {t('echoes.sameAuthor')}
              </label>
            )}
          </div>
        )}
        {chip && (
          <div className="ech-scope">
            <span className="ech-scope-label">{t('answer.scope.label')}</span>
            <span className="ech-chip" data-scope={scopeKey(params.scope)}>
              <span className="ech-chip-text">{chip}</span>
              <button type="button" onClick={() => update({ scope: null, scopeLabel: null })} aria-label={t('echoes.scope.remove')} title={t('echoes.scope.remove')}>
                <X size={12} />
              </button>
            </span>
          </div>
        )}
        {error && <p className="ech-error">{error}</p>}
        {loading && echoes.length === 0 && (
          <div className="ech-skeleton" aria-busy>
            <span />
            <span />
            <span />
          </div>
        )}
        {result?.noMeaning && <p className="ech-explain">{t('echoes.noMeaning')}</p>}
        {result && !result.noMeaning && echoes.length === 0 && !loading && <p className="ech-explain">{t('echoes.none')}</p>}
        {sections.map((s) => {
          const title = eraTitle(s.era, sourceYear, t);
          return (
            <section key={s.era} className="ech-era" data-era={s.era}>
              {title && <h3 className="ech-era-title">{title}</h3>}
              {s.groups.map((g) => (
                <div key={g.key} className="ech-author">
                  <h4 className="ech-author-name">
                    {g.author ?? t('echoes.anonymous')}
                    {params.order === 'timeline' && g.year != null && <span className="ech-author-year">{g.year}</span>}
                  </h4>
                  {g.echoes.map((e) => (
                    <EchoCard key={e.blockId} e={e} onOpen={open} />
                  ))}
                </div>
              ))}
            </section>
          );
        })}
        {result?.next != null && (
          <button type="button" className="ech-more" onClick={more} disabled={loading}>
            {t('echoes.more')}
          </button>
        )}
        {result && !result.noMeaning && echoes.length > 0 && <p className="ech-note">{t('echoes.note')}</p>}
      </div>
    </div>
  );
}
