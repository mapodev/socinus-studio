/**
 * "Meanings and use": donut charts of a word's occurrences by meaning (clustered contextual
 * glosses), translation per edition, grammatical form and corpus (testament → book group → book,
 * zoomable). A selected slice filters the concordance below; a second word can be shown beside it.
 * The translation view works like Logos' "translation variants": slices are labelled around the
 * ring, hovering one shows the reverse donut (which source words the edition renders the same way),
 * a click lists its verses below the chart; checked related words are counted in.
 */
import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { X } from 'lucide-react';
import { api, type ChartDim, type LexiconEntry, type OccFilter, type Testament, type WordChart, type WordStudy } from '../../ipc/api';
import { useT, type UiLang } from '../../app/i18n';
import { useSettings } from '../../app/store';
import { errorText } from '../../app/userData';
import { bookName } from '../../core/bibleref';
import { LangBadge } from '../lexicon/LangBadge';
import { parseMorph } from '../lexicon/morph';
import { describeMorph, morphDimensionTitle, morphValueLabel, type MorphDimension } from '../lexicon/morphLabels';
import { chartSvg, svgToPng, themeExportColors } from './chartExport';
import { corpusBooks, corpusLevel, foldSlices, lexiconSenses, OTHER_KEY, type CorpusNode, type DisplaySlice, type SliceInput } from './chartModel';
import { DonutChart } from './DonutChart';
import { ReverseDonut, VariantVerses } from './Variants';
import type { LinkGroup } from '../../app/store';
import './chartTexts';
import './variantTexts';
import '../entity/texts';

const DIMS: readonly ChartDim[] = ['sense', 'rendering', 'form', 'corpus'];
const EDITIONS = ['LUT1912', 'ELB1905', 'KJV', 'BSB', 'PLBG', 'RNT1630'] as const;
const DEFAULT_EDITION: Readonly<Record<UiLang, string>> = { de: 'LUT1912', en: 'KJV', pl: 'PLBG' };
/** Feature order offered for the form view; the first that varies is the default. */
const FEATURES: readonly (MorphDimension | 'code')[] = ['case', 'number', 'gender', 'tense', 'voice', 'mood', 'person', 'stem', 'form', 'state', 'pos', 'code'];
const NOTHING_KEY = '';
const RNT_UNLISTED = '*';
const NO_WORDS: number[] = [];

/** A concordance filter chosen in the charts, with its chip text. */
export interface ChartFilter {
  filter: OccFilter;
  label: string;
}

interface Selection {
  slice: string;
  label: string;
  /** Rendering keys behind the slice (members of Other included). */
  keys?: string[];
}

/** Book names in the interface language (Polish has its own). */
function refLang(ui: UiLang): UiLang {
  return ui;
}

function parseStrong(text: string): { testament: Testament; number: number } | null {
  const m = /^\s*([GH])\s*0*(\d{1,5})\s*$/i.exec(text);
  if (!m) return null;
  return { testament: m[1]!.toUpperCase() === 'G' ? 'NT' : 'OT', number: Number(m[2]) };
}

/** Labels of the slice keys of one chart. */
function useSliceLabels(dim: ChartDim, sub: string, testament: Testament) {
  const t = useT();
  const uiLang = useSettings((s) => s.uiLang);
  return useCallback(
    (chart: WordChart): SliceInput[] =>
      chart.slices.map((s) => {
        let label: string;
        if (dim === 'sense') label = s.label?.text ?? t('wordstudy.chart.noGloss');
        else if (dim === 'rendering')
          label = s.key === NOTHING_KEY ? t('wordstudy.chart.notRendered') : s.key === RNT_UNLISTED ? t('wordstudy.chart.otherRenderings') : (s.label?.text ?? s.key);
        else if (dim === 'form') {
          if (s.key === NOTHING_KEY) label = t('wordstudy.chart.noValue');
          else if (sub === 'code') label = describeMorph(parseMorph(s.key, testament), uiLang).summary || s.key;
          else label = morphValueLabel(sub as MorphDimension, s.key, uiLang);
        } else label = bookName(Number(s.key), refLang(uiLang)) ?? s.key;
        return { key: s.key, n: s.n, label };
      }),
    [dim, sub, testament, t, uiLang],
  );
}

