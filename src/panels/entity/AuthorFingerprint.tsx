/**
 * Citation fingerprint on the author page (FEATURES B11): the Old/New Testament split, the most-cited
 * chapters and passages with counts, references per decade, and "Compare with…" a second author
 * (shared and distinct passages). A passage opens in the panel's link group (reader); a count lists
 * the works citing it (titles only). Data: `entityApi.fingerprint / compareAuthors / passageWorks`.
 */
import { useEffect, useState } from 'react';
import { X } from 'lucide-react';
import { api, entityApi } from '../../ipc/api';
import type { AuthorCompare, AuthorFingerprint as Fingerprint, PassageCount, PassageWorks } from '../../ipc/entity';
import { useT, type UiLang } from '../../app/i18n';
import { useLinks, useSettings } from '../../app/store';
import { getDockApi, openEntity, openPanel } from '../../app/workspaceApi';
import { refAttrs } from '../../app/RefHoverCard';
import { bookAbbr } from '../../core/bibleref';
import { errorText } from '../../app/userData';
import { passageOf, refLabel } from '../work/refs';
import { usePanelGroup } from '../PanelHeader';
import type { PanelProps } from '../registry';
import { PASSAGES_FIRST, barPct, decadeColumns, otherAuthors, passageKey, similarityPct, testamentShare } from './fingerprint';
import './fingerprintTexts';
import { instantAttrs } from '../../app/instantTargets';

type Load<T> = { data: T | null; error: string | null };

function useAsync<T>(load: (() => Promise<T>) | null, deps: unknown[]): Load<T> {
  const t = useT();
  const [state, setState] = useState<Load<T>>({ data: null, error: null });
  useEffect(() => {
    let alive = true;
    setState({ data: null, error: null });
    if (!load) return;
    load()
      .then((d) => alive && setState({ data: d, error: null }))
      .catch((e) => alive && setState({ data: null, error: errorText(e, t) }));
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the caller passes the deps of `load`
  }, deps);
  return state;
}

/** Works of `author` citing one passage (titles only); a title opens the work page. */
function CitingWorks({ author, passage }: { author: string; passage: PassageCount | { canonFrom: number; canonTo: number } }) {
  const t = useT();
  const uiLang = useSettings((s) => s.uiLang);
  const res = useAsync<PassageWorks>(() => entityApi.passageWorks(author, passage.canonFrom, passage.canonTo, uiLang), [author, passage.canonFrom, passage.canonTo, uiLang]);
  if (res.error) return <p className="error fp-works">{res.error}</p>;
  if (!res.data) return <p className="muted fp-works">{t('entity.loading')}</p>;
  const { works, total } = res.data;
  return (
    <ul className="fp-works" aria-label={t('entity.fp.works.label', { author, ref: refLabel(passage.canonFrom, passage.canonTo, uiLang) })}>
      {works.map((w) => (
        <li key={w.workId}>
          <button type="button" className="en-inline" onClick={() => openEntity('work', w.workId)} {...instantAttrs('work', w.workId)}>
            {w.title}
          </button>
          <span className="fp-meta">
            {[w.year, w.lang.toUpperCase()].filter(Boolean).join(' · ')} · {t('entity.cited', { n: w.refs })}
          </span>
        </li>
      ))}
      {total > works.length && <li className="fp-meta">{t('entity.fp.works.more', { n: total - works.length })}</li>}
    </ul>
  );
}

/**
 * Passage reference: click moves the panel's link group to the passage and opens a reader when the
 * window has none (as search hits do); hover card on the reference.
 */
function PassageRef({ p, props, uiLang }: { p: { canonFrom: number; canonTo: number }; props: PanelProps; uiLang: UiLang }) {
  const [group] = usePanelGroup(props);
  const setPassage = useLinks((s) => s.setPassage);
  const open = () => {
    const g = group ?? 'A';
    setPassage(g, passageOf(p.canonFrom, p.canonTo));
    const dock = getDockApi();
    if (dock && !dock.panels.some((x) => x.api.component === 'reader')) openPanel('reader', { group: g });
  };
  return (
    <button type="button" className="fp-ref" onClick={open} {...refAttrs(p.canonFrom, p.canonTo, group)}>
      {refLabel(p.canonFrom, p.canonTo, uiLang)}
    </button>
  );
}

/** A count that toggles the list of citing works. */
function CountButton({ label, open, onToggle, title }: { label: string; open: boolean; onToggle: () => void; title: string }) {
  return (
    <button type="button" className={`fp-count${open ? ' open' : ''}`} aria-expanded={open} onClick={onToggle} title={title}>
      {label}
    </button>
  );
}

