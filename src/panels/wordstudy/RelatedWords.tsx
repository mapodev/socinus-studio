/**
 * "Root and related words" (from the derivations in Strong's lexicon) with checkboxes that include
 * a word in the translation chart, and the Septuagint section (Hebrew words a Greek lemma stands
 * for in the LXX, by verse statistics). A lemma click studies that word.
 */
import { useEffect, useState } from 'react';
import type { Testament } from '../../ipc/api';
import { variantsApi, type RelatedWords as Related, type Septuagint } from '../../ipc/variants';
import { useT } from '../../app/i18n';
import { useSettings } from '../../app/store';
import { LangBadge } from '../lexicon/LangBadge';
import { MAX_WITH } from './variantModel';
import { plural } from './variantTexts';

function Lemma({ testament, lemma, number, onOpen }: { testament: Testament; lemma: string | null; number: number; onOpen: () => void }) {
  const t = useT();
  const hebrew = testament === 'OT';
  const id = `${hebrew ? 'H' : 'G'}${number}`;
  return (
    <button type="button" className="ws-rel-open" onClick={onOpen} title={t('wordstudy.related.open', { word: id })}>
      <span className={`ws-rel-lemma ${hebrew ? 'hebrew' : 'greek'}`} lang={hebrew ? 'he' : 'grc'}>
        {lemma ?? id}
      </span>
      <span className="ws-rel-id">{id}</span>
    </button>
  );
}

export function RelatedWords({
  testament,
  strong,
  included,
  onToggle,
  onOpen,
}: {
  testament: Testament;
  strong: number;
  included: number[];
  onToggle: (n: number) => void;
  onOpen: (testament: Testament, n: number) => void;
}) {
  const t = useT();
  const uiLang = useSettings((s) => s.uiLang);
  const [data, setData] = useState<Related | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    setData(null);
    setError(null);
    variantsApi
      .related(testament, strong, uiLang)
      .then((d) => live && setData(d))
      .catch(() => live && setError('wordstudy.related.error'));
    return () => {
      live = false;
    };
  }, [testament, strong, uiLang]);
  if (error) return <p className="error">{t(error)}</p>;
  if (!data) return <p className="muted">{t('wordstudy.chart.loading')}</p>;
  if (data.items.length === 0) return <p className="muted">{t('wordstudy.related.none')}</p>;
  const full = included.length >= MAX_WITH;
  return (
    <>
      <p className="ws-hint">{t('wordstudy.related.hint', { n: MAX_WITH })}</p>
      <table className="ws-rel">
        <thead className="ws-sr-only">
          <tr>
            <th scope="col">{t('wordstudy.related.col.include')}</th>
            <th scope="col">{t('wordstudy.related.col.word')}</th>
            <th scope="col">{t('wordstudy.related.col.gloss')}</th>
            <th scope="col">{t('wordstudy.related.col.relation')}</th>
            <th scope="col">{t('wordstudy.related.col.n')}</th>
          </tr>
        </thead>
        <tbody>
          {data.items.map((w) => {
            const on = included.includes(w.number);
            const id = `${testament === 'OT' ? 'H' : 'G'}${w.number}`;
            return (
              <tr key={w.number} className={on ? 'on' : ''}>
                <td className="ws-rel-check">
                  <input
                    type="checkbox"
                    checked={on}
                    disabled={(!on && full) || w.n === 0}
                    onChange={() => onToggle(w.number)}
                    aria-label={t('wordstudy.related.include', { word: w.lemma ?? id })}
                  />
                </td>
                <th scope="row">
                  <Lemma testament={testament} lemma={w.lemma} number={w.number} onOpen={() => onOpen(testament, w.number)} />
                </th>
                <td className="ws-rel-gloss">
                  {w.gloss?.text}
                  <LangBadge text={w.gloss} />
                </td>
                <td className={`ws-rel-kind ${w.relation}`}>{t(`wordstudy.related.${w.relation}`)}</td>
                <td className="ws-rel-n">{w.n.toLocaleString(uiLang)}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {data.more > 0 && <p className="ws-hint">{t(plural('wordstudy.related.more', data.more, uiLang), { n: data.more })}</p>}
    </>
  );
}

export function SeptuagintSection({ testament, strong, onOpen }: { testament: Testament; strong: number; onOpen: (testament: Testament, n: number) => void }) {
  const t = useT();
  const uiLang = useSettings((s) => s.uiLang);
  const [data, setData] = useState<Septuagint | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    setData(null);
    setError(null);
    if (testament !== 'NT') return;
    variantsApi
      .septuagint(testament, strong, uiLang)
      .then((d) => live && setData(d))
      .catch(() => live && setError('wordstudy.lxx.error'));
    return () => {
      live = false;
    };
  }, [testament, strong, uiLang]);
  if (testament !== 'NT') return <p className="muted">{t('wordstudy.lxx.greekOnly')}</p>;
  if (error) return <p className="error">{t(error)}</p>;
  if (!data) return <p className="muted">{t('wordstudy.chart.loading')}</p>;
  if (!data.available) return <p className="muted">{t('wordstudy.lxx.unavailable')}</p>;
  const fmt = (n: number) => n.toLocaleString(uiLang);
  const max = Math.max(0.0001, ...data.items.map((i) => i.score));
  return (
    <>
      <p className="ws-hint">{t('wordstudy.lxx.hint', { forms: fmt(data.forms), verses: fmt(data.verses) })}</p>
      {data.partial && <p className="ws-hint">{t('wordstudy.lxx.partial', { limit: fmt(data.limit) })}</p>}
      {data.items.length === 0 ? (
        <p className="muted">{t('wordstudy.lxx.none')}</p>
      ) : (
        <table className="ws-rel ws-lxx">
          <thead className="ws-sr-only">
            <tr>
              <th scope="col">{t('wordstudy.related.col.word')}</th>
              <th scope="col">{t('wordstudy.related.col.gloss')}</th>
              <th scope="col">{t('wordstudy.lxx.col.strength')}</th>
              <th scope="col">{t('wordstudy.lxx.col.verses')}</th>
            </tr>
          </thead>
          <tbody>
            {data.items.map((w) => (
              <tr key={w.number}>
                <th scope="row">
                  <Lemma testament="OT" lemma={w.lemma} number={w.number} onOpen={() => onOpen('OT', w.number)} />
                </th>
                <td className="ws-rel-gloss">
                  {w.gloss?.text}
                  <LangBadge text={w.gloss} />
                </td>
                <td className="ws-lxx-bar" title={t('wordstudy.lxx.score', { score: w.score.toLocaleString(uiLang, { maximumFractionDigits: 2 }) })}>
                  <span style={{ width: `${Math.max(3, (w.score / max) * 100)}%` }} />
                </td>
                <td className="ws-rel-n">{t(plural('wordstudy.lxx.verses', w.n, uiLang), { n: fmt(w.n) })}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </>
  );
}