export function WordCharts({
  testament,
  strong,
  study,
  entry,
  filter,
  onFilter,
  initial,
  withWords = NO_WORDS,
  group = null,
  onPassage,
}: {
  testament: Testament;
  strong: number;
  study: WordStudy;
  entry: LexiconEntry | null;
  /** The filter as the concordance holds it; cleared there (chip ×) clears the selection here. */
  filter: ChartFilter | null;
  onFilter: (f: ChartFilter | null) => void;
  /** Start view (development start parameters). */
  initial?: { dim?: string | null; compare?: string | null };
  /** Related words counted in the translation view (the "Root and related words" checkboxes). */
  withWords?: number[];
  group?: LinkGroup | null;
  onPassage?: (canonId: number) => void;
}) {
  const t = useT();
  const uiLang = useSettings((s) => s.uiLang);
  const features = useMemo(() => {
    const varying = new Set(study.morph.filter((d) => d.values.length > 1).map((d) => d.dim));
    return FEATURES.filter((f) => f === 'code' || varying.has(f));
  }, [study]);
  const [dim, setDim] = useState<ChartDim>(() => (DIMS as readonly string[]).includes(initial?.dim ?? '') ? (initial!.dim as ChartDim) : 'sense');
  const [edition, setEdition] = useState<string>(DEFAULT_EDITION[uiLang]);
  // The chosen feature holds while the word offers it; otherwise the first that varies. Derived in
  // the same render as the word, so a new word asks for one chart, not one for the old feature first.
  const [chosenSub, setSub] = useState<string | null>(null);
  const sub = chosenSub !== null && features.includes(chosenSub as MorphDimension | 'code') ? chosenSub : (features[0] ?? 'code');
  const [chart, setChart] = useState<WordChart | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [expanded, setExpanded] = useState(false);
  const [selection, setSelection] = useState<Selection | null>(null);
  const [path, setPath] = useState<string[]>([]);
  const [compare, setCompare] = useState<{ testament: Testament; number: number } | null>(() => parseStrong(initial?.compare ?? ''));
  const [status, setStatus] = useState<string | null>(null);
  const word = `${testament === 'OT' ? 'H' : 'G'}${strong}`;
  const lemma = entry?.lemma ?? word;
  // Related words count in the translation view only (their senses and forms would mix).
  const withKey = dim === 'rendering' ? withWords.join(',') : '';

  useEffect(() => {
    if (filter === null) setSelection(null);
  }, [filter]);

  // Reset selection and drill-down when the word or the view changes.
  const clear = useCallback(() => {
    setSelection(null);
    onFilter(null);
  }, [onFilter]);
  useEffect(() => {
    clear();
    setExpanded(false);
    setPath([]);
  }, [testament, strong, dim, edition, sub, withKey, clear]);

  useEffect(() => {
    if (dim === 'corpus') {
      setChart(null);
      return;
    }
    let live = true;
    setError(null);
    const extra = withKey ? withKey.split(',').map(Number) : null;
    api
      .wordChart(testament, strong, dim, { lang: uiLang, version: dim === 'rendering' ? edition : null, sub: dim === 'form' ? sub : null, with: extra })
      .then((c) => live && setChart(c))
      .catch((e) => live && (setChart(null), setError(errorText(e, t))));
    return () => {
      live = false;
    };
  }, [testament, strong, dim, edition, sub, uiLang, withKey, t]);

  const labelsOf = useSliceLabels(dim, sub, testament);
  const dimLabel = t(`wordstudy.chart.dim.${dim}`);
  const otherLabel = t('wordstudy.chart.other');

  // Corpus: nodes of the current level.
  const corpus = useMemo(() => (dim === 'corpus' ? corpusLevel(study.books, path) : null), [dim, study.books, path]);
  const nodeLabel = useCallback(
    (n: CorpusNode) =>
      n.kind === 'testament' ? t(`wordstudy.${n.testament}`) : n.kind === 'group' ? t(`entity.group.${n.group}`) : (bookName(n.book!, refLang(uiLang)) ?? String(n.book)),
    [t, uiLang],
  );

  const input: SliceInput[] = useMemo(() => {
    if (corpus) return corpus.nodes.map((n) => ({ key: n.key, n: n.n, label: nodeLabel(n) }));
    return chart ? labelsOf(chart) : [];
  }, [corpus, chart, labelsOf, nodeLabel]);
  const slices = useMemo(
    () => foldSlices(input, { extraN: corpus ? 0 : (chart?.moreN ?? 0), expanded, otherLabel }),
    [input, corpus, chart, expanded, otherLabel],
  );
  const foldedCount = useMemo(() => foldSlices(input, { extraN: 0, otherLabel }).find((s) => s.key === OTHER_KEY)?.members.length ?? 0, [input, otherLabel]);
  const labelOf = useMemo(() => new Map(input.map((s) => [s.key, s.label])), [input]);
  const fallbackOf = useMemo(() => new Map(chart?.slices.map((s) => [s.key, s.label]) ?? []), [chart]);
  const variantsOf = useMemo(() => new Map(chart?.slices.map((s) => [s.key, s.variants]) ?? []), [chart]);
  const selectable = corpus !== null || (chart?.selectable ?? false);

  const emit = useCallback(
    (sel: Selection | null, filter: OccFilter | null) => {
      setSelection(sel);
      onFilter(sel && filter ? { filter, label: t('wordstudy.chart.filter', { dim: dimLabel, label: sel.label }) } : null);
    },
    [onFilter, t, dimLabel],
  );

  const select = (s: DisplaySlice) => {
    if (corpus) {
      const node = corpus.nodes.find((n) => n.key === s.key);
      if (node && node.kind !== 'book') {
        // Zoom in; the zoomed node becomes the filter scope.
        setPath([...corpus.path, node.key]);
        emit({ slice: node.key, label: s.label }, { dim: 'corpus', keys: node.books.map(String) });
        return;
      }
      if (selection?.slice === s.key) {
        const scope = corpus.path.length > 0 ? corpusScope(corpus.path) : null;
        emit(scope, scope ? { dim: 'corpus', keys: scopeBooks(corpus.path).map(String) } : null);
        return;
      }
      emit({ slice: s.key, label: s.label }, { dim: 'corpus', keys: corpusBooks(corpus.nodes, s.members).map(String) });
      return;
    }
    if (selection?.slice === s.key) {
      clear();
      return;
    }
    emit({ slice: s.key, label: s.label, keys: s.members }, { dim, keys: s.members, version: dim === 'rendering' ? edition : null, sub: dim === 'form' ? sub : null });
  };

  // Corpus breadcrumb helpers.
  const scopeBooks = (p: string[]) => {
    const level = corpusLevel(study.books, p.slice(0, -1));
    return level.nodes.find((n) => n.key === p[p.length - 1])?.books ?? [];
  };
  const corpusScope = (p: string[]): Selection | null => {
    const level = corpusLevel(study.books, p.slice(0, -1));
    const node = level.nodes.find((n) => n.key === p[p.length - 1]);
    return node ? { slice: node.key, label: nodeLabel(node) } : null;
  };
  const goCrumb = (depth: number) => {
    const p = corpus ? corpus.path.slice(0, depth) : [];
    setPath(p);
    const scope = depth > 0 ? corpusScope(p) : null;
    emit(scope, scope ? { dim: 'corpus', keys: scopeBooks(p).map(String) } : null);
  };

  const exportChart = async (kind: 'png' | 'svg') => {
    setStatus(null);
    try {
      const sub2 = dim === 'rendering' ? edition : dim === 'form' ? (sub === 'code' ? t('wordstudy.chart.feature.code') : morphDimensionTitle(sub as MorphDimension, uiLang)) : '';
      const { svg, width, height } = chartSvg({
        title: `${lemma} (${word}) – ${dimLabel}`,
        subtitle: [sub2, withKey ? t('wordstudy.variants.with', { n: withWords.length }) : '', dim === 'sense' ? t('wordstudy.chart.basis.sense') : '', 'Socinus Studio']
          .filter(Boolean)
          .join(' · '),
        slices,
        totalLabel: t('wordstudy.chart.total'),
        locale: uiLang,
        colors: themeExportColors(),
      });
      const stem = `${word}-${dim}${dim === 'rendering' ? `-${edition}` : ''}`;
      if (kind === 'svg') {
        // Rust opens the save dialog itself and refuses SVGs with active content.
        const saved = await api.shareSaveSvg(stem, svg);
        if (saved) setStatus(t('wordstudy.chart.export.saved', { path: saved }));
        return;
      }
      const target = await api.pickSaveTarget('png', `${stem}.png`);
      if (!target) return;
      await api.shareWritePng(target.ticket, await svgToPng(svg, width, height));
      setStatus(t('wordstudy.chart.export.saved', { path: target.path }));
    } catch (e) {
      setStatus(t('wordstudy.chart.export.error', { message: errorText(e instanceof Error ? e.message : e, t) }));
    }
  };

  const title = t('wordstudy.chart.table', { dim: dimLabel, word: `${lemma} (${word})` });
  const detail = (s: DisplaySlice): string | null => {
    if (dim !== 'sense') return null;
    if (s.key === OTHER_KEY) return s.members.length ? s.members.slice(0, 6).map((k) => labelOf.get(k) ?? k).join(', ') : null;
    const v = variantsOf.get(s.key);
    return v && v.length ? t('wordstudy.chart.variants', { list: v.map((x) => `${x.key} (${x.n})`).join(', ') }) : null;
  };
  const badge = (s: DisplaySlice): ReactNode => (dim === 'sense' ? <LangBadge text={fallbackOf.get(s.key) ?? null} /> : null);
  const countsOnly = chart ? !chart.selectable : false;
  const variants = dim === 'rendering' && !countsOnly;
  const card = variants
    ? (s: DisplaySlice) =>
        s.key === OTHER_KEY || s.key === NOTHING_KEY || s.key === RNT_UNLISTED ? null : (
          <ReverseDonut testament={testament} version={edition} sliceKey={s.key} label={s.label} current={strong} />
        )
    : undefined;

  return (
    <div className="ws-charts" onKeyDown={(e) => e.key === 'Escape' && selection && (e.stopPropagation(), dim === 'corpus' ? goCrumb(0) : clear())}>
      <div className="ws-chart-controls">
        <div className="ws-segmented" role="radiogroup" aria-label={t('wordstudy.chart.dims')}>
          {DIMS.map((d) => (
            <button key={d} type="button" role="radio" aria-checked={dim === d} className={`ws-seg${dim === d ? ' active' : ''}`} onClick={() => setDim(d)}>
              {t(`wordstudy.chart.dim.${d}`)}
            </button>
          ))}
        </div>
        {withKey && !countsOnly && (
          <span className="ws-chip static" title={t('wordstudy.variants.with.title')}>
            {t('wordstudy.variants.with', { n: withWords.length })}
          </span>
        )}
        {dim === 'rendering' && (
          <label>
            {t('wordstudy.chart.edition')}{' '}
            <select value={edition} onChange={(e) => setEdition(e.target.value)}>
              {EDITIONS.map((v) => (
                <option key={v} value={v}>
                  {v}
                </option>
              ))}
            </select>
          </label>
        )}
        {dim === 'form' && (
          <label>
            {t('wordstudy.chart.feature')}{' '}
            <select value={sub} onChange={(e) => setSub(e.target.value)}>
              {features.map((f) => (
                <option key={f} value={f}>
                  {f === 'code' ? t('wordstudy.chart.feature.code') : morphDimensionTitle(f, uiLang)}
                </option>
              ))}
            </select>
          </label>
        )}
        <span className="ws-chart-spacer" />
        <CompareInput value={compare} onChange={setCompare} />
        <button type="button" className="ws-tool" title={t('wordstudy.chart.export.png')} onClick={() => exportChart('png')}>
          PNG
        </button>
        <button type="button" className="ws-tool" title={t('wordstudy.chart.export.svg')} onClick={() => exportChart('svg')}>
          SVG
        </button>
      </div>
      {status && <p className="ws-hint" role="status">{status}</p>}
      {corpus && (
        <nav className="ws-crumbs" aria-label={t('wordstudy.chart.crumbs')}>
          <button type="button" className={corpus.path.length === 0 || !selection ? 'current' : ''} onClick={() => goCrumb(0)}>
            {t('wordstudy.chart.all')}
          </button>
          {corpus.path.map((key, i) => {
            const level = corpusLevel(study.books, corpus.path.slice(0, i));
            const node = level.nodes.find((n) => n.key === key);
            return (
              <span key={key}>
                <span aria-hidden> › </span>
                <button type="button" className={i === corpus.path.length - 1 ? 'current' : ''} aria-current={i === corpus.path.length - 1 ? 'location' : undefined} onClick={() => goCrumb(i + 1)}>
                  {node ? nodeLabel(node) : key}
                </button>
              </span>
            );
          })}
        </nav>
      )}
      <p className="ws-hint">
        {countsOnly ? t('wordstudy.chart.countsOnly') : dim === 'corpus' ? t('wordstudy.chart.hint.corpus') : t('wordstudy.chart.hint')}
        {dim === 'sense' && ` ${t('wordstudy.chart.basis.sense')}.`}
        {variants && ` ${t('wordstudy.variants.hint')}`}
      </p>
      {error && <p className="error">{error}</p>}
      {!error && !corpus && !chart && <p className="muted">{t('wordstudy.chart.loading')}</p>}
      {(corpus || chart) && slices.length === 0 && <p className="muted">{t('wordstudy.chart.empty')}</p>}
      <div className={`ws-chart-row${compare ? ' compare' : ''}`}>
        {slices.length > 0 && (
          <DonutChart
            slices={slices}
            title={title}
            selected={selection?.slice ?? null}
            onSelect={selectable ? select : undefined}
            onClear={dim === 'corpus' ? () => goCrumb(0) : clear}
            detail={detail}
            badge={badge}
            folded={{ count: foldedCount, expanded, onToggle: () => setExpanded(!expanded) }}
            unlisted={chart?.moreN || undefined}
            ringLabels
            center={{ title: lemma, script: testament === 'OT' ? 'hebrew' : 'greek' }}
            card={card}
          />
        )}
        {compare && <CompareChart word={compare} dim={dim} edition={edition} sub={sub} onClose={() => setCompare(null)} />}
      </div>
      {variants && selection?.keys && selection.keys.length > 0 && onPassage && (
        <VariantVerses
          testament={testament}
          strong={strong}
          withWords={withKey ? withWords : NO_WORDS}
          version={edition}
          keys={selection.keys}
          label={selection.label}
          group={group}
          onPassage={onPassage}
          onClose={clear}
          unlisted={selection.slice === OTHER_KEY && chart && chart.more > 0 ? { renderings: chart.more, n: chart.moreN } : undefined}
        />
      )}
      {dim === 'sense' && entry?.def && (
        <LexiconSenses
          testament={testament}
          strong={strong}
          def={entry.def.text}
          selected={selection?.slice ?? null}
          onSelect={(num, ranges) => {
            const key = `lex:${num}`;
            if (selection?.slice === key) clear();
            else {
              setSelection({ slice: key, label: num });
              onFilter({ filter: { dim: 'verses', ranges }, label: t('wordstudy.chart.filter.sense', { num }) });
            }
          }}
        />
      )}
    </div>
  );
}

