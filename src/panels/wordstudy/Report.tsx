/**
 * One-click word-study report (PLAN-1.0.0 §5.2 CW2): summary, distribution over the books of the
 * testament, renderings per edition as a table and a stacked bar chart, morphology, the first 50
 * concordance lines and the work index "among the Socinians" (references only, D3), in one
 * scrollable view. Exports: PDF (template `wordStudy`, built and guarded in Rust) and Markdown
 * (work excerpts only as far as the export guard grants them, `reportModel.ts`).
 */
import { useEffect, useMemo, useState } from 'react';
import { ArrowLeft, FileDown, FileText, Printer } from 'lucide-react';
import { api, userApi, type KwicRow, type LexiconEntry, type PdfData, type PdfOptions, type VersionInfo, type WordStudy, type WorksResult } from '../../ipc/api';
import { useT, type UiLang } from '../../app/i18n';
import { useSettings } from '../../app/store';
import { openWork } from '../../app/workspaceApi';
import { errorText } from '../../app/userData';
import { bookAbbr, bookName, formatReference } from '../../core/bibleref';
import { entryText } from '../lexicon/entryText';
import { parseMorph } from '../lexicon/morph';
import { describeMorph, MORPH_DIMENSIONS, morphDimensionTitle, morphValueLabel, type MorphDimension } from '../lexicon/morphLabels';
import { kwicParts } from './kwic';
import {
  DEFAULT_KWIC,
  EXCERPT_CHARS,
  excerptAnchors,
  KWIC_EDITIONS,
  MAX_EXCERPTS,
  REPORT_KWIC,
  renderingStack,
  reportMarkdown,
  reportWorks,
  stackedEditions,
  testamentBooks,
  type ReportModel,
} from './reportModel';
import './reportTexts';

type Testament = 'OT' | 'NT';

/** The works exist in German and English only. */
const worksLang = (ui: UiLang): 'de' | 'en' => (ui === 'en' ? 'en' : 'de');
const isDim = (d: string): d is MorphDimension => (MORPH_DIMENSIONS as readonly string[]).includes(d);

export interface ReportProps {
  testament: Testament;
  strong: number;
  study: WordStudy;
  entry: LexiconEntry | null;
  versions: VersionInfo[];
  onBack: () => void;
  onPassage: (canonId: number) => void;
}

/** A section still loading, or why it failed with "Try again". */
function Pending({ error, onRetry }: { error: string | undefined; onRetry: () => void }) {
  const t = useT();
  if (!error) return <p className="muted">{t('wsReport.loading')}</p>;
  return (
    <p className="error" role="alert">
      {error}{' '}
      <button type="button" className="wsr-btn" onClick={onRetry}>
        {t('wsReport.retry')}
      </button>
    </p>
  );
}

