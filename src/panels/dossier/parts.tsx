/**
 * Building blocks of the dossier page, shared with the objection trainer and the rebuttal builder:
 * a reading with its typed arguments, the key-term list and the paged work passages (three per
 * request, FEATURES D3). The `data-speak-*` marks name the texts read aloud on the dossier page
 * (`speech.ts`).
 */
import './dossier.css';
import './texts';
import { useEffect, useEffectEvent, useState } from 'react';
import { dossierApi, type DossierKeyTerm, type DossierReading, type WorkAnchor } from '../../ipc/dossier';
import type { ContextHit } from '../../ipc/context';
import { inTauri } from '../../ipc/api';
import { useT } from '../../app/i18n';
import { useSettings } from '../../app/store';
import { errorText } from '../../app/userData';
import { openEntity } from '../../app/workspaceApi';
import { Hit } from '../context/ContextRail';
import { strongId } from './terms';
import { wordAttrs } from '../../app/instantTargets';

export function ReadingView({ reading, title, side, limit }: { reading: DossierReading; title?: string; side: 'common' | 'socinian'; limit?: number }) {
  const t = useT();
  const args = limit != null ? reading.arguments.slice(0, limit) : reading.arguments;
  return (
    <section className={`ds-reading ${side}`} data-speak-section={side}>
      {title && (
        <h3 className="ds-reading-title" data-speak-part={`${side}.h`}>
          {title}
        </h3>
      )}
      <p className="ds-summary" data-speak-part={`${side}.summary`}>
        {reading.summary}
      </p>
      {args.length > 0 && (
        <ol className="ds-args">
          {args.map((a, i) => (
            <li key={i}>
              <span className={`ds-kind k-${a.kind}`} data-speak-part={`${side}.${i}.kind`}>
                {t(`dossier.kind.${a.kind}`)}
              </span>
              <span data-speak-part={`${side}.${i}.text`}>{a.text}</span>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}

export function KeyTerms({ terms }: { terms: DossierKeyTerm[] }) {
  return (
    <ul className="ds-terms">
      {terms.map((k, i) => (
        <li key={`${k.testament}${k.strong}`} className="ds-term">
          <button type="button" className="ds-term-head" onClick={() => openEntity('word', strongId(k))} {...wordAttrs(k.testament, k.strong)}>
            <span className={`ds-lemma${k.testament === 'OT' ? ' hebrew' : ''}`} lang={k.testament === 'OT' ? 'he' : 'grc'}>
              {k.lemma ?? strongId(k)}
            </span>
            {k.translit && (
              <span className="ds-translit" data-speak-part={`terms.${i}.translit`}>
                {k.translit}
              </span>
            )}
            <span className="ds-strong">{strongId(k)}</span>
            {k.gloss?.text && (
              <span className="ds-gloss" data-speak-part={k.gloss.fallback ? undefined : `terms.${i}.gloss`}>
                {k.gloss.text}
              </span>
            )}
          </button>
          <p className="ds-term-note" data-speak-part={`terms.${i}.note`}>
            {k.note}
          </p>
        </li>
      ))}
    </ul>
  );
}

export interface LoadedWorks {
  hits: ContextHit[];
  anchors: (WorkAnchor | null)[];
}

/**
 * Work passages citing a range: the first three on mount, three more per click. `onChange` gets
 * everything loaded so far (the rebuttal document takes exactly what the user saw).
 */
export function WorkPassages({ canonFrom, canonTo, onChange }: { canonFrom: number; canonTo: number; onChange?: (w: LoadedWorks) => void }) {
  const t = useT();
  const uiLang = useSettings((s) => s.uiLang);
  const [works, setWorks] = useState<LoadedWorks>({ hits: [], anchors: [] });
  const [total, setTotal] = useState<number | null>(null);
  const [fallback, setFallback] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = (offset: number, base: LoadedWorks) => {
    if (!inTauri()) return;
    setBusy(true);
    dossierApi
      .passages(canonFrom, canonTo, uiLang, offset)
      .then((p) => {
        const next = { hits: [...base.hits, ...p.passages.hits], anchors: [...base.anchors, ...p.anchors] };
        setWorks(next);
        setTotal(p.passages.total);
        setFallback(p.langFallback ? p.lang : null);
        setError(null);
        onChange?.(next);
      })
      .catch((e: unknown) => setError(errorText(e, t)))
      .finally(() => setBusy(false));
  };

  const loadFirst = useEffectEvent((empty: LoadedWorks) => load(0, empty));
  useEffect(() => {
    const empty = { hits: [], anchors: [] };
    setWorks(empty);
    setTotal(null);
    loadFirst(empty);
  }, [canonFrom, canonTo, uiLang]);

  const left = total != null ? total - works.hits.length : 0;
  return (
    <div className="ds-works">
      {fallback && <p className="muted small">{t('dossier.works.fallback', { lang: fallback.toUpperCase() })}</p>}
      {works.hits.map((h) => (
        <Hit key={h.refId} hit={h} />
      ))}
      {total === 0 && <p className="muted small">{t('dossier.works.none')}</p>}
      {error && <p className="error small">{error}</p>}
      {left > 0 && (
        <button type="button" className="ds-link" disabled={busy} onClick={() => load(works.hits.length, works)}>
          {t('dossier.works.more', { n: left })}
        </button>
      )}
    </div>
  );
}
