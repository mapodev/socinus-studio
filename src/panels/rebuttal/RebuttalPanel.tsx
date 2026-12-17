/**
 * Rebuttal builder (FEATURES N02): paste an opponent's verse list or text, get one structured
 * response — per passage the dispute dossier (Socinian answer with up to three arguments, the
 * received reading's summary), key original-language terms, Socinian work passages (three at a
 * time through the guard, D3) and the rendering in several free editions with differing words
 * marked. The result is saved as a note document (work passages and dossier text as references
 * only) and from there exported as Markdown or PDF through the existing paths.
 */
import '../dossier/dossier.css';
import './rebuttal.css';
import './texts';
import { useMemo, useRef, useState } from 'react';
import { FileDown, NotebookPen, ScrollText, X } from 'lucide-react';
import { inTauri, userApi } from '../../ipc/api';
import { dossierApi, type Rebuttal, type RebuttalEntry } from '../../ipc/dossier';
import { useT } from '../../app/i18n';
import { useSettings } from '../../app/store';
import { errorText } from '../../app/userData';
import { openDocument, openDossier } from '../../app/workspaceApi';
import { savePdf } from '../../app/docExport';
import { PanelHeader } from '../PanelHeader';
import type { PanelProps } from '../registry';
import { refLabel } from '../work/refs';
import { ReadingView, WorkPassages, type LoadedWorks } from '../dossier/parts';
import { termLabel } from '../dossier/terms';
import { openRange } from '../dossier/DossierPanel';
import { MAX_PASSAGES, parseVerseList, type ParsedPassage } from './parse';
import { defaultEditions, markDifferences } from './diff';
import { rebuttalDoc, rebuttalTitle, type RebuttalLabels } from './doc';
import { FIND_ROOT } from '../../app/find/registry';

const ALL_EDITIONS = ['LUT1912', 'ELB1905', 'KJV', 'BSB', 'PLBG'];

function Entry({ e, onWorks }: { e: RebuttalEntry; onWorks: (w: LoadedWorks) => void }) {
  const t = useT();
  const lang = useSettings((s) => s.uiLang);
  const diffs = useMemo(() => markDifferences(e.renderings.map((r) => ({ version: r.version, text: r.verses.map((v) => v.text).join(' ') }))), [e]);
  const d = e.dossier;
  return (
    <section className="rb-entry">
      <header className="rb-entry-head">
        <button type="button" className="ds-ref" onClick={() => openRange(e.canonFrom, e.canonTo)}>
          {refLabel(e.canonFrom, e.canonTo, lang)}
        </button>
        {d ? (
          <button type="button" className="rb-dossier" onClick={() => openDossier(d.id)} title={t('rebuttal.openDossier')}>
            {d.title}
          </button>
        ) : (
          <span className="muted small">{t('rebuttal.noDossier')}</span>
        )}
      </header>
      {d && <p className="rb-question">{d.question}</p>}
      {d?.socinian && (
        <div className="rb-readings">
          <ReadingView reading={d.socinian} side="socinian" title={t('rebuttal.socinian')} />
          {d.common && <ReadingView reading={{ summary: d.common, arguments: [] }} side="common" title={t('rebuttal.received')} />}
        </div>
      )}
      {e.terms.length > 0 && (
        <div className="rb-block">
          <h4 className="rb-h">{t('rebuttal.terms')}</h4>
          <ul className="rb-terms">
            {e.terms.map((k) => (
              <li key={`${k.testament}${k.strong}`}>
                <span className="rb-term">{termLabel(k)}</span>
                {k.note && <span className="muted"> — {k.note}</span>}
              </li>
            ))}
          </ul>
        </div>
      )}
      {e.renderings.length > 0 && (
        <div className="rb-block">
          <h4 className="rb-h">{t('rebuttal.renderings')}</h4>
          <dl className="rb-renderings">
            {e.renderings.map((r, i) => (
              <div key={r.version}>
                <dt>{r.version}</dt>
                <dd>{diffs[i]!.map((p, j) => (p.differs ? <mark key={j}>{p.text}</mark> : <span key={j}>{p.text}</span>))}</dd>
              </div>
            ))}
          </dl>
        </div>
      )}
      <div className="rb-block">
        <h4 className="rb-h">{t('rebuttal.works')}</h4>
        <WorkPassages canonFrom={e.canonFrom} canonTo={e.canonTo} onChange={onWorks} />
      </div>
    </section>
  );
}