export default function Report({ testament, strong, study, entry, versions, onBack, onPassage }: ReportProps) {
  const t = useT();
  const uiLang = useSettings((s) => s.uiLang);
  const [edition, setEdition] = useState<string>(DEFAULT_KWIC[uiLang]);
  const [kwic, setKwic] = useState<{ key: string; version: string; total: number; rows: KwicRow[] } | null>(null);
  const [works, setWorks] = useState<{ key: string; res: WorksResult } | null>(null);
  const [message, setMessage] = useState<{ text: string; error?: boolean } | null>(null);
  /** Load errors by section and request key: the section says so, the Markdown file leaves it out. */
  const [failed, setFailed] = useState<Record<string, string>>({});
  /** "Try again" of a failed section: loads it once more. */
  const [attempt, setAttempt] = useState(0);
  /** Forgets a section's error while it loads again (no old error during the new try). */
  const clearFailed = (key: string) =>
    setFailed((f) => {
      if (!(key in f)) return f;
      const next = { ...f };
      delete next[key];
      return next;
    });
  const [busy, setBusy] = useState(false);
  const label = `${testament === 'OT' ? 'H' : 'G'}${strong}`;
  const wl = worksLang(uiLang);
  const kwicKey = `${label}|${edition}`;
  const worksKey = `${label}|${wl}`;

  useEffect(() => {
    let live = true;
    clearFailed(`kwic|${testament === 'OT' ? 'H' : 'G'}${strong}|${edition}`);
    api
      .wordConcordance(testament, strong, edition, { offset: 0, limit: REPORT_KWIC })
      .then((p) => live && setKwic({ key: `${testament === 'OT' ? 'H' : 'G'}${strong}|${edition}`, version: edition, total: p.total, rows: p.rows }))
      .catch((e) => live && setFailed((f) => ({ ...f, [`kwic|${testament === 'OT' ? 'H' : 'G'}${strong}|${edition}`]: errorText(e, t) })));
    return () => {
      live = false;
    };
  }, [testament, strong, edition, t, attempt]);

  useEffect(() => {
    let live = true;
    clearFailed(`works|${testament === 'OT' ? 'H' : 'G'}${strong}|${wl}`);
    api
      .wordWorks(testament, strong, wl)
      .then((res) => live && setWorks({ key: `${testament === 'OT' ? 'H' : 'G'}${strong}|${wl}`, res }))
      .catch((e) => live && setFailed((f) => ({ ...f, [`works|${testament === 'OT' ? 'H' : 'G'}${strong}|${wl}`]: errorText(e, t) })));
    return () => {
      live = false;
    };
  }, [testament, strong, wl, t, attempt]);

  const titles = useMemo(() => Object.fromEntries([...versions.map((v) => [v.code, v.title]), ['SRC', t('wordstudy.kwic.source')]]), [versions, t]);
  const model: ReportModel = useMemo(
    () => ({
      testament,
      strong,
      label,
      lemma: entry?.lemma ?? null,
      translit: entry?.translit ?? null,
      gloss: entry ? (entryText(entry).gloss?.text ?? null) : null,
      study,
      titles,
      kwic: kwic && kwic.key === kwicKey ? { version: kwic.version, total: kwic.total, rows: kwic.rows } : null,
      works: works && works.key === worksKey ? reportWorks(works.res) : null,
    }),
    [testament, strong, label, entry, study, titles, kwic, kwicKey, works, worksKey],
  );

  const pdfArgs = (): [PdfData, PdfOptions] => [
    {
      title: t('wsReport.title', { word: [model.lemma, label].filter(Boolean).join(' ') }),
      passages: [],
      // The PDF's concordance needs an edition; the source text is not one.
      versions: [edition === 'SRC' ? DEFAULT_KWIC[uiLang] : edition],
      strong: { testament, number: strong },
      workQuotes: true,
    },
    { paper: 'a4', marginMm: 20, fontSize: 10.5, columns: 1, toc: false, lang: uiLang },
  ];
  const fileName = (ext: string) => `${t('wsReport.title', { word: label })}.${ext}`;

  const run = async (job: () => Promise<string | null>) => {
    setBusy(true);
    setMessage(null);
    try {
      const text = await job();
      if (text) setMessage({ text });
    } catch (e) {
      setMessage({ text: errorText(e, t), error: true });
    } finally {
      setBusy(false);
    }
  };
  const print = () =>
    run(async () => {
      await api.pdfOpen('wordStudy', ...pdfArgs());
      return null;
    });
  const savePdf = () =>
    run(async () => {
      const target = await api.pickSaveTarget('pdf', fileName('pdf'));
      if (!target) return null;
      const saved = await api.pdfSave('wordStudy', ...pdfArgs(), target.ticket);
      return t('wsReport.saved', { path: saved.path });
    });
  const saveMarkdown = () =>
    run(async () => {
      const target = await api.pickSaveTarget('md', fileName('md'));
      if (!target) return null;
      let quotes: { workId: number; quote: Awaited<ReturnType<typeof userApi.exportQuotes>>[number] }[] = [];
      let held = 0;
      if (model.works && model.works.works.length > 0) {
        const all = await api.listWorks();
        const slug = new Map(all.map((w) => [w.id, w.slug]));
        const wanted = excerptAnchors(model.works, (id) => slug.get(id));
        if (wanted.length > 0) {
          // One export action through the guard (export rule v2): refused text stays a reference,
          // and so does everything during an export pause (the file is written without excerpts).
          const got = await userApi.exportQuotes(wanted.map((w) => w.anchor)).catch((e: unknown) => {
            console.warn('word-study report: excerpts held back', e);
            return null;
          });
          if (got) {
            quotes = wanted.map((w, i) => ({ workId: w.workId, quote: got[i]! })).filter((q) => q.quote);
            held = quotes.filter((q) => !q.quote.text).length;
          } else held = wanted.length;
        }
      }
      const md = reportMarkdown(model, uiLang, { t, dimTitle: (d) => (isDim(d) ? morphDimensionTitle(d, uiLang) : d), valueLabel: (d, k) => (isDim(d) ? morphValueLabel(d, k, uiLang) : k) }, quotes);
      const path = await api.saveTextFile(target.ticket, 'md', md);
      return [t('wsReport.saved', { path }), held > 0 ? t('wsReport.heldBack', { n: held }) : ''].filter(Boolean).join(' ');
    });

  const hebrew = testament === 'OT';
  const kwicError = model.kwic ? undefined : failed[`kwic|${kwicKey}`];
  const worksError = model.works ? undefined : failed[`works|${worksKey}`];
  const gloss = entry ? entryText(entry).gloss : null;

  return (
    <div className="wsr" data-report={label}>
      <div className="wsr-tools" role="toolbar" aria-label={t('wsReport.open')}>
        <button type="button" className="wsr-btn" onClick={onBack}>
          <ArrowLeft size={14} aria-hidden /> {t('wsReport.back')}
        </button>
        <span className="wsr-spacer" />
        <button type="button" className="wsr-btn" disabled={busy} onClick={() => void print()}>
          <Printer size={14} aria-hidden /> {t('wsReport.print')}
        </button>
        <button type="button" className="wsr-btn" disabled={busy} onClick={() => void savePdf()}>
          <FileDown size={14} aria-hidden /> {t('wsReport.savePdf')}
        </button>
        <button type="button" className="wsr-btn" disabled={busy || (!model.kwic && !kwicError) || (!model.works && !worksError)} onClick={() => void saveMarkdown()}>
          <FileText size={14} aria-hidden /> {t('wsReport.saveMd')}
        </button>
      </div>
      {message && (
        <p className={message.error ? 'error wsr-msg' : 'muted wsr-msg'} role="status">
          {message.text}
        </p>
      )}

      <header className="wsr-head">
        <h2 className={`ws-lemma ${hebrew ? 'hebrew' : 'greek'}`} lang={hebrew ? 'he' : 'grc'}>
          {entry?.lemma ?? label}
        </h2>
        <div className="ws-title-meta">
          <span className="strong-no">{label}</span>
          {entry?.translit && <span className="ws-translit">{entry.translit}</span>}
          {gloss && <span className="ws-gloss">{gloss.text}</span>}
        </div>
      </header>

      <section className="wsr-section" data-section="summary">
        <h3>{t('wsReport.summary')}</h3>
        <dl className="ws-figures">
          <Figure label={t('wordstudy.total')} value={study.total} lang={uiLang} />
          <Figure label={t('wordstudy.verses')} value={study.verses} lang={uiLang} />
          <Figure label={t('wordstudy.books')} value={study.books.length} lang={uiLang} />
          <Figure label={t('wsReport.forms')} value={study.formCount} lang={uiLang} />
        </dl>
        <p className="ws-basis">
          {t(`wordstudy.${testament}`)} · {t(`wordstudy.basis.${testament}`)}
        </p>
      </section>

      <section className="wsr-section" data-section="books">
        <h3>{t(`wsReport.books.${testament}`)}</h3>
        <BookColumns testament={testament} study={study} lang={uiLang} />
      </section>

      <section className="wsr-section" data-section="renderings">
        <h3>{t('wordstudy.section.renderings')}</h3>
        <Renderings study={study} titles={titles} />
      </section>

      <section className="wsr-section" data-section="morph">
        <h3>{t('wordstudy.section.morph')}</h3>
        <Morphology study={study} lang={uiLang} />
      </section>

      <section className="wsr-section" data-section="kwic">
        <h3>{model.kwic ? t('wsReport.kwic', { n: model.kwic.rows.length, total: model.kwic.total, edition: titles[model.kwic.version] ?? model.kwic.version }) : t('wordstudy.section.concordance')}</h3>
        <label className="wsr-edition">
          {t('wsReport.kwic.edition')}{' '}
          <select value={edition} onChange={(e) => setEdition(e.target.value)}>
            <option value="SRC">{t('wordstudy.kwic.source')}</option>
            {KWIC_EDITIONS.map((v) => (
              <option key={v} value={v}>
                {titles[v] ?? v}
              </option>
            ))}
          </select>
        </label>
        {!model.kwic ? <Pending error={kwicError} onRetry={() => setAttempt((n) => n + 1)} /> : <KwicLines rows={model.kwic.rows} lang={uiLang} rtl={hebrew && edition === 'SRC'} onPassage={onPassage} />}
      </section>

      <section className="wsr-section" data-section="works">
        <h3>{t('wordstudy.section.works')}</h3>
        {!model.works ? (
          <Pending error={worksError} onRetry={() => setAttempt((n) => n + 1)} />
        ) : model.works.works.length === 0 ? (
          <p className="muted">{t('wordstudy.works.none')}</p>
        ) : (
          <>
            <p className="ws-hint">{t('wordstudy.works.summary', { refs: model.works.totalRefs, works: model.works.works.length + model.works.moreWorks })}</p>
            <ol className="wsr-works">
              {model.works.works.map((w) => (
                <li key={w.workId}>
                  <div className="wsr-work-head">
                    <span className="ws-work-title">{w.title}</span>
                    {(w.author || w.year) && <span className="ws-work-meta">{[w.author, w.year].filter(Boolean).join(', ')}</span>}
                    <span className="ws-work-n">{w.refs}</span>
                  </div>
                  <ul className="ws-sections">
                    {w.sections.map((s) => (
                      <li key={s.sectionId}>
                        <button type="button" className="ws-section-open" onClick={() => openWork(w.workId, s.blockId)} title={t('wordstudy.works.open')}>
                          {s.title || t('wordstudy.works.untitled')}
                        </button>
                        <span className="ws-section-refs">
                          {s.canonIds.map((c) => (
                            <button key={c} type="button" className="ws-ref" onClick={() => onPassage(c)}>
                              {formatReference(c, undefined, uiLang, 'short')}
                            </button>
                          ))}
                        </span>
                      </li>
                    ))}
                    {w.hiddenSections > 0 && <li className="ws-hint">{t('wordstudy.works.moreSections', { n: w.hiddenSections })}</li>}
                  </ul>
                </li>
              ))}
            </ol>
            {model.works.moreWorks > 0 && <p className="ws-hint">{t('wordstudy.works.moreWorks', { n: model.works.moreWorks })}</p>}
            <p className="ws-hint">{t('wsReport.worksNote', { n: MAX_EXCERPTS, chars: EXCERPT_CHARS })}</p>
          </>
        )}
      </section>
    </div>
  );
}

