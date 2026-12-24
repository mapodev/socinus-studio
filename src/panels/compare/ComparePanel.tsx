/**
 * Compare: the group's verse or section in all versions, one below the other. Word differences
 * Racovian NT 1630 ↔ Luther 1912 are shown in `--c-difference` (see `rntDiff.ts`), and so are the
 * textual differences between the Greek editions (TR, Byzantine, critical texts) against a chosen base
 * edition (`originalText.ts`). "Mark differences against …" marks every edition against one base
 * edition instead (`baseMarks.ts`, `src/core/diff/`): same language word by word, other languages by
 * lemma. Hebrew follows the vowel/accent display options.
 */
import './compare.css';
import '../reader/texts';
import './texts';
import { lazy, Suspense, useEffect, useMemo, useState, type ReactNode } from 'react';
import { DEFAULT_OPTIONS, pieces, type DiffOptions, type EditionMarks, type Word } from '../../core/diff';
import { useBaseMarks, type BaseMarks } from './baseMarks';
import { ListTree } from 'lucide-react';
import './reportTexts';
import { readerApi, type MappedVerse, type VersionColumn } from '../../ipc/reader';
import { decodeTokens } from '../../core/tokens';
import { sortByLanguage } from '../../core/editions';
import { useLinks, useSettings } from '../../app/store';
import { useT } from '../../app/i18n';
import { chapterVerse } from '../../core/bibleref';
import { PanelHeader, usePanelGroup } from '../PanelHeader';
import { CompareOnAir } from './live';
import type { PanelProps } from '../registry';
import { refLabel } from '../crossrefs/CrossrefsPanel';
import { buildTokens, diffTokens } from './rntDiff';
import { diffAgainstBase, hebrewDisplay, isGreek, isHebrew, markedPieces } from '../../core/originalText';
import { errorText } from '../../app/userData';
import { useSettledValue } from '../../app/useSettled';
import { usePanelVisible } from '../usePanelVisible';
import { FIND_ROOT } from '../../app/find/registry';

/** Verse steps (held arrow key) settle this long before all editions are loaded. */
const SETTLE_MS = 120;

/** The text differences report loads only when opened. */
const DiffReport = lazy(() => import('./DiffReport'));

const ORDER = ['LUT1912', 'RNT1630', 'ELB1905', 'KJV', 'BSB', 'PLBG', 'M_LXXG', 'M_LXXE'];

const verseKey = (code: string, v: MappedVerse) => `${code}:${v.chapter}:${v.verse}`;

function VerseWithDiff({ code, v, diff }: { code: string; v: MappedVerse; diff: Set<string> | null }) {
  if (!diff) return <>{v.text}</>;
  let tokens;
  try {
    tokens = decodeTokens(v.tokensJson);
  } catch {
    return <>{v.text}</>;
  }
  const key = verseKey(code, v);
  const out: ReactNode[] = [];
  let pos = 0;
  for (const t of tokens) {
    if (!diff.has(`${key}:${t.index}`)) continue;
    out.push(v.text.slice(pos, t.start), <span key={t.index} className="cmp-diff">{v.text.slice(t.start, t.end)}</span>);
    pos = t.end;
  }
  out.push(v.text.slice(pos));
  return <>{out}</>;
}

