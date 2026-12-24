/**
 * Dispute dossiers (FEATURES D6, B09 light): the list of the 63 dossiers in their eight groups and
 * the dossier page — passage, question, key words of the original text, the received reading and
 * the Socinian answer with their typed arguments, history of interpretation, compare passages,
 * related dossiers and the work passages (three at a time, through the guard). "Read aloud" speaks
 * the page as shown, section by section (`speech.ts`, `ReadAloud.tsx`).
 *
 * Full texts come from `dossiers.szdb` (`dossierApi.get`, counted by the read throttle); without
 * the package the page shows the index (title, question) and the work passages.
 */
import './dossier.css';
import './texts';
import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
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
import { useDossierReadAloud } from './ReadAloud';
import { dossierSections } from './speech';
import { DossierOnAir } from './live';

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

/** The passage in the free edition of the UI language; `undefined` while it loads, `null` without one. */
function useVerses(canonFrom: number, canonTo: number, lang: string): PassageText | null | undefined {
  const [text, setText] = useState<PassageText | null | undefined>(undefined);
  useEffect(() => {
    setText(undefined);
    if (!inTauri()) {
      setText(null);
      return;
    }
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

function DossierView({ id, barSlot }: { id: string; barSlot: HTMLElement | null }) {
  const t = useT();
  const lang = useSettings((s) => s.uiLang);
  const index = useMemo(() => dossierById(id, lang), [id, lang]);
  const [page, setPage] = useState<DossierPage | null>(null);
  const [missing, setMissing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const range = page?.dossier ?? index;
  const verses = useVerses(range?.canonFrom ?? 0, range?.canonTo ?? 0, lang);
  const pageRef = useRef<HTMLElement>(null);
  // Read aloud speaks what this page shows (no request of its own, see `speech.ts`).
  const sections = useMemo(
    () => (index ? dossierSections(index, verses?.verses ?? [], page?.dossier ?? null, t) : []),
    [index, verses, page, t],
  );
  const ready = (page != null || missing || error != null || !inTauri()) && verses !== undefined;
  const speech = useDossierReadAloud({ sections, lang: page?.dossier.lang ?? lang, ready, rootRef: pageRef });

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
    <article className="ds-page" ref={pageRef}>
      <p className="ds-kicker">
        <Scale size={14} aria-hidden /> {d?.groupTitle ?? ''}
      </p>
      <header className="ds-head" data-speak-section="head">
        <h2 className="ds-title" data-speak-part="head.title">
          {index.title}
        </h2>
        <button type="button" className="ds-ref" onClick={() => openRange(index.canonFrom, index.canonTo)}>
          {index.label}
        </button>
        <p className="ds-question" data-speak-part="head.question">
          {index.question}
        </p>
      </header>
      {verses && verses.verses.length > 0 && (
        <blockquote className="ds-verse" data-speak-section="verse">
          {verses.verses.map((v) => (
            <span key={v.canonId}>
              <sup>{v.verse}</sup>
              <span data-speak-part={`verse.${v.canonId}`}>{v.text}</span>{' '}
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
        {speech.button}
      </div>
      {missing && <p className="ds-notice">{t('dossier.missing')}</p>}
      {error && <p className="error">{error}</p>}
      {d && (
        <>
          {d.keyTerms.length > 0 && (
            <section className="ds-sec" data-speak-section="terms">
              <h3 className="ds-h" data-speak-part="terms.h">
                {t('dossier.terms')}
              </h3>
              <KeyTerms terms={d.keyTerms} />
            </section>
          )}
          {d.textNote && (
            <section className="ds-sec" data-speak-section="textNote">
              <h3 className="ds-h" data-speak-part="textNote.h">
                {t('dossier.textNote')}
              </h3>
              <p className="ds-prose" data-speak-part="textNote.text">
                {d.textNote}
              </p>
            </section>
          )}
          <div className="ds-readings">
            <ReadingView reading={d.common} side="common" title={t('dossier.common')} />
            <ReadingView reading={d.socinian} side="socinian" title={t('dossier.socinian')} />
          </div>
          {d.background && (
            <section className="ds-sec" data-speak-section="background">
              <h3 className="ds-h" data-speak-part="background.h">
                {t('dossier.background')}
              </h3>
              <p className="ds-prose" data-speak-part="background.text">
                {d.background}
              </p>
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
      <p className="sr-only" aria-live="polite">
        {speech.announcement}
      </p>
      {barSlot && speech.bar ? createPortal(speech.bar, barSlot) : null}
    </article>
  );
}

export function DossierPanel(props: PanelProps) {
  const t = useT();
  const id = typeof props.params.id === 'string' ? props.params.id : null;
  const [filter, setFilter] = useState('');
  // The read-aloud bar of the page sits below the scroll area (always in reach, also by keyboard).
  const [barSlot, setBarSlot] = useState<HTMLDivElement | null>(null);
  const back = () => props.api.updateParameters({ ...props.params, id: null });
  return (
    <div className="panel dossier">
      <PanelHeader props={props}>
        <Scale size={15} aria-hidden />
        <span className="panel-title">{t('panel.dossier')}</span>
        <DossierOnAir id={id} />
      </PanelHeader>
      <div className="ds-scroll" {...FIND_ROOT}>
        <div className="ds-wrap">
          {id ? (
            <>
              <button type="button" className="ds-link" onClick={back}>
                <ArrowLeft size={14} /> {t('dossier.back')}
              </button>
              <DossierView key={id} id={id} barSlot={barSlot} />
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
      <div ref={setBarSlot} className="ds-bar-slot" />
    </div>
  );
}