function Figure({ label, value, lang }: { label: string; value: number; lang: UiLang }) {
  return (
    <div className="ws-figure">
      <dt>{label}</dt>
      <dd>{value.toLocaleString(lang)}</dd>
    </div>
  );
}

const COL_W = 18;
const PLOT_H = 90;
/** Room for the longest abbreviation ("2 Thess", "1. Thess"), set upright. */
const LABEL_H = 46;

/** Columns for every book of the testament, books without the word as a hairline. */
function BookColumns({ testament, study, lang }: { testament: Testament; study: WordStudy; lang: UiLang }) {
  const t = useT();
  const books = testamentBooks(testament, study.books);
  const max = Math.max(1, ...books.map((b) => b.n));
  const width = books.length * COL_W;
  return (
    <div className="wsr-books">
      <svg width={width} height={PLOT_H + LABEL_H} viewBox={`0 0 ${width} ${PLOT_H + LABEL_H}`} role="img" aria-label={`${t(`wsReport.books.${testament}`)}: ${books
          .filter((b) => b.n > 0)
          .map((b) => `${bookName(b.book, lang) ?? bookAbbr(b.book, lang)} ${b.n}`)
          .join(', ')}`}>
        {books.map((b, i) => {
          const h = b.n > 0 ? Math.max(2, ((PLOT_H - 12) * b.n) / max) : 1;
          const x = i * COL_W + 3;
          return (
            <g key={b.book} className={b.n > 0 ? 'wsr-col' : 'wsr-col zero'}>
              <title>{`${bookName(b.book, lang) ?? b.book}: ${b.n}`}</title>
              <rect x={x} y={PLOT_H - h} width={COL_W - 6} height={h} />
              {b.n > 0 && (
                <text className="wsr-col-n" x={x + (COL_W - 6) / 2} y={PLOT_H - h - 3} textAnchor="middle">
                  {b.n}
                </text>
              )}
              <text className="wsr-col-label" transform={`translate(${x + (COL_W - 6) / 2 + 3}, ${PLOT_H + 4}) rotate(-90)`} textAnchor="end">
                {bookAbbr(b.book, lang) ?? b.book}
              </text>
            </g>
          );
        })}
      </svg>
    </div>
  );
}

