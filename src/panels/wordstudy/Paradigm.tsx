/**
 * Paradigm explorer (V040-ACCORDANCE #10): every attested form of the studied lemma as grammar
 * tables with counts (`paradigmModel.ts`, data from `grammar_paradigm` = STEPBible TAGNT/TAHOT of
 * the open package). A click on a cell opens the grammar search prefilled with that parsing, which
 * lists the verses. Lazy-loaded by the word study.
 */
import { useEffect, useMemo, useState } from 'react';
import { useT, type UiLang } from '../../app/i18n';
import { errorText } from '../../app/userData';
import { useSettings } from '../../app/store';
import { openPanel } from '../../app/workspaceApi';
import { grammarApi, type GrammarBasis, type GrammarDim, type ParadigmDto } from '../../ipc/grammar';
import { morphValueLabel } from '../lexicon/morphLabels';
import { stateForWord } from '../search/grammar/model';
import '../search/grammar/texts';
import { buildTables, type Feats, type PCell, type PTable } from './paradigmModel';
import './paradigmTexts';

type Short = readonly [de: string, en: string, pl: string];
/** Short column labels (full labels in the tooltip). */
const SHORT: Partial<Record<GrammarDim, Readonly<Record<string, Short>>>> = {
  case: { nominative: ['Nom.', 'nom.', 'M.'], genitive: ['Gen.', 'gen.', 'D.'], dative: ['Dat.', 'dat.', 'C.'], accusative: ['Akk.', 'acc.', 'B.'], vocative: ['Vok.', 'voc.', 'W.'] },
  number: { singular: ['Sg.', 'sg.', 'lp.'], plural: ['Pl.', 'pl.', 'lm.'], dual: ['Du.', 'du.', 'lpodw.'] },
  gender: { masculine: ['m.', 'm.', 'm.'], feminine: ['f.', 'f.', 'ż.'], neuter: ['n.', 'n.', 'n.'], common: ['c.', 'c.', 'w.'], both: ['m./f.', 'm./f.', 'm./ż.'] },
  person: { '1': ['1.', '1st', '1.'], '2': ['2.', '2nd', '2.'], '3': ['3.', '3rd', '3.'] },
  state: { absolute: ['abs.', 'abs.', 'abs.'], construct: ['cstr.', 'cstr.', 'cstr.'], determined: ['det.', 'det.', 'det.'] },
};
const LANG_I: Record<UiLang, 0 | 1 | 2> = { de: 0, en: 1, pl: 2 };

function shortLabel(dims: readonly GrammarDim[], f: Feats, lang: UiLang): string {
  const parts = dims.filter((d) => f[d]).map((d) => SHORT[d]?.[f[d]!]?.[LANG_I[lang]] ?? morphValueLabel(d, f[d]!, lang));
  return parts.join(' ') || '–';
}

function fullLabel(dims: readonly GrammarDim[], f: Feats, lang: UiLang): string {
  return dims.filter((d) => f[d]).map((d) => morphValueLabel(d, f[d]!, lang)).join(' · ');
}

export interface ParadigmProps {
  testament: 'OT' | 'NT';
  strong: number;
  lemma?: string | null;
}