function PassageRows({ author, passages, props, max }: { author: string; passages: PassageCount[]; props: PanelProps; max: number }) {
  const t = useT();
  const uiLang = useSettings((s) => s.uiLang);
  const [open, setOpen] = useState<string | null>(null);
  if (passages.length === 0) return <p className="muted">{t('entity.none')}</p>;
  const top = Math.max(1, ...passages.map((p) => p.refs));
  return (
    <ol className="fp-passages">
      {passages.slice(0, max).map((p) => {
        const key = passageKey(p);
        return (
          <li key={key}>
            <div className="fp-row">
              <PassageRef p={p} props={props} uiLang={uiLang} />
              <span className="fp-bar" aria-hidden="true">
                <span className={`fp-bar-fill ${p.canonFrom >= 40_000_000 ? 'nt' : 'ot'}`} style={{ width: `${barPct(p.refs, top)}%` }} />
              </span>
              <CountButton
                label={t('entity.citedWorks', { n: p.refs, w: p.works })}
                title={t('entity.fp.count.title')}
                open={open === key}
                onToggle={() => setOpen((o) => (o === key ? null : key))}
              />
            </div>
            {open === key && <CitingWorks author={author} passage={p} />}
          </li>
        );
      })}
    </ol>
  );
}

function Compare({ self, props }: { self: string; props: PanelProps }) {
  const t = useT();
  const uiLang = useSettings((s) => s.uiLang);
  const [other, setOther] = useState('');
  const [open, setOpen] = useState<string | null>(null);
  const authors = useAsync<string[]>(() => api.listWorks().then((w) => otherAuthors(w, self)), [self]);
  const cmp = useAsync<AuthorCompare>(other ? () => entityApi.compareAuthors(self, other) : null, [self, other]);
  useEffect(() => setOpen(null), [other]);
  const toggle = (k: string) => setOpen((o) => (o === k ? null : k));

  return (
    <div className="fp-compare">
      <label className="fp-pick">
        <span>{t('entity.fp.compare.with')}</span>
        <select value={other} onChange={(e) => setOther(e.target.value)} aria-label={t('entity.fp.compare.with')}>
          <option value="">{t('entity.fp.compare.choose')}</option>
          {(authors.data ?? []).map((a) => (
            <option key={a} value={a}>
              {a}
            </option>
          ))}
        </select>
        {other && (
          <button type="button" className="icon-btn" onClick={() => setOther('')} aria-label={t('entity.fp.compare.clear')} title={t('entity.fp.compare.clear')}>
            <X size={14} />
          </button>
        )}
      </label>
      {other && !cmp.data && (cmp.error ? <p className="error">{cmp.error}</p> : <p className="muted">{t('entity.loading')}</p>)}
      {cmp.data && (
        <div className="fp-cmp">
          <p className="fp-cmp-summary">
            {t('entity.fp.compare.summary', { shared: cmp.data.sharedCount, a: cmp.data.onlyACount, b: cmp.data.onlyBCount, nameA: cmp.data.a.name, nameB: cmp.data.b.name })}{' '}
            · {t('entity.fp.compare.similarity', { pct: similarityPct(cmp.data.bookSimilarity) })}
          </p>
          <h4 className="fp-sub">{t('entity.fp.compare.shared')}</h4>
          {cmp.data.shared.length === 0 ? (
            <p className="muted">{t('entity.fp.compare.noShared')}</p>
          ) : (
            <table className="fp-table">
              <thead>
                <tr>
                  <th scope="col">{t('entity.fp.compare.passage')}</th>
                  <th scope="col">{cmp.data.a.name}</th>
                  <th scope="col">{cmp.data.b.name}</th>
                </tr>
              </thead>
              <tbody>
                {cmp.data.shared.map((p) => {
                  const k = passageKey(p);
                  return [
                    <tr key={k}>
                      <td>
                        <PassageRef p={p} props={props} uiLang={uiLang} />
                      </td>
                      <td>
                        <CountButton label={t('entity.citedWorks', { n: p.aRefs, w: p.aWorks })} title={t('entity.fp.count.title')} open={open === `a:${k}`} onToggle={() => toggle(`a:${k}`)} />
                      </td>
                      <td>
                        <CountButton label={t('entity.citedWorks', { n: p.bRefs, w: p.bWorks })} title={t('entity.fp.count.title')} open={open === `b:${k}`} onToggle={() => toggle(`b:${k}`)} />
                      </td>
                    </tr>,
                    open === `a:${k}` || open === `b:${k}` ? (
                      <tr key={`${k}-works`}>
                        <td colSpan={3}>
                          <CitingWorks author={open.startsWith('a:') ? cmp.data!.a.name : cmp.data!.b.name} passage={p} />
                        </td>
                      </tr>
                    ) : null,
                  ];
                })}
              </tbody>
            </table>
          )}
          <div className="fp-only">
            <div>
              <h4 className="fp-sub">{t('entity.fp.compare.only', { name: cmp.data.a.name, n: cmp.data.onlyACount })}</h4>
              <PassageRows author={cmp.data.a.name} passages={cmp.data.onlyA} props={props} max={PASSAGES_FIRST} />
            </div>
            <div>
              <h4 className="fp-sub">{t('entity.fp.compare.only', { name: cmp.data.b.name, n: cmp.data.onlyBCount })}</h4>
              <PassageRows author={cmp.data.b.name} passages={cmp.data.onlyB} props={props} max={PASSAGES_FIRST} />
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export function AuthorFingerprint({ name, props }: { name: string; props: PanelProps }) {
  const t = useT();
  const uiLang = useSettings((s) => s.uiLang);
  const [all, setAll] = useState(false);
  const res = useAsync<Fingerprint>(() => entityApi.fingerprint(name), [name]);
  useEffect(() => setAll(false), [name]);
  if (res.error) return <p className="error">{res.error}</p>;
  if (!res.data) return <p className="muted">{t('entity.loading')}</p>;
  const fp = res.data;
  if (!fp.totalRefs) return <p className="muted">{t('entity.fp.none')}</p>;
  const share = testamentShare(fp);
  const decades = decadeColumns(fp.decades);

  return (
    <div className="fp">
      <div className="fp-testaments" role="img" aria-label={t('entity.fp.testaments', { ot: share.ot, nt: share.nt })}>
        <span className="fp-seg ot" style={{ width: `${share.ot}%` }} />
        <span className="fp-seg nt" style={{ width: `${share.nt}%` }} />
      </div>
      <p className="fp-legend">
        <span className="fp-key ot" /> {t('entity.OT')} {share.ot} % <span className="fp-key nt" /> {t('entity.NT')} {share.nt} % ·{' '}
        {t('entity.fp.distinct', { n: fp.distinctPassages, works: fp.works })}
      </p>

      <h4 className="fp-sub">{t('entity.fp.chapters')}</h4>
      <div className="en-chips">
        {fp.chapters.map((c) => (
          <button
            key={`${c.book}-${c.chapter}`}
            type="button"
            className="en-chip fp-chapter"
           
            onClick={() => openEntity('book', c.book)}
            title={t('entity.fp.chapter.title', { n: c.refs, w: c.works })}
          >
            {bookAbbr(c.book, uiLang) ?? c.book} {c.chapter} <span className="en-chip-n">{c.refs}</span>
          </button>
        ))}
      </div>

      <h4 className="fp-sub">{t('entity.fp.passages', { n: Math.min(fp.passages.length, all ? fp.passages.length : PASSAGES_FIRST) })}</h4>
      <PassageRows author={fp.name} passages={fp.passages} props={props} max={all ? fp.passages.length : PASSAGES_FIRST} />
      {fp.passages.length > PASSAGES_FIRST && (
        <button type="button" className="en-more" onClick={() => setAll((a) => !a)}>
          {all ? t('entity.less') : t('entity.fp.showAll', { n: fp.passages.length })}
        </button>
      )}

      {decades.length > 0 && (
        <>
          <h4 className="fp-sub">{t('entity.fp.decades')}</h4>
          <div className="fp-decades" role="list">
            {decades.map((d) => (
              <div key={d.decade} className="fp-decade" role="listitem" aria-label={t('entity.fp.decade', { from: d.decade, to: d.decade + 9, n: d.refs, w: d.works })} title={t('entity.fp.decade', { from: d.decade, to: d.decade + 9, n: d.refs, w: d.works })}>
                <span className="fp-decade-bar" style={{ height: `${d.pct}%` }} />
                <span className="fp-decade-label">{d.decade}</span>
              </div>
            ))}
          </div>
          {fp.undatedRefs > 0 && <p className="en-hint">{t('entity.fp.undated', { n: fp.undatedRefs })}</p>}
        </>
      )}

      <h4 className="fp-sub">{t('entity.fp.compare')}</h4>
      <Compare self={fp.name} props={props} />
    </div>
  );
}
