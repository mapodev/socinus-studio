/**
 * One key passage of the witness view (V040 feature 4): readings with the editions that print them
 * and their oldest witnesses, printing history, early critics, notes, unverified points (badge,
 * apart from the facts) and the numbered sources every claim points to. Neutral reference tone;
 * the source notes stay in English as in the sources.
 */
import { Milestone, Scale } from 'lucide-react';
import { useSettings, type LinkGroup } from '../../app/store';
import { useT } from '../../app/i18n';
import { openDossier, openPanel } from '../../app/workspaceApi';
import { readingLabel } from '../plans/plans';
import { editionLabel, numberedSources, printRows, raisedParts, type KeyPassage } from './keyPassages';
import { variantFor } from './variants';
import { openEdition, useSourceEditions } from './shared';

function Refs({ ids, index }: { ids: readonly string[]; index: Map<string, number> }) {
  const ns = ids.map((id) => index.get(id)).filter((n): n is number => n != null);
  if (ns.length === 0) return null;
  return <sup className="tc-kp-refs">[{ns.join(', ')}]</sup>;
}

/** Sigla of the sources with their raised letters ("D^p" as Dᵖ). */
const raised = (text: string) => raisedParts(text).map((s, i) => (s.raised ? <sup key={i}>{s.text}</sup> : s.text));

export function KeyPassageCard({ p, group, onOpen }: { p: KeyPassage; group: LinkGroup | null; onOpen: (canon: number) => void }) {
  const t = useT();
  const lang = useSettings((s) => s.uiLang);
  const { order, index } = numberedSources(p);
  const { checked, unchecked } = printRows(p);
  const curated = variantFor(p.from);
  const editions = useSourceEditions();
  return (
    <section className="tc-variant tc-kp" data-passage={p.osis}>
      <header>
        <button type="button" className="tc-ref" onClick={() => onOpen(p.from)}>
          {readingLabel([p.from, p.to], lang)}
        </button>
        <span className="tc-badge">{t(`tc.kp.kind.${p.kind}`)}</span>
        {p.uncertain.length > 0 && <span className="tc-kp-unverified-badge">{t('tc.kp.unverifiedCount', { n: p.uncertain.length })}</span>}
      </header>
      <h3 className="tc-kp-title">{p.title[lang]}</h3>
      {curated && <p className="tc-note">{curated.note[lang]}</p>}

      <ol className="tc-kp-readings">
        {p.readings.map((r) => (
          <li key={r.id} className="tc-kp-reading">
            <div className="tc-kp-reading-head">
              <span className="tc-kp-letter">{r.id}</span>
              <span className="tc-kp-greek" lang="grc">
                {r.greek}
              </span>
            </div>
            <p className="tc-kp-gloss" lang="en">
              {r.gloss_en}
              <Refs ids={r.source_ids} index={index} />
            </p>
            <p className="tc-kp-line">
              <span className="tc-kp-label">{t('tc.kp.inText')}</span>{' '}
              {r.in_text_of.length > 0 ? r.in_text_of.map(editionLabel).join(' · ') : <span className="muted">{t('tc.kp.noEdition')}</span>}
            </p>
            {r.witnesses_early.length > 0 && (
              <div className="tc-kp-line">
                <span className="tc-kp-label">{t('tc.kp.witnesses')}</span>
                <ul className="tc-kp-witnesses">
                  {r.witnesses_early.map((w) => (
                    <li key={w.siglum} title={w.note || undefined}>
                      <span className="tc-kp-siglum">{raised(w.siglum)}</span> <span className="tc-kp-century">{w.century}</span>
                      {w.note && (
                        <span className="tc-kp-wnote" lang="en">
                          {' '}
                          — {w.note}
                        </span>
                      )}
                    </li>
                  ))}
                </ul>
              </div>
            )}
            {(r.witnesses_cited || r.note) && (
              <details className="tc-kp-more">
                <summary>{t('tc.kp.moreWitnesses')}</summary>
                {r.witnesses_cited && <p lang="en">{raised(r.witnesses_cited)}</p>}
                {r.note && <p lang="en">{raised(r.note)}</p>}
              </details>
            )}
          </li>
        ))}
      </ol>

      <div className="tc-kp-block">
        <h4>{t('tc.kp.print')}</h4>
        {checked.length > 0 && (
          <table className="tc-kp-table">
            <tbody>
              {checked.map((e) => (
                <tr key={e.edition}>
                  <th>{e.edition}</th>
                  <td>
                    <span className="tc-kp-letter">{e.reading_id}</span>
                    <Refs ids={e.source_ids} index={index} />
                    {e.note && (
                      <span className="tc-kp-wnote" lang="en">
                        {' '}
                        {e.note}
                      </span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {unchecked.length > 0 && (
          <p className="tc-kp-unchecked">
            <span className="tc-kp-unchecked-tag">{t('tc.kp.unchecked')}</span> {unchecked.map((e) => e.edition).join(' · ')}
          </p>
        )}
      </div>

      {p.early_critics.length > 0 && (
        <div className="tc-kp-block">
          <h4>{t('tc.kp.critics')}</h4>
          <ul className="tc-kp-critics" lang="en">
            {p.early_critics.map((c) => (
              <li key={c.who}>
                <strong>{c.who}</strong>: {c.what}
                <Refs ids={c.source_ids} index={index} />
              </li>
            ))}
          </ul>
        </div>
      )}

      {p.notes && (
        <div className="tc-kp-block">
          <h4>{t('tc.kp.notes')}</h4>
          <p className="tc-kp-wnote" lang="en">
            {raised(p.notes)}
          </p>
        </div>
      )}

      {p.uncertain.length > 0 && (
        <div className="tc-kp-block tc-kp-uncertain" role="note">
          <h4>
            <span className="tc-kp-unverified-badge">{t('tc.kp.unverified')}</span> {t('tc.kp.unverifiedHead')}
          </h4>
          <ul lang="en">
            {p.uncertain.map((u) => (
              <li key={u}>{raised(u)}</li>
            ))}
          </ul>
        </div>
      )}

      <details className="tc-kp-block tc-kp-sources">
        <summary>{t('tc.kp.sources', { n: order.length })}</summary>
        <ol>
          {order.map((s) => (
            <li key={s.id}>
              {s.title} <span className="tc-kp-url">{s.url}</span> <span className="muted">{t('tc.kp.accessed', { date: s.accessed })}</span>
            </li>
          ))}
        </ol>
      </details>

      <div className="tc-variant-foot">
        {(['tr', 'na'] as const).map((k) =>
          editions[k] ? (
            <button key={k} type="button" className="tc-link" onClick={() => openEdition(editions[k]!.code, p.from, group)}>
              {t('tc.openEdition', { edition: editions[k]!.title })}
            </button>
          ) : null,
        )}
        {p.dossiers.map((d) => (
          <button key={d.id} type="button" className="tc-link" onClick={() => openDossier(d.id)}>
            <Scale size={14} aria-hidden /> {t('tc.kp.dossier', { title: d.title[lang] })}
          </button>
        ))}
        <button type="button" className="tc-link" onClick={() => openPanel('timeline', { group, canonId: p.from }, { reuse: true })}>
          <Milestone size={14} aria-hidden /> {t('tc.kp.timeline')}
        </button>
      </div>
    </section>
  );
}
