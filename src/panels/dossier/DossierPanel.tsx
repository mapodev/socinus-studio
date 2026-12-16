/**
 * Dispute dossiers (FEATURES D6, B09 light): the list of the 63 dossiers in their eight groups and
 * the dossier page — passage, question, key words of the original text, the received reading and
 * the Socinian answer with their typed arguments, history of interpretation, compare passages,
 * related dossiers and the work passages (three at a time, through the guard).
 *
 * Full texts come from `dossiers.szdb` (`dossierApi.get`, counted by the read throttle); without
 * the package the page shows the index (title, question) and the work passages.
 */
import './dossier.css';
import './texts';
import { useEffect, useMemo, useState } from 'react';
import { ArrowLeft, ArrowRight, BookOpen, Compass, GraduationCap, Link2, Scale, ScrollText } from 'lucide-react';
import { api, inTauri, type PassageText } from '../../ipc/api';
import { dossierApi, type DossierPage } from '../../ipc/dossier';
import { useT } from '../../app/i18n';
import { useLinks, useSettings } from '../../app/store';
import { errorText } from '../../app/userData';
import { openDossier, openPanel } from '../../app/workspaceApi';
import { PanelHeader } from '../PanelHeader';
import type { PanelProps } from '../registry';
import { bibleVersionForLang, passageOf, refLabel } from '../work/refs';
import { dossierById, dossierGroups } from '../slides/dossiers';
import { KeyTerms, ReadingView, WorkPassages } from './parts';
import { FIND_ROOT } from '../../app/find/registry';
import { refAttrs } from '../../app/RefHoverCard';
import { instantAttrs } from '../../app/instantTargets';

export function openRange(canonFrom: number, canonTo: number): void {
  useLinks.getState().setPassage('A', passageOf(canonFrom, canonTo));
  openPanel('reader', {}, { reuse: true });
}

function DossierList({ filter }: { filter: string }) {
  const t = useT();
  const lang = useSettings((s) => s.uiLang);
  const groups = useMemo(() => dossierGroups(lang), [lang]);
  const f = filter.trim().toLowerCase();
  const shown = groups
    .map((g) => ({ ...g, dossiers: f ? g.dossiers.filter((d) => `${d.title} ${d.label} ${d.question}`.toLowerCase().includes(f)) : g.dossiers }))
    .filter((g) => g.dossiers.length > 0);
  return (
    <>
      {shown.map((g) => (
        <section key={g.id} className="ds-group">
          <h3 className="ds-group-title">{g.title}</h3>
          <ul className="ds-list">
            {g.dossiers.map((d) => (
              <li key={d.id}>
                <button type="button" onClick={() => openDossier(d.id)}>
                  <span className="ds-list-label">{d.label}</span>
                  <span className="ds-list-title">{d.title}</span>
                  <span className="ds-list-question">{d.question}</span>
                  <ArrowRight size={15} className="ds-go" aria-hidden />
                </button>
              </li>
            ))}
          </ul>
        </section>
      ))}
      {shown.length === 0 && <p className="muted">{t('dossier.count', { n: 0 })}</p>}
    </>
  );
}

function useVerses(canonFrom: number, canonTo: number, lang: string): PassageText | null {
  const [text, setText] = useState<PassageText | null>(null);
  useEffect(() => {
    setText(null);
    if (!inTauri()) return;
    let alive = true;
    api
      .passageText([bibleVersionForLang(lang)], canonFrom, canonTo)
      .then((r) => alive && setText(r[0] ?? null))
      .catch(() => alive && setText(null));
    return () => {
      alive = false;
    };
  }, [canonFrom, canonTo, lang]);
  return text;
}