function Renderings({ study, titles }: { study: WordStudy; titles: Readonly<Record<string, string>> }) {
  const t = useT();
  const eds = stackedEditions(study);
  if (eds.length === 0) return <p className="muted">{t('wordstudy.renderings.none')}</p>;
  return (
    <>
      <figure className="wsr-stack" aria-label={t('wsReport.stack')}>
        <figcaption className="ws-hint">{t('wsReport.stack')}</figcaption>
        {eds.map((r) => (
          <div key={r.version} className="wsr-stack-row">
            <span className="wsr-stack-ed" title={titles[r.version] ?? r.version}>
              {r.version}
            </span>
            <span
              className="wsr-stack-bar"
              role="img"
              aria-label={`${titles[r.version] ?? r.version}: ${renderingStack(r)
                .map((s) => `${s.key ?? t('wsReport.other')} ${s.n} (${Math.round(s.share * 100)} %)`)
                .join(', ')}`}
            >
              {renderingStack(r).map((s) => (
                <span
                  key={s.key ?? '…'}
                  className={s.slot ? `wsr-seg s${s.slot}` : 'wsr-seg other'}
                  style={{ flexGrow: s.share }}
                  title={`${s.key ?? t('wsReport.other')}: ${s.n} (${Math.round(s.share * 100)} %)`}
                />
              ))}
            </span>
          </div>
        ))}
      </figure>
      <table className="wsr-table">
        <thead>
          <tr>
            <th>{t('wsReport.edition')}</th>
            <th className="n">{t('wsReport.count')}</th>
            <th>{t('wsReport.renderings')}</th>
          </tr>
        </thead>
        <tbody>
          {eds.map((r) => (
            <tr key={r.version}>
              <td>{titles[r.version] ?? r.version}</td>
              <td className="n">{r.total}</td>
              <td>
                {renderingStack(r).map((s) => (
                  <span key={s.key ?? '…'} className="wsr-key">
                    <span className={s.slot ? `wsr-swatch s${s.slot}` : 'wsr-swatch other'} aria-hidden />
                    {s.key ?? t('wsReport.other')} <span className="muted">{s.n}</span>
                  </span>
                ))}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </>
  );
}

function Morphology({ study, lang }: { study: WordStudy; lang: UiLang }) {
  const t = useT();
  const dims = study.morph.filter((d): d is { dim: MorphDimension; values: WordStudy['morph'][number]['values'] } => isDim(d.dim));
  const constant = dims.filter((d) => d.values.length === 1).map((d) => morphValueLabel(d.dim, d.values[0]!.key, lang));
  return (
    <>
      {constant.length > 0 && <p className="ws-always">{t('wordstudy.morph.always', { list: constant.join(', ') })}</p>}
      <div className="ws-morph-grid">
        {dims
          .filter((d) => d.values.length > 1)
          .map((d) => {
            const total = d.values.reduce((a, v) => a + v.n, 0);
            return (
              <div key={d.dim} className="ws-morph-dim">
                <h4>{morphDimensionTitle(d.dim, lang)}</h4>
                {d.values.map((v) => (
                  <div key={v.key} className="ws-morph-row">
                    <span className="ws-morph-label">{morphValueLabel(d.dim, v.key, lang)}</span>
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
      <table className="ws-forms">
        <caption className="ws-hint">{t('wordstudy.morph.forms', { n: study.formCount })}</caption>
        <tbody>
          {study.forms.slice(0, 12).map((f) => (
            <tr key={f.key}>
              <td className="ws-forms-desc">{describeMorph(parseMorph(f.key, study.testament), lang).summary}</td>
              <td className="ws-forms-code">
                <code>{f.key}</code>
              </td>
              <td className="ws-rend-n">{f.n}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </>
  );
}

function KwicLines({ rows, lang, rtl, onPassage }: { rows: KwicRow[]; lang: UiLang; rtl: boolean; onPassage: (canonId: number) => void }) {
  const t = useT();
  return (
    <table className="wsr-kwic" dir={rtl ? 'rtl' : undefined}>
      <tbody>
        {rows.map((row) => {
          const p = kwicParts(row, 60);
          return (
            <tr key={`${row.canonId}-${row.srcWordId}`}>
              <td className="wsr-kwic-ref">
                <button type="button" className="ws-ref" onClick={() => onPassage(row.canonId)}>
                  {formatReference(row.canonId, undefined, lang, 'short')}
                </button>
              </td>
              {p.found ? (
                <>
                  <td className="wsr-kwic-before">
                    <bdi>{p.before}</bdi>
                  </td>
                  <td className="wsr-kwic-key">{p.keyword}</td>
                  <td className="wsr-kwic-after">{p.after}</td>
                </>
              ) : (
                <td className="wsr-kwic-after" colSpan={3}>
                  {p.after || t('wordstudy.kwic.missing')}
                </td>
              )}
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}
