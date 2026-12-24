/**
 * Word-study report for one Strong number (PLAN §5.3): key figures, distribution by book,
 * translations per version with alignment level, morphology distribution, concordance (KWIC) and
 * the work passages "among the Socinians". Follows the word of its link group; every section folds.
 */
import { lazy, Suspense, useCallback, useEffect, useEffectEvent, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import { ChevronDown, ChevronRight, FileText } from 'lucide-react';
import {
  api,
  type AlignKind,
  type KwicRow,
  type LexiconEntry,
  type VersionInfo,
  type VersionRenderings,
  type WordStudy,
  type WorksResult,
} from '../../ipc/api';
import { useLinks, useSettings, type LinkGroup } from '../../app/store';
import { plural, useT, type UiLang } from '../../app/i18n';
import { openPanel, openWork } from '../../app/workspaceApi';
import { bookAbbr, formatReference, fromCanonId } from '../../core/bibleref';
import { PanelHeader, usePanelGroup } from '../PanelHeader';
import { WordStudyOnAir } from './live';
import type { PanelProps } from '../registry';
import { entryText } from '../lexicon/entryText';
import { LangBadge } from '../lexicon/LangBadge';
import { parseMorph } from '../lexicon/morph';
import { describeMorph, MORPH_DIMENSIONS, morphDimensionTitle, morphValueLabel, type MorphDimension } from '../lexicon/morphLabels';
import { BookChart } from './BookChart';
import { Concordance } from './Concordance';
import { WordCharts, type ChartFilter } from './WordCharts';
import { RelatedWords, SeptuagintSection } from './RelatedWords';
import { toggleIncluded } from './variantModel';
import { DEFAULT_KWIC, KWIC_EDITIONS } from './reportModel';
import './texts';
import './paradigmTexts';
import './reportTexts';
import './wordstudy.css';
import { ModuleStrongEntries } from '../modules/DictEntries';
import { PresentButton } from '../slides/PresentMenu';
import { errorText } from '../../app/userData';
import { usePanelVisible } from '../usePanelVisible';
import { useFollowWhileVisible } from '../useFollowWhileVisible';

/** Full open lexica (Abbott-Smith, LSJ, BDB): own chunk, loaded when the (closed) section is opened. */
const FullLexica = lazy(() => import('./FullLexica'));
const Paradigm = lazy(() => import('./Paradigm'));
/** One-click report (CW2): own chunk, loaded when it is opened. */
const Report = lazy(() => import('./Report'));

const VISIBLE_RENDERINGS = 8;

/** References in the interface language (Polish has its own book forms). */
function refLang(ui: UiLang): UiLang {
  return ui;
}

/** The works exist in German and English only. */
function worksLang(ui: UiLang): 'de' | 'en' {
  return ui === 'en' ? 'en' : 'de';
}

function pct(n: number, total: number): string {
  return total > 0 ? `${Math.round((n / total) * 100)} %` : '–';
}

type Testament = 'OT' | 'NT';
type FollowedWord = { testament: Testament; strong: number; canonId?: number | null } | null;
const wordKey = (w: FollowedWord) => (w ? `${w.testament}${w.strong}:${w.canonId ?? ''}` : '');

export function WordStudyPanel(props: PanelProps) {
  const t = useT();
  const [group] = usePanelGroup(props);
  const uiLang = useSettings((s) => s.uiLang);
  const linked = useLinks((s) => (group ? s.word[group] : null));
  const ownT = props.params.testament as Testament | undefined;
  const ownS = props.params.strong ? Number(props.params.strong) : null;
  const own = useMemo(() => (ownT && ownS ? { testament: ownT, strong: ownS } : null), [ownT, ownS]);
  // A hidden tab keeps its word and a visible one loads the word the user stops at, not every
  // word clicked on the way (a report is about ten requests).
  const visible = usePanelVisible(props.api);
  const word = useFollowWhileVisible<FollowedWord>(linked ?? own, visible, { key: wordKey, idle: null });
  const wantTestament = word?.testament ?? null;
  const wantStrong = word?.strong ?? null;

  // The report on screen with the word it belongs to: it stays while the next word loads, so the
  // sections stay mounted instead of all loading again from scratch.
  const [report, setReport] = useState<{ testament: Testament; strong: number; study: WordStudy } | null>(null);
  const [lexEntry, setLexEntry] = useState<{ key: string; entry: LexiconEntry | null } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [versions, setVersions] = useState<VersionInfo[]>([]);
  const [book, setBook] = useState<number | null>(null);
  const [chartFilter, setChartFilter] = useState<ChartFilter | null>(null);
  const [withWords, setWithWords] = useState<number[]>([]);
  // The report view (button in the header, or the palette's "report G26": a time stamp in `report`,
  // a one-time request cleared once handled; an old stamp in a restored layout does not reopen it).
  const reportAt = props.params.report;
  const freshReport = typeof reportAt === 'number' && Date.now() - reportAt < 60_000;
  const [showReport, setShowReport] = useState(freshReport);
  const { api: dockApi, params } = props;
  useEffect(() => {
    if (typeof reportAt !== 'number') return;
    if (freshReport) setShowReport(true);
    dockApi.updateParameters({ ...params, report: null });
  }, [reportAt, freshReport, dockApi, params]);

  useEffect(() => {
    api.listVersions().then(setVersions).catch(() => setVersions([]));
  }, []);

  // Formats an error in the current UI language; a language switch must not reload the report
  // (which would clear the book, word and chart selections).
  const errorOf = useEffectEvent((e: unknown) => errorText(e, t));
  useEffect(() => {
    setError(null);
    if (!wantTestament || !wantStrong) {
      setReport(null);
      return;
    }
    let live = true;
    api
      .wordStudy(wantTestament, wantStrong)
      .then((s) => {
        if (!live) return;
        // Selections of the previous word do not apply to this one.
        setBook(null);
        setWithWords([]);
        setChartFilter(null);
        setReport({ testament: wantTestament, strong: wantStrong, study: s });
      })
      .catch((e) => {
        if (!live) return;
        setReport(null);
        setError(errorOf(e));
      });
    return () => {
      live = false;
    };
  }, [wantTestament, wantStrong]);

  useEffect(() => {
    if (!wantTestament || !wantStrong) return;
    let live = true;
    const key = `${wantTestament}${wantStrong}`;
    api
      .lexiconEntry(wantTestament, wantStrong, uiLang)
      .then((e) => live && setLexEntry({ key, entry: e }))
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [wantTestament, wantStrong, uiLang]);

  const study = report?.study ?? null;
  const testament = report?.testament ?? null;
  const strong = report?.strong ?? null;
  const entry = report && lexEntry?.key === `${report.testament}${report.strong}` ? lexEntry.entry : null;
  const stale = report !== null && (report.testament !== wantTestament || report.strong !== wantStrong);

  const goPassage = useCallback(
    (canonId: number) => {
      if (!group) return;
      const r = fromCanonId(canonId);
      useLinks.getState().setPassage(group, { book: r.book, chapter: r.chapter, verse: r.verse });
    },
    [group],
  );
  const studyWord = useCallback(
    (t: 'OT' | 'NT', n: number) => {
      if (group) useLinks.getState().setWord(group, { testament: t, strong: n });
      else openPanel('wordstudy', { testament: t, strong: String(n) });
    },
    [group],
  );

  const title = (code: string) => versions.find((v) => v.code === code)?.title ?? code;
  const label = testament && strong ? `${testament === 'OT' ? 'H' : 'G'}${strong}` : '';
  const headLabel = wantTestament && wantStrong ? `${wantTestament === 'OT' ? 'H' : 'G'}${wantStrong}` : '';
  const gloss = entry ? entryText(entry).gloss : null;
  const hebrew = testament === 'OT';

  return (
    <div className="panel wordstudy">
      <PanelHeader props={props}>
        <span className="panel-title">{t('panel.wordstudy')}</span>
        {headLabel && <span className="ws-head-strong">{headLabel}</span>}
        <button
          type="button"
          className={`ws-report-btn${showReport ? ' active' : ''}`}
          aria-pressed={showReport}
          title={t('wsReport.openTitle')}
          disabled={!study}
          onClick={() => setShowReport(!showReport)}
        >
          <FileText size={14} aria-hidden /> {t('wsReport.open')}
        </button>
        <PresentButton context={wantTestament && wantStrong ? { kind: 'word', testament: wantTestament, number: wantStrong, canonId: word?.canonId ?? null } : null} />
        <WordStudyOnAir testament={wantTestament} strong={wantStrong} />
      </PanelHeader>
      <div className={`ws-body${stale ? ' ws-stale' : ''}`} aria-busy={stale || undefined}>
        {!word && <p className="muted">{t('wordstudy.empty')}</p>}
        {error && <p className="error">{t('wordstudy.error', { error })}</p>}
        {word && !study && !error && <p className="muted">{t('wordstudy.loading')}</p>}
        {showReport && study && testament && strong && (
          <Suspense fallback={<p className="muted">{t('wordstudy.loading')}</p>}>
            <Report
              key={`${testament}${strong}`}
              testament={testament}
              strong={strong}
              study={study}
              entry={entry}
              versions={versions}
              onBack={() => setShowReport(false)}
              onPassage={goPassage}
            />
          </Suspense>
        )}
        {!showReport && study && testament && strong && (
          <>
            <header className="ws-title">
              <h2 className={`ws-lemma ${hebrew ? 'hebrew' : 'greek'}`} lang={hebrew ? 'he' : 'grc'}>
                {entry?.lemma ?? label}
              </h2>
              <div className="ws-title-meta">
                <span className="strong-no">{label}</span>
                {entry?.translit && <span className="ws-translit">{entry.translit}</span>}
                {gloss && (
                  <span className="ws-gloss">
                    {gloss.text}
                    <LangBadge text={gloss} />
                  </span>
                )}
              </div>
            </header>
            <dl className="ws-figures">
              <Figure label={t('wordstudy.total')} value={study.total} />
              <Figure label={t('wordstudy.verses')} value={study.verses} />
              <Figure label={t('wordstudy.books')} value={study.books.length} />
              <Figure label={t('wordstudy.testament')} value={t(`wordstudy.${testament}`)} />
            </dl>
            <p className="ws-basis">{t(`wordstudy.basis.${testament}`)}</p>

            <Section id="lexica" title={t('wordstudy.section.lexica')} closed>
              <Suspense fallback={<p className="muted">{t('wordstudy.loading')}</p>}>
                <FullLexica testament={testament} strong={strong} group={group} onStudy={studyWord} />
              </Suspense>
            </Section>

            <Section id="charts" title={t('wordstudy.section.charts')}>
              <WordCharts testament={testament} strong={strong} study={study} entry={entry} filter={chartFilter} onFilter={setChartFilter}
                initial={{ dim: props.params.devDim as string | undefined, compare: props.params.devCompare as string | undefined }}
                withWords={withWords}
                group={group}
                onPassage={goPassage}
              />
            </Section>

            <Section id="related" title={t('wordstudy.section.related')}>
              <RelatedWords testament={testament} strong={strong} included={withWords} onToggle={(n) => setWithWords((w) => toggleIncluded(w, n))} onOpen={studyWord} />
            </Section>

            {testament === 'NT' && (
              <Section id="lxx" title={t('wordstudy.section.lxx')}>
                <SeptuagintSection testament={testament} strong={strong} onOpen={studyWord} />
              </Section>
            )}

            <Section id="books" title={t('wordstudy.section.books')}>
              <p className="ws-hint">{t('wordstudy.books.hint')}</p>
              <BookChart
                bars={study.books.map((b) => ({ book: b.book, n: b.n, label: bookAbbr(b.book, refLang(uiLang)) ?? String(b.book) }))}
                selected={book}
                onSelect={setBook}
              />
            </Section>

            <Section id="renderings" title={t('wordstudy.section.renderings')}>
              {study.renderings.length === 0 && <p className="muted">{t('wordstudy.renderings.none')}</p>}
              <div className="ws-renderings">
                {study.renderings.map((r) => (
                  <Renderings key={r.version} r={r} title={title(r.version)} />
                ))}
              </div>
            </Section>

            <Section id="morph" title={t('wordstudy.section.morph')}>
              <MorphDistribution study={study} />
            </Section>

            <Section id="paradigm" title={t('wordstudy.section.paradigm')} closed reveal={revealAt(props.params, 'paradigm')}>
              <Suspense fallback={<p className="muted">{t('wordstudy.loading')}</p>}>
                <Paradigm testament={testament} strong={strong} lemma={entry?.lemma} />
              </Suspense>
            </Section>

            <Section id="kwic" title={t('wordstudy.section.concordance')}>
              <KwicSection
                testament={testament}
                strong={strong}
                book={book}
                onClearBook={() => setBook(null)}
                chartFilter={chartFilter}
                onClearChart={() => setChartFilter(null)}
                onlyWord={withWords.length > 0 ? (entry?.lemma ?? label) : null}
                study={study}
                group={group}
                versionTitle={title}
                onOpen={(row) => goPassage(row.canonId)}
              />
            </Section>

            <Section id="works" title={t('wordstudy.section.works')}>
              <WorksSection testament={testament} strong={strong} onPassage={goPassage} />
            </Section>

            <ModuleStrongEntries testament={testament} number={strong} group={group} sectionClass="ws-section mm-host-section" headingClass="mm-host-heading" />
          </>
        )}
      </div>
    </div>
  );
}

/** Time stamp of a recent "show section" request (a few seconds old at most, so later word changes do not jump). */
function revealAt(params: Record<string, unknown>, id: string): number | undefined {
  const at = params.sectionAt;
  return params.section === id && typeof at === 'number' && Date.now() - at < 5000 ? at : undefined;
}

function Figure({ label, value }: { label: string; value: number | string }) {
  const uiLang = useSettings((s) => s.uiLang);
  return (
    <div className="ws-figure">
      <dt>{label}</dt>
      <dd>{typeof value === 'number' ? value.toLocaleString(uiLang) : value}</dd>
    </div>
  );
}

/** Foldable section with a heading button (mouse and keyboard). */
function Section({ id, title, closed = false, reveal, children }: { id: string; title: string; closed?: boolean; reveal?: number; children: ReactNode }) {
  const [open, setOpen] = useState(!closed || reveal != null);
  const bodyId = `ws-sec-${id}-${useId()}`;
  const ref = useRef<HTMLElement>(null);
  // `reveal` (a time stamp from the opener, e.g. the reader's "Paradigm" menu item): open and show.
  useEffect(() => {
    if (reveal == null) return;
    setOpen(true);
    ref.current?.scrollIntoView?.({ block: 'start', behavior: 'smooth' });
  }, [reveal]);
  return (
    <section ref={ref} className={`ws-section${open ? '' : ' closed'}`}>
      <h3 className="ws-section-head">
        <button type="button" aria-expanded={open} aria-controls={bodyId} onClick={() => setOpen(!open)}>
          {open ? <ChevronDown size={14} aria-hidden /> : <ChevronRight size={14} aria-hidden />}
          {title}
        </button>
      </h3>
      {open && (
        <div id={bodyId} className="ws-section-body">
          {children}
        </div>
      )}
    </section>
  );
}

function AlignBar({ align, total }: { align: NonNullable<VersionRenderings['align']>; total: number }) {
  const t = useT();
  const without = Math.max(0, total - align.sicher - align.kandidat - align.praefix);
  const parts: [string, number][] = [
    ['sicher', align.sicher],
    ['kandidat', align.kandidat],
    ['praefix', align.praefix],
    ['ohne', without],
  ];
  const sum = Math.max(1, parts.reduce((a, [, n]) => a + n, 0));
  return (
    <div className="ws-align" title={t('wordstudy.align.title')}>
      <svg className="ws-align-bar" width="100%" height="6" preserveAspectRatio="none" viewBox={`0 0 ${sum} 6`} aria-hidden>
        {parts.reduce<{ x: number; els: ReactNode[] }>(
          (acc, [kind, n]) => {
            acc.els.push(<rect key={kind} className={`ws-align-${kind}`} x={acc.x} y={0} width={n} height={6} />);
            acc.x += n;
            return acc;
          },
          { x: 0, els: [] },
        ).els}
      </svg>
      <div className="ws-align-legend">
        {parts
          .filter(([, n]) => n > 0)
          .map(([kind, n]) => (
            <span key={kind} className={`ws-align-key ${kind}`}>
              {t(`wordstudy.align.${kind}`)} {pct(n, sum)}
            </span>
          ))}
      </div>
    </div>
  );
}

function Renderings({ r, title }: { r: VersionRenderings; title: string }) {
  const t = useT();
  const [all, setAll] = useState(false);
  const items = all ? r.items : r.items.slice(0, VISIBLE_RENDERINGS);
  const max = Math.max(1, ...r.items.map((i) => i.n));
  return (
    <div className="ws-rend">
      <div className="ws-rend-head">
        <span className="ws-rend-title">{title}</span>
        <span className="ws-rend-count">
          {t('wordstudy.renderings.count', { total: r.total, forms: r.forms })}
          {r.untranslated > 0 && ` · ${t('wordstudy.renderings.untranslated', { n: r.untranslated })}`}
        </span>
      </div>
      {r.wordListOnly && <p className="ws-hint">{t('wordstudy.renderings.wordListOnly')}</p>}
      {r.align ? <AlignBar align={r.align} total={r.total} /> : !r.wordListOnly && <p className="ws-hint">{t('wordstudy.align.tagged')}</p>}
      <table className="ws-rend-table">
        <colgroup>
          <col className="w" />
          <col />
          <col className="n" />
          <col className="p" />
        </colgroup>
        <tbody>
          {items.map((i) => (
            <tr key={i.key}>
              <td className="ws-rend-word">{i.key}</td>
              <td className="ws-rend-bar">
                <span style={{ width: `${Math.max(2, (i.n / max) * 100)}%` }} />
              </td>
              <td className="ws-rend-n">{i.n}</td>
              <td className="ws-rend-pct">{pct(i.n, r.total)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {r.items.length > VISIBLE_RENDERINGS && (
        <button type="button" className="ws-more" onClick={() => setAll(!all)}>
          {all ? t('wordstudy.renderings.less') : t('wordstudy.renderings.more', { n: r.items.length })}
        </button>
      )}
    </div>
  );
}

function MorphDistribution({ study }: { study: WordStudy }) {
  const t = useT();
  const uiLang = useSettings((s) => s.uiLang);
  const [showForms, setShowForms] = useState(false);
  const dims = study.morph.filter((d): d is { dim: MorphDimension; values: WordStudy['morph'][number]['values'] } =>
    (MORPH_DIMENSIONS as readonly string[]).includes(d.dim),
  );
  const varying = dims.filter((d) => d.values.length > 1);
  const constant = dims.filter((d) => d.values.length === 1).map((d) => morphValueLabel(d.dim, d.values[0]!.key, uiLang));
  return (
    <>
      {constant.length > 0 && <p className="ws-always">{t('wordstudy.morph.always', { list: constant.join(', ') })}</p>}
      <div className="ws-morph-grid">
        {varying.map((d) => {
          const total = d.values.reduce((a, v) => a + v.n, 0);
          return (
            <div key={d.dim} className="ws-morph-dim">
              <h4>{morphDimensionTitle(d.dim, uiLang)}</h4>
              {d.values.map((v) => (
                <div key={v.key} className="ws-morph-row">
                  <span className="ws-morph-label">{morphValueLabel(d.dim, v.key, uiLang)}</span>
                  <span className="ws-morph-bar">
                    <span style={{ width: `${(v.n / total) * 100}%` }} />
                  </span>
                  <span className="ws-morph-n">{v.n}</span>
                </div>
              ))}
            </div>
          );
        })}
      </div>
      <button type="button" className="ws-more" aria-expanded={showForms} onClick={() => setShowForms(!showForms)}>
        {showForms ? <ChevronDown size={13} aria-hidden /> : <ChevronRight size={13} aria-hidden />}
        {t('wordstudy.morph.forms', { n: study.formCount })}
      </button>
      {showForms && (
        <table className="ws-forms">
          <tbody>
            {study.forms.map((f) => (
              <tr key={f.key}>
                <td className="ws-forms-desc">{describeMorph(parseMorph(f.key, study.testament), uiLang).summary}</td>
                <td className="ws-forms-code">
                  <code>{f.key}</code>
                </td>
                <td className="ws-rend-n">{f.n}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </>
  );
}

function KwicSection(props: {
  testament: 'OT' | 'NT';
  strong: number;
  book: number | null;
  onClearBook: () => void;
  chartFilter: ChartFilter | null;
  onClearChart: () => void;
  /** Related words are counted in the chart: the concordance still lists this word only. */
  onlyWord: string | null;
  study: WordStudy;
  group: LinkGroup | null;
  versionTitle: (code: string) => string;
  onOpen: (row: KwicRow) => void;
}) {
  const t = useT();
  const uiLang = useSettings((s) => s.uiLang);
  const [version, setVersion] = useState<string>(DEFAULT_KWIC[uiLang]);
  const [kind, setKind] = useState<AlignKind | null>(null);
  const [count, setCount] = useState<number | null>(null);
  const aligned = props.study.renderings.find((r) => r.version === version)?.align != null;
  useEffect(() => {
    if (!aligned) setKind(null);
  }, [aligned]);
  const lang = refLang(uiLang);
  const sep = lang === 'en' ? ':' : ',';
  const refLabel = useCallback(
    (row: KwicRow) => `${bookAbbr(fromCanonId(row.canonId).book, lang) ?? row.book} ${row.chapter}${sep}${row.verse}`,
    [lang, sep],
  );
  const query = useMemo(
    () => ({
      testament: props.testament,
      strong: props.strong,
      version,
      book: props.book,
      kind: aligned ? kind : null,
      filter: props.chartFilter?.filter ?? null,
    }),
    [props.testament, props.strong, version, props.book, kind, aligned, props.chartFilter],
  );
  return (
    <>
      <div className="ws-kwic-controls">
        <label>
          {t('wordstudy.kwic.version')}{' '}
          <select value={version} onChange={(e) => setVersion(e.target.value)}>
            <option value="SRC">{t('wordstudy.kwic.source')}</option>
            {KWIC_EDITIONS.map((v) => (
              <option key={v} value={v}>
                {props.versionTitle(v)}
              </option>
            ))}
          </select>
        </label>
        {aligned && (
          <label>
            {t('wordstudy.kwic.level')}{' '}
            <select value={kind ?? ''} onChange={(e) => setKind((e.target.value || null) as AlignKind | null)}>
              <option value="">{t('wordstudy.align.all')}</option>
              {(['sicher', 'kandidat', 'praefix', 'ohne'] as const).map((k) => (
                <option key={k} value={k}>
                  {t(`wordstudy.align.${k}`)}
                </option>
              ))}
            </select>
          </label>
        )}
        {props.book !== null && (
          <button type="button" className="ws-chip" onClick={props.onClearBook} title={t('wordstudy.kwic.clearBook')}>
            {t('wordstudy.kwic.book', { book: bookAbbr(props.book, lang) ?? props.book })} ×
          </button>
        )}
        {props.chartFilter && (
          <button type="button" className="ws-chip" onClick={props.onClearChart} title={t('wordstudy.chart.filter.clear')}>
            {props.chartFilter.label} ×
          </button>
        )}
        {props.onlyWord && (
          <span className="ws-chip static" title={t('wordstudy.variants.kwicOnly.title')}>
            {t('wordstudy.variants.kwicOnly', { word: props.onlyWord })}
          </span>
        )}
        {count !== null && <span className="ws-kwic-count">{t('wordstudy.kwic.count', { n: count.toLocaleString(uiLang) })}</span>}
      </div>
      <Concordance query={query} refLabel={refLabel} onOpen={props.onOpen} onTotal={setCount} rtl={props.testament === 'OT' && version === 'SRC'} />
      {props.group && <p className="ws-hint">{t('wordstudy.kwic.keys', { group: props.group })}</p>}
    </>
  );
}

export function WorksSection({ testament, strong, onPassage }: { testament: 'OT' | 'NT'; strong: number; onPassage: (canonId: number) => void }) {
  const t = useT();
  const uiLang = useSettings((s) => s.uiLang);
  const [lang, setLang] = useState<'de' | 'en'>(worksLang(uiLang));
  // The index with the request it answers. The last one stays (dimmed) while the next loads, so the
  // DE/EN switch or a new word does not empty the section and pull the report up under the cursor.
  const [loaded, setLoaded] = useState<{ key: string; res: WorksResult } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const key = `${testament}|${strong}|${lang}`;
  const res = loaded?.res ?? null;
  const busy = loaded !== null && loaded.key !== key;
  useEffect(() => {
    let live = true;
    api
      .wordWorks(testament, strong, lang)
      .then((r) => live && (setLoaded({ key: `${testament}|${strong}|${lang}`, res: r }), setError(null)))
      .catch((e) => live && (setLoaded(null), setError(errorText(e, t))));
    return () => {
      live = false;
    };
  }, [testament, strong, lang, t]);
  const refStyle = refLang(uiLang);
  return (
    <>
      <div className="ws-works-controls" role="group" aria-label={t('wordstudy.works.lang')}>
        {(['de', 'en'] as const).map((l) => (
          <button key={l} type="button" className={`ws-seg${lang === l ? ' active' : ''}`} aria-pressed={lang === l} onClick={() => setLang(l)}>
            {l.toUpperCase()}
          </button>
        ))}
        {res && res.works.length > 0 && (
          <span className="ws-works-summary">{t('wordstudy.works.summary', { refs: res.totalRefs, works: res.works.length + res.moreWorks })}</span>
        )}
      </div>
      {error && <p className="error">{error}</p>}
      {res && res.works.length === 0 && <p className="muted">{t('wordstudy.works.none')}</p>}
      <ul className={`ws-works${busy ? ' ws-busy' : ''}`} aria-busy={busy || undefined}>
        {res?.works.map((w) => (
          <li key={w.workId}>
            <WorkDetails
              summary={
                <>
                  <span className="ws-work-title">{w.title}</span>
                  {(w.author || w.year) && <span className="ws-work-meta">{[w.author, w.year].filter(Boolean).join(', ')}</span>}
                  <span className="ws-work-n">{t(plural('wordstudy.works.refs', w.refs, uiLang), { n: w.refs })}</span>
                </>
              }
            >
              <ul className="ws-sections">
                {w.sections.map((s) => (
                  <li key={s.sectionId}>
                    <button type="button" className="ws-section-open" onClick={() => openWork(w.workId, s.blockId)} title={t('wordstudy.works.open')}>
                      {s.title || t('wordstudy.works.untitled')}
                    </button>
                    <span className="ws-section-refs">
                      {s.canonIds.map((c) => (
                        <button key={c} type="button" className="ws-ref" onClick={() => onPassage(c)}>
                          {formatReference(c, undefined, refStyle, 'short')}
                        </button>
                      ))}
                      {s.verseCount > s.canonIds.length && <span className="ws-more-verses">{t('wordstudy.works.moreVerses', { n: s.verseCount - s.canonIds.length })}</span>}
                    </span>
                    <span className="ws-work-n">{s.refs}</span>
                  </li>
                ))}
                {w.moreSections > 0 && <li className="ws-hint">{t('wordstudy.works.moreSections', { n: w.moreSections })}</li>}
              </ul>
            </WorkDetails>
          </li>
        ))}
        {res && res.moreWorks > 0 && <li className="ws-hint">{t('wordstudy.works.moreWorks', { n: res.moreWorks })}</li>}
      </ul>
    </>
  );
}

/**
 * A work in the work index: the sections (up to 80 per work, 120 works) are rendered only while it
 * is open, so a frequent word does not build thousands of hidden rows.
 */
function WorkDetails({ summary, children }: { summary: ReactNode; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <details open={open} onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary>{summary}</summary>
      {open && children}
    </details>
  );
}