function CompareInput({ value, onChange }: { value: { testament: Testament; number: number } | null; onChange: (v: { testament: Testament; number: number } | null) => void }) {
  const t = useT();
  const [text, setText] = useState('');
  const [bad, setBad] = useState(false);
  if (value) return null;
  return (
    <form
      className="ws-compare-form"
      onSubmit={(e) => {
        e.preventDefault();
        const w = parseStrong(text);
        setBad(!w);
        if (w) onChange(w);
      }}
    >
      <label>
        {t('wordstudy.chart.compare')}{' '}
        <input
          type="text"
          size={10}
          value={text}
          placeholder={t('wordstudy.chart.compare.placeholder')}
          aria-invalid={bad}
          title={bad ? t('wordstudy.chart.compare.invalid') : undefined}
          onChange={(e) => {
            setText(e.target.value);
            setBad(false);
          }}
        />
      </label>
    </form>
  );
}

/** The same view for a second word, display only. */
function CompareChart({ word, dim, edition, sub, onClose }: { word: { testament: Testament; number: number }; dim: ChartDim; edition: string; sub: string; onClose: () => void }) {
  const t = useT();
  const uiLang = useSettings((s) => s.uiLang);
  const [chart, setChart] = useState<WordChart | null>(null);
  const [lemma, setLemma] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const label = `${word.testament === 'OT' ? 'H' : 'G'}${word.number}`;
  useEffect(() => {
    let live = true;
    setChart(null);
    setError(null);
    api
      .wordChart(word.testament, word.number, dim, { lang: uiLang, version: dim === 'rendering' ? edition : null, sub: dim === 'form' ? sub : null })
      .then((c) => live && setChart(c))
      .catch((e) => live && setError(errorText(e, t)));
    api
      .lexiconEntry(word.testament, word.number, uiLang)
      .then((e) => live && setLemma(e?.lemma ?? null))
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [word.testament, word.number, dim, edition, sub, uiLang, t]);
  const labelsOf = useSliceLabels(dim, sub, word.testament);
  const otherLabel = t('wordstudy.chart.other');
  const slices = useMemo(() => {
    if (!chart) return [];
    if (dim === 'corpus') {
      const level = corpusLevel(
        chart.slices.map((s) => ({ book: Number(s.key), n: s.n })),
        [],
      );
      const names = (n: CorpusNode) => (n.kind === 'testament' ? t(`wordstudy.${n.testament}`) : t(`entity.group.${n.group}`));
      return foldSlices(
        level.nodes.map((n) => ({ key: n.key, n: n.n, label: names(n) })),
        { otherLabel },
      );
    }
    return foldSlices(labelsOf(chart), { extraN: chart.moreN, otherLabel });
  }, [chart, dim, labelsOf, otherLabel, t]);
  const name = `${lemma ?? label} (${label})`;
  return (
    <div className="ws-compare">
      <div className="ws-compare-head">
        <span className={`ws-compare-lemma ${word.testament === 'OT' ? 'hebrew' : 'greek'}`}>{name}</span>
        <button type="button" className="ws-icon-btn" onClick={onClose} title={t('wordstudy.chart.compare.close')} aria-label={t('wordstudy.chart.compare.close')}>
          <X size={14} aria-hidden />
        </button>
      </div>
      {error && <p className="error">{error}</p>}
      {!chart && !error && <p className="muted">{t('wordstudy.chart.loading')}</p>}
      {slices.length > 0 && <DonutChart slices={slices} title={t('wordstudy.chart.table', { dim: t(`wordstudy.chart.dim.${dim}`), word: name })} selected={null} compact />}
    </div>
  );
}

/** Numbered senses of the lexicon entry with the occurrences in the passages each cites. */
export function LexiconSenses({
  testament,
  strong,
  def,
  selected,
  onSelect,
}: {
  testament: Testament;
  strong: number;
  def: string;
  selected: string | null;
  onSelect: (num: string, ranges: [number, number][]) => void;
}) {
  const t = useT();
  const uiLang = useSettings((s) => s.uiLang);
  const senses = useMemo(() => lexiconSenses(def, testament), [def, testament]);
  const [counts, setCounts] = useState<Record<string, number>>({});
  useEffect(() => {
    let live = true;
    setCounts({});
    const cited = senses.filter((s) => s.ranges.length > 0).slice(0, 100);
    if (cited.length > 0) {
      // One request for every sense (it used to be one concordance request per sense).
      api
        .wordSenseCounts(
          testament,
          strong,
          cited.map((s) => s.ranges.slice(0, 400)),
        )
        .then((ns) => live && setCounts(Object.fromEntries(cited.map((s, i) => [s.num, ns[i] ?? 0]))))
        .catch(() => undefined);
    }
    return () => {
      live = false;
    };
  }, [senses, testament, strong]);
  if (senses.length === 0) return null;
  return (
    <div className="ws-senses">
      <h4>{t('wordstudy.chart.senses')}</h4>
      <p className="ws-hint">{t('wordstudy.chart.senses.hint')}</p>
      <ol>
        {senses.map((s) => {
          const n = counts[s.num];
          const active = selected === `lex:${s.num}`;
          return (
            <li key={s.num} className={active ? 'active' : ''}>
              <span className="ws-sense-num">{s.num}.</span>
              <span className="ws-sense-head">{s.heading}</span>
              {s.ranges.length === 0 || n === 0 ? (
                <span className="ws-sense-n muted">{t('wordstudy.chart.senses.none')}</span>
              ) : (
                <button
                  type="button"
                  className="ws-sense-n"
                  aria-pressed={active}
                  title={t('wordstudy.chart.senses.filter', { num: s.num })}
                  onClick={() => onSelect(s.num, s.ranges.slice(0, 400))}
                >
                  {n === undefined ? '…' : t('wordstudy.chart.senses.cited', { n: n.toLocaleString(uiLang) })}
                </button>
              )}
            </li>
          );
        })}
      </ol>
    </div>
  );
}