export default function Paradigm({ testament, strong, lemma }: ParadigmProps) {
  const t = useT();
  const lang = useSettings((s) => s.uiLang);
  // Same basis as the word study's figures (Textus Receptus) unless switched to NA.
  const [basis, setBasis] = useState<GrammarBasis>('tr');
  const [data, setData] = useState<ParadigmDto | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    setData(null);
    setError(null);
    grammarApi
      .paradigm(testament, strong, testament === 'NT' ? basis : 'all')
      .then((d) => live && setData(d))
      .catch((e: unknown) => live && setError(errorText(e, t)));
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [testament, strong, basis]);

  const tables = useMemo(() => (data ? buildTables(data) : []), [data]);

  const open = (cell: PCell) => {
    const form: Partial<Record<GrammarDim, string>> = { ...cell.feats };
    openPanel('search', { tab: 'grammar', grammar: stateForWord({ testament, strong, lemma }, form), grammarBasis: testament === 'NT' ? basis : 'all', grammarAt: Date.now() }, { reuse: true });
  };

  return (
    <div className="ws-paradigm">
      <div className="ws-par-head">
        {data && <span className="ws-par-summary">{t('paradigm.summary', { total: data.total.toLocaleString(lang), forms: data.formCount, parsings: data.cells.length })}</span>}
        {testament === 'NT' && (
          <span className="ws-par-basis" role="group" aria-label={t('paradigm.basis')}>
            {(['tr', 'na'] as const).map((b) => (
              <button key={b} type="button" className={basis === b ? 'active' : ''} aria-pressed={basis === b} title={t(`grammar.basis.${b}`)} onClick={() => setBasis(b)}>
                {t(`paradigm.basis.${b}`)}
              </button>
            ))}
          </span>
        )}
      </div>
      {error && <p className="error">{t('paradigm.error', { error })}</p>}
      {!data && !error && <p className="muted">{t('paradigm.loading')}</p>}
      {data && data.total === 0 && <p className="muted">{t('paradigm.empty')}</p>}
      {data && data.total > 0 && <p className="ws-hint">{t('paradigm.hint')}</p>}
      {tables.map((tb) => (
        <ParadigmTable key={tb.id} table={tb} testament={testament} lang={lang} onOpen={open} />
      ))}
      {data?.truncated && <p className="muted">{t('paradigm.truncated')}</p>}
      {data && data.total > 0 && <p className="ws-par-source">{t('grammar.attribution')}</p>}
    </div>
  );
}

function ParadigmTable({ table, testament, lang, onOpen }: { table: PTable; testament: 'OT' | 'NT'; lang: UiLang; onOpen: (c: PCell) => void }) {
  const t = useT();
  const script = testament === 'OT' ? 'hebrew' : 'greek';
  const title = `${t(`paradigm.kind.${table.kind}`)}${table.pos && table.pos !== 'verb' ? ` · ${morphValueLabel('pos', table.pos, lang)}` : ''}`;
  const plain = table.cols.length <= 1 && table.colDims.length === 0;
  return (
    <section className="ws-par-table">
      <h4>
        {title} <span className="ws-par-n">{table.total.toLocaleString(lang)}</span>
      </h4>
      <div className="ws-par-scroll">
        <table>
          <thead>
            <tr>
              <th scope="col" />
              {table.cols.map((c) => (
                <th key={c.key} scope="col" title={fullLabel(table.colDims, c.feats, lang)}>
                  {plain ? t('paradigm.form') : shortLabel(table.colDims, c.feats, lang)}
                </th>
              ))}
              {table.cols.length > 1 && (
                <th scope="col" className="ws-par-sum">
                  {t('paradigm.sum')}
                </th>
              )}
            </tr>
          </thead>
          <tbody>
            {table.rows.map((r) => (
              <tr key={r.key}>
                <th scope="row">{fullLabel(table.rowDims, r.feats, lang) || '–'}</th>
                {r.cells.map((c, i) => (
                  <td key={table.cols[i]!.key}>
                    {c && (
                      <button
                        type="button"
                        className="ws-par-cell"
                        title={t('paradigm.cell', { label: fullLabel([...table.rowDims, ...table.colDims], c.feats, lang), n: c.count })}
                        onClick={() => onOpen(c)}
                      >
                        <span className="ws-par-count">{c.count}</span>
                        {c.forms.map(([f, n]) => (
                          <span key={f} className={`ws-par-form ${script}`} lang={testament === 'OT' ? 'he' : 'grc'} dir={testament === 'OT' ? 'rtl' : undefined}>
                            {f}
                            {c.forms.length > 1 && <small> {n}</small>}
                          </span>
                        ))}
                        {c.moreForms > 0 && <span className="ws-par-more">{t('paradigm.more', { n: c.moreForms })}</span>}
                      </button>
                    )}
                  </td>
                ))}
                {table.cols.length > 1 && <td className="ws-par-sum">{r.total}</td>}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