export function ComparePanel(props: PanelProps) {
  const t = useT();
  const [group] = usePanelGroup(props);
  const lang = useSettings((s) => s.uiLang);
  const passage = useLinks((s) => (group ? s.passage[group] : null));
  const base = passage ? passage.book * 1_000_000 + passage.chapter * 1000 : 43001000;
  const liveFrom = base + (passage?.verse ?? 1);
  const liveTo = base + Math.max(passage?.verseTo ?? passage?.verse ?? 1, passage?.verse ?? 1);
  // Every edition is read per passage: a background tab keeps its passage until shown again, and
  // verse steps load once they stop.
  const visible = usePanelVisible(props.api);
  const [from, to] = useSettledValue(`${liveFrom}:${liveTo}`, SETTLE_MS, !visible).split(':').map(Number) as [number, number];

  const [columns, setColumns] = useState<VersionColumn[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [greekBase, setGreekBase] = useState<string | null>(null);
  const [report, setReport] = useState(false);
  // The base edition and the word options of "Mark differences against …" stay with the panel.
  const diffBase = typeof props.params.diffBase === 'string' ? props.params.diffBase : null;
  const rawOpts = props.params.diffOptions as Record<string, unknown> | undefined;
  // Greek and Hebrew bases ignore accents unless chosen otherwise (as the Greek edition marks did).
  const baseLang = columns?.find((c) => c.version === diffBase)?.lang ?? '';
  const originalBase = isGreek(baseLang) || isHebrew(baseLang);
  const diffOpts = useMemo<DiffOptions>(() => {
    const o = { ...DEFAULT_OPTIONS, ignoreAccents: originalBase };
    for (const k of TOGGLES) if (typeof rawOpts?.[k] === 'boolean') o[k] = rawOpts[k];
    return o;
  }, [rawOpts, originalBase]);
  const setParams = (patch: Record<string, unknown>) => props.api.updateParameters({ ...props.params, ...patch });
  const baseMarks = useBaseMarks(columns, diffBase, diffOpts);
  const hebrewAccents = useSettings((s) => s.hebrewAccents);
  const hebrewVowels = useSettings((s) => s.hebrewVowels);

  useEffect(() => {
    let live = true;
    readerApi
      .compare(from, to)
      .then((c) => {
        if (!live) return;
        setColumns(orderColumns(c, lang));
        setError(null);
      })
      .catch((e) => live && setError(errorText(e, t)));
    return () => {
      live = false;
    };
  }, [from, to, lang, t]);

  const diff = useMemo(() => {
    if (diffBase) return null;
    const rnt = columns?.find((c) => c.version === 'RNT1630');
    const lut = columns?.find((c) => c.version === 'LUT1912');
    if (!rnt || !lut) return null;
    const side = (c: VersionColumn) =>
      buildTokens(c.verses.map((v) => ({ key: verseKey(c.version, v), text: v.text, tokensJson: v.tokensJson, aligns: v.aligns })));
    const d = diffTokens(side(rnt), side(lut));
    return { RNT1630: d.a, LUT1912: d.b, count: d.a.size + d.b.size };
  }, [columns, diffBase]);

  // Greek editions of the passage (at least two): differences against the chosen base.
  const greek = useMemo(() => (columns ?? []).filter((c) => isGreek(c.lang)), [columns]);
  const greekBaseCode = greek.some((c) => c.version === greekBase) ? greekBase! : (greek[0]?.version ?? null);
  const greekDiff = useMemo(() => (!diffBase && greek.length >= 2 && greekBaseCode ? diffAgainstBase(greek, greekBaseCode) : null), [diffBase, greek, greekBaseCode]);
  const rntDiff = diff;

  return (
    <div className="panel compare">
      <PanelHeader props={props}>
        <span className="panel-title">{t('panel.compare')}</span>
        <CompareOnAir from={from} to={to} columns={columns} base={diffBase} chosen={props.params.liveEditions} onChoose={(liveEditions) => setParams({ liveEditions })} />
      </PanelHeader>
      <div className="cmp-body" {...FIND_ROOT}>
        <div className="cmp-tools">
          <div className="cmp-head">{refLabel(from, to, lang)}</div>
          <span className="cmp-rep-grow" />
          <button type="button" className="cmp-rep-btn" aria-pressed={report} aria-expanded={report} disabled={!columns || columns.length < 2} onClick={() => setReport(!report)}>
            <ListTree size={14} aria-hidden /> {t('cmpReport.open')}
          </button>
        </div>
        {report && columns && columns.length >= 2 && (
          <Suspense fallback={<p className="muted">…</p>}>
            <DiffReport editions={columns} book={Math.floor(from / 1_000_000)} chapter={Math.floor(from / 1000) % 1000} from={from} to={to} />
          </Suspense>
        )}
        {columns && columns.length >= 2 && (
          <BaseBar
            columns={columns}
            base={diffBase}
            options={diffOpts}
            marks={baseMarks}
            onBase={(b) => setParams({ diffBase: b })}
            onOptions={(o) => setParams({ diffOptions: o })}
          />
        )}
        {rntDiff && rntDiff.count > 0 && (
          <div className="cmp-legend">
            <span className="cmp-swatch" />
            {t('compare.diff')}
          </div>
        )}
        {greekDiff && greekBaseCode && (
          <div className="cmp-legend cmp-greek" title={t('compare.greekHint')}>
            <span className="cmp-swatch" />
            {t('compare.greek')}
            <select value={greekBaseCode} onChange={(e) => setGreekBase(e.target.value)} aria-label={t('compare.greek')}>
              {greek.map((c) => (
                <option key={c.version} value={c.version}>
                  {c.version} · {c.title}
                </option>
              ))}
            </select>
          </div>
        )}
        {error && <p className="error">{error}</p>}
        {columns && columns.length === 0 && <p className="muted">{t('compare.empty')}</p>}
        {columns?.map((c) => {
          const marks = rntDiff ? (rntDiff[c.version as 'RNT1630' | 'LUT1912'] ?? null) : null;
          const own = baseMarks?.editions.get(c.version);
          const ownWords = baseMarks?.words.get(c.version);
          const greekMarks = greekDiff?.marks.get(c.version);
          const greekCount = greekDiff?.counts.get(c.version) ?? 0;
          const hebrew = isHebrew(c.lang);
          return (
            <div key={c.version} className="cmp-row">
              <div className="cmp-code" title={c.title}>
                {c.version}
                {own && <BaseCount marks={own} loading={baseMarks!.loading} />}
                {greekMarks && (
                  <div className={`cmp-count${c.version === greekBaseCode ? ' base' : ''}`} title={t('compare.greekHint')}>
                    {t('compare.greekCount', { n: greekCount })}
                  </div>
                )}
              </div>
              <div
                className={`cmp-text${c.protected ? ' protected' : ''}`}
                lang={c.lang}
                onCopy={c.protected ? (e) => e.preventDefault() : undefined}
                onContextMenu={c.protected ? (e) => e.preventDefault() : undefined}
              >
                {c.verses.map((v, vi) => (
                  <span key={`${v.chapter}:${v.verse}`}>
                    {(c.verses.length > 1 || v.verse !== from % 1000 || v.chapter !== Math.floor(from / 1000) % 1000) && (
                      <span className="cmp-vnum">{v.chapter !== Math.floor(from / 1000) % 1000 ? chapterVerse(v.chapter, v.verse, lang) : v.verse}</span>
                    )}
                    {own && ownWords?.[vi] ? (
                      <BaseMarked text={v.text} words={ownWords[vi]!} marks={own.marks.get(vi)} lemma={own.mode === 'lemma'} hebrew={hebrew ? { accents: hebrewAccents, vowels: hebrewVowels } : null} />
                    ) : greekMarks ? (
                      markedPieces(c.version, v, greekMarks).map((p, i) =>
                        p.mark ? (
                          <span key={i} className="cmp-diff">
                            {p.text}
                          </span>
                        ) : (
                          p.text
                        ),
                      )
                    ) : hebrew ? (
                      hebrewDisplay(v.text, { accents: hebrewAccents, vowels: hebrewVowels })
                    ) : (
                      <VerseWithDiff code={c.version} v={v} diff={marks} />
                    )}{' '}
                  </span>
                ))}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

const NO_MARKS: ReadonlySet<number> = new Set();

/** A verse with the words marked against the base; Hebrew display options apply per piece. */
function BaseMarked({ text, words, marks, lemma, hebrew }: { text: string; words: readonly Word[]; marks: ReadonlySet<number> | undefined; lemma: boolean; hebrew: { accents: boolean; vowels: boolean } | null }) {
  const shown = (s: string) => (hebrew ? hebrewDisplay(s, hebrew) : s);
  return (
    <>
      {pieces({ text, words }, marks ?? NO_MARKS).map((p, i) =>
        p.mark ? (
          <mark key={i} className={`cmp-mark${lemma ? ' cmp-by-lemma' : ''}`}>
            {shown(p.text)}
          </mark>
        ) : (
          shown(p.text)
        ),
      )}
    </>
  );
}

/** What the base comparison says about one edition, under its code. */
function BaseCount({ marks, loading }: { marks: EditionMarks; loading: boolean }) {
  const t = useT();
  if (marks.mode === 'base') return <div className="cmp-count base">{t('compare.base.isBase')}</div>;
  if (marks.mode === 'none') return <div className="cmp-count none">{loading ? '…' : t('compare.base.unmarked')}</div>;
  return (
    <div className="cmp-count" title={t(marks.mode === 'lemma' ? 'compare.base.lemmaHint' : 'compare.base.wordHint')}>
      {t('compare.base.count', { n: marks.count })}
    </div>
  );
}

const TOGGLES = ['ignoreCase', 'ignorePunct', 'ignoreAccents', 'byLemma'] as const;

/** "Mark differences against …": the base picker, the word options, the legend and the note on unmarked editions. */
function BaseBar({ columns, base, options, marks, onBase, onOptions }: {
  columns: readonly VersionColumn[];
  base: string | null;
  options: DiffOptions;
  marks: BaseMarks | null;
  onBase: (code: string | null) => void;
  onOptions: (o: DiffOptions) => void;
}) {
  const t = useT();
  const modes = marks ? [...marks.editions.values()].map((m) => m.mode) : [];
  const failed = marks?.failed ?? [];
  const unmarked = marks && !marks.loading ? [...marks.editions].filter(([code, m]) => m.mode === 'none' && !failed.includes(code)).map(([code]) => code) : [];
  const absent = base !== null && !columns.some((c) => c.version === base);
  return (
    <div className="cmp-base">
      <label>
        {t('compare.base.label')}
        <select value={base ?? ''} onChange={(e) => onBase(e.target.value || null)}>
          <option value="">{t('compare.base.off')}</option>
          {absent && (
            <option value={base} disabled>
              {base}
            </option>
          )}
          {columns.map((c) => (
            <option key={c.version} value={c.version}>
              {c.version} · {c.title}
            </option>
          ))}
        </select>
      </label>
      {base && (
        <>
          {TOGGLES.map((k) => (
            <label key={k} title={k === 'byLemma' ? t('cmpReport.byLemmaHint') : undefined}>
              <input type="checkbox" checked={options[k]} onChange={() => onOptions({ ...options, [k]: !options[k] })} />
              {t(`cmpReport.${k}`)}
            </label>
          ))}
          <span className="cmp-base-legend">
            {modes.includes('word') && (
              <span title={t('compare.base.wordHint')}>
                <span className="cmp-swatch" aria-hidden /> {t('compare.base.word')}
              </span>
            )}
            {modes.includes('lemma') && (
              <span title={t('compare.base.lemmaHint')}>
                <span className="cmp-swatch cmp-by-lemma" aria-hidden /> {t('compare.base.lemma')}
              </span>
            )}
          </span>
          {absent && <p className="cmp-note">{t('compare.base.absent', { base })}</p>}
          {failed.length > 0 && <p className="cmp-note">{t('compare.base.failed', { list: failed.join(', ') })}</p>}
          {marks?.loading && <p className="cmp-note">{t('compare.base.loading')}</p>}
          {unmarked.length > 0 && <p className="cmp-note">{t('compare.base.note', { list: unmarked.join(', '), base })}</p>}
        </>
      )}
    </div>
  );
}

/** Main editions in fixed order, then the further editions grouped by language. */
function orderColumns<C extends { version: string; lang: string }>(columns: readonly C[], uiLang: string): C[] {
  const main = columns.filter((c) => ORDER.includes(c.version)).sort((a, b) => ORDER.indexOf(a.version) - ORDER.indexOf(b.version));
  return [...main, ...sortByLanguage(columns.filter((c) => !ORDER.includes(c.version)), uiLang)];
}