export function RebuttalPanel(props: PanelProps) {
  const t = useT();
  const lang = useSettings((s) => s.uiLang);
  const [text, setText] = useState(typeof props.params.text === 'string' ? props.params.text : '');
  const [removed, setRemoved] = useState<Set<string>>(new Set());
  const [editions, setEditions] = useState<string[]>(() => defaultEditions(lang));
  const [result, setResult] = useState<Rebuttal | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const works = useRef(new Map<number, LoadedWorks>());

  const parsed = useMemo(() => parseVerseList(text, lang), [text, lang]);
  const key = (p: ParsedPassage) => `${p.numbering}:${p.canonFrom}-${p.canonTo}`;
  const passages = parsed.passages.filter((p) => !removed.has(key(p)));

  const build = () => {
    if (!inTauri() || passages.length === 0) return;
    setBusy(true);
    setSaved(null);
    works.current = new Map();
    dossierApi
      .rebuttal(
        passages.map((p) => ({ canonFrom: p.canonFrom, canonTo: p.canonTo, numbering: p.numbering })),
        lang,
        ALL_EDITIONS.filter((e) => editions.includes(e)),
      )
      .then((r) => {
        setResult(r);
        setError(null);
      })
      .catch((e: unknown) => setError(errorText(e, t)))
      .finally(() => setBusy(false));
  };

  const labels = (): RebuttalLabels => ({
    intro: t('rebuttal.docIntro'),
    received: t('rebuttal.received'),
    socinian: t('rebuttal.socinian'),
    terms: t('rebuttal.terms'),
    renderings: t('rebuttal.renderings'),
    works: t('rebuttal.works'),
    dossier: t('rebuttal.dossier'),
    noDossier: t('rebuttal.noDossier'),
    kinds: { grammar: t('dossier.kind.grammar'), context: t('dossier.kind.context'), parallel: t('dossier.kind.parallel'), text: t('dossier.kind.text') },
  });

  const save = async (pdf: boolean) => {
    if (!result) return;
    try {
      const title = rebuttalTitle(result, t('rebuttal.title'), lang);
      const doc = await userApi.createDocument(title, rebuttalDoc(result, works.current, labels(), lang), [t('rebuttal.title')]);
      if (pdf) await savePdf(doc, { lang, leader: false });
      else openDocument(doc.id);
      setSaved(title);
    } catch (e) {
      setError(errorText(e, t));
    }
  };

  return (
    <div className="panel dossier rebuttal">
      <PanelHeader props={props}>
        <ScrollText size={15} aria-hidden />
        <span className="panel-title">{t('panel.rebuttal')}</span>
      </PanelHeader>
      <div className="ds-scroll" {...FIND_ROOT}>
        <div className="ds-wrap">
          <p className="ds-intro">{t('rebuttal.intro')}</p>
          <textarea
            className="rb-input"
            value={text}
            rows={5}
            placeholder={t('rebuttal.placeholder')}
            aria-label={t('rebuttal.placeholder')}
            onChange={(e) => {
              setText(e.target.value);
              props.api.updateParameters({ ...props.params, text: e.target.value });
            }}
          />
          <div className="rb-found">
            <span className="muted small">{passages.length > 0 ? t('rebuttal.found', { n: passages.length }) : t('rebuttal.none')}</span>
            {passages.map((p) => (
              <span key={key(p)} className="rb-chip" title={p.raw}>
                {refLabel(p.canonFrom, p.canonTo, p.numbering === 'KJV' ? 'en' : 'de')}
                <button type="button" aria-label={t('rebuttal.remove')} onClick={() => setRemoved((s) => new Set(s).add(key(p)))}>
                  <X size={11} />
                </button>
              </span>
            ))}
          </div>
          {parsed.truncated && <p className="muted small">{t('rebuttal.truncated', { n: MAX_PASSAGES })}</p>}
          <div className="ds-toolbar">
            <span className="muted small">{t('rebuttal.editions')}</span>
            {ALL_EDITIONS.map((e) => (
              <button
                key={e}
                type="button"
                className="ds-btn"
                aria-pressed={editions.includes(e)}
                onClick={() => setEditions((list) => (list.includes(e) ? list.filter((x) => x !== e) : [...list, e]))}
              >
                {e}
              </button>
            ))}
            <button type="button" className="ds-btn primary" disabled={busy || passages.length === 0} onClick={build}>
              {t('rebuttal.build')}
            </button>
          </div>
          {error && <p className="error">{error}</p>}
          {result && (
            <>
              {result.dossiersMissing && <p className="ds-notice">{t('rebuttal.missing')}</p>}
              {result.budgetExhausted && <p className="ds-notice">{t('rebuttal.budget')}</p>}
              {result.paused && <p className="ds-notice">{t('rebuttal.paused')}</p>}
              <div className="ds-actions rb-export">
                <button type="button" className="ds-btn" onClick={() => void save(false)}>
                  <NotebookPen size={14} aria-hidden /> {t('rebuttal.saveNote')}
                </button>
                <button type="button" className="ds-btn" onClick={() => void save(true)}>
                  <FileDown size={14} aria-hidden /> {t('rebuttal.pdf')}
                </button>
                {saved && <span className="muted small">{t('rebuttal.saved', { t: saved })}</span>}
              </div>
              <p className="muted small">{t('rebuttal.differs')}</p>
              {result.entries.map((e, i) => (
                <Entry key={`${i}-${e.canonFrom}`} e={e} onWorks={(w) => works.current.set(i, w)} />
              ))}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