function DossierView({ id }: { id: string }) {
  const t = useT();
  const lang = useSettings((s) => s.uiLang);
  const index = dossierById(id, lang);
  const [page, setPage] = useState<DossierPage | null>(null);
  const [missing, setMissing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const range = page?.dossier ?? index;
  const verses = useVerses(range?.canonFrom ?? 0, range?.canonTo ?? 0, lang);

  useEffect(() => {
    setPage(null);
    setError(null);
    setMissing(false);
    if (!inTauri()) return;
    let alive = true;
    dossierApi
      .get(id, lang)
      .then((p) => alive && setPage(p))
      .catch((e: unknown) => {
        if (!alive) return;
        if (String(e).includes('dossiers.szdb')) setMissing(true);
        else setError(errorText(e, t));
      });
    return () => {
      alive = false;
    };
  }, [id, lang, t]);

  if (!index) return <p className="muted">{t('dossier.count', { n: 0 })}</p>;
  const d = page?.dossier;
  const copy = () => {
    void navigator.clipboard.writeText(`socinusstudio://dossier/${id}`).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    });
  };
  return (
    <article className="ds-page">
      <p className="ds-kicker">
        <Scale size={14} aria-hidden /> {d?.groupTitle ?? ''}
      </p>
      <h2 className="ds-title">{index.title}</h2>
      <button type="button" className="ds-ref" onClick={() => openRange(index.canonFrom, index.canonTo)}>
        {index.label}
      </button>
      <p className="ds-question">{index.question}</p>
      {verses && verses.verses.length > 0 && (
        <blockquote className="ds-verse">
          {verses.verses.map((v) => (
            <span key={v.canonId}>
              <sup>{v.verse}</sup>
              {v.text}{' '}
            </span>
          ))}
          <cite>{verses.version}</cite>
        </blockquote>
      )}
      <div className="ds-actions">
        <button type="button" className="ds-btn" onClick={() => openRange(index.canonFrom, index.canonTo)}>
          <BookOpen size={14} aria-hidden /> {t('dossier.openReader')}
        </button>
        <button
          type="button"
          className="ds-btn"
          onClick={() => {
            useLinks.getState().setPassage('A', passageOf(index.canonFrom, index.canonTo));
            openPanel('guide', { group: 'A' }, { reuse: true });
          }}
        >
          <Compass size={14} aria-hidden /> {t('dossier.guide')}
        </button>
        <button type="button" className="ds-btn" onClick={() => openPanel('drill', { dossier: id, nav: Date.now() }, { reuse: true })}>
          <GraduationCap size={14} aria-hidden /> {t('dossier.train')}
        </button>
        <button type="button" className="ds-btn" onClick={copy}>
          <Link2 size={14} aria-hidden /> {copied ? t('dossier.copied') : t('dossier.copyLink')}
        </button>
      </div>
      {missing && <p className="ds-notice">{t('dossier.missing')}</p>}
      {error && <p className="error">{error}</p>}
      {d && (
        <>
          {d.keyTerms.length > 0 && (
            <section className="ds-sec">
              <h3 className="ds-h">{t('dossier.terms')}</h3>
              <KeyTerms terms={d.keyTerms} />
            </section>
          )}
          {d.textNote && (
            <section className="ds-sec">
              <h3 className="ds-h">{t('dossier.textNote')}</h3>
              <p className="ds-prose">{d.textNote}</p>
            </section>
          )}
          <div className="ds-readings">
            <ReadingView reading={d.common} side="common" title={t('dossier.common')} />
            <ReadingView reading={d.socinian} side="socinian" title={t('dossier.socinian')} />
          </div>
          {d.background && (
            <section className="ds-sec">
              <h3 className="ds-h">{t('dossier.background')}</h3>
              <p className="ds-prose">{d.background}</p>
            </section>
          )}
          {d.compare.length > 0 && (
            <section className="ds-sec">
              <h3 className="ds-h">{t('dossier.compare')}</h3>
              <div className="ds-chips">
                {d.compare.map((c) => (
                  <button key={c.canonFrom} type="button" className="ds-chip" onClick={() => openRange(c.canonFrom, c.canonTo)} {...refAttrs(c.canonFrom, c.canonTo)}>
                    {refLabel(c.canonFrom, c.canonTo, lang)}
                  </button>
                ))}
              </div>
            </section>
          )}
          {page.related.length > 0 && (
            <section className="ds-sec">
              <h3 className="ds-h">{t('dossier.related')}</h3>
              <ul className="ds-related">
                {page.related.map((r) => (
                  <li key={r.id}>
                    <button type="button" onClick={() => openDossier(r.id)} {...instantAttrs('dossier', r.id)}>
                      <span className="ds-list-label">{r.label}</span> {r.title}
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </>
      )}
      <section className="ds-sec">
        <h3 className="ds-h">
          <ScrollText size={13} aria-hidden /> {t('dossier.works')}
        </h3>
        <WorkPassages canonFrom={index.canonFrom} canonTo={index.canonTo} />
      </section>
    </article>
  );
}

export function DossierPanel(props: PanelProps) {
  const t = useT();
  const id = typeof props.params.id === 'string' ? props.params.id : null;
  const [filter, setFilter] = useState('');
  const back = () => props.api.updateParameters({ ...props.params, id: null });
  return (
    <div className="panel dossier">
      <PanelHeader props={props}>
        <Scale size={15} aria-hidden />
        <span className="panel-title">{t('panel.dossier')}</span>
      </PanelHeader>
      <div className="ds-scroll" {...FIND_ROOT}>
        <div className="ds-wrap">
          {id ? (
            <>
              <button type="button" className="ds-link" onClick={back}>
                <ArrowLeft size={14} /> {t('dossier.back')}
              </button>
              <DossierView key={id} id={id} />
            </>
          ) : (
            <>
              <p className="ds-intro">{t('dossier.intro')}</p>
              <div className="ds-toolbar">
                <input className="ds-filter" type="search" value={filter} placeholder={t('dossier.filter')} aria-label={t('dossier.filter')} onChange={(e) => setFilter(e.target.value)} />
                <button type="button" className="ds-btn" onClick={() => openPanel('drill', {}, { reuse: true })}>
                  <GraduationCap size={14} aria-hidden /> {t('dossier.trainer')}
                </button>
                <button type="button" className="ds-btn" onClick={() => openPanel('rebuttal', {}, { reuse: true })}>
                  <ScrollText size={14} aria-hidden /> {t('dossier.rebuttal')}
                </button>
              </div>
              <DossierList filter={filter} />
            </>
          )}
        </div>
      </div>
    </div>
  );
}
