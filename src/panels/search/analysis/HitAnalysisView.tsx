/**
 * Hit analysis of a Bible, Strong or grammar search (V040-ACCORDANCE #6): distribution per book
 * with drill-down into the chapters (count or per 1,000 words), tables of the matched forms
 * (click filters), set operations with another tab's result, a saved search or a verse list, and
 * the resulting verse list: open, save as a verse list (one undo step), copy references, or copy
 * the verses through the Copy Bible Verses dialog (its limits and the export guard apply).
 * Loaded lazily with the "Analysis" view of the search panel.
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { ClipboardCopy, Copy, ListPlus, X } from 'lucide-react';
import { userApi, type Collection } from '../../../ipc/api';
import { hitsApi, MAX_LIST_ITEMS, type HitAnalysis, type HitSource } from '../../../ipc/hits';
import { searchesApi, type SavedSearch } from '../../../ipc/searches';
import { useT } from '../../../app/i18n';
import { useSettings } from '../../../app/store';
import { useUi } from '../../../app/ui';
import { errorText } from '../../../app/userData';
import { openPanel } from '../../../app/workspaceApi';
import { refText } from '../../../app/contextmenu/common';
import { passageTextOf } from '../../../app/copyverses/ctxItems';
import { openCopyVerses } from '../../../app/copyverses/store';
import { VirtualList } from '../../../app/virtual/VirtualList';
import { useSavedRanges } from '../RangeSelect';
import { LOOKUP_CHUNK, useVersesIn } from '../HitsIn';
import {
  bookBars,
  chapterBars,
  combine,
  combinedName,
  formatValue,
  NO_SELECTION,
  selectedIndices,
  SET_OPS,
  toAnchors,
  type Bar,
  type Measure,
  type Selection,
  type SetOp,
} from './model';
import { listIds, OPERAND_KINDS, operandKey, parseOperandKey, savedSource, sourceIds, type Operand, type Resolved } from './operands';
import { useTabResults, type ResultTab } from './results';
import './texts';
import './analysis.css';

interface Props {
  source: HitSource;
  tab: ResultTab;
  /** The query as the user sees it (default names). */
  label: string;
  bookName: (book: number) => string;
  /** Free edition for the verse text of the list (null: references only). */
  textVersion: string | null;
  textLang?: string;
  /** Edition label for the renderings table (Strong searches). */
  edition: string;
  onOpen: (canonId: number) => void;
}

const FORMS_SHOWN = 12;

function Bars({ bars, selected, measure, lang, name, title, onPick }: {
  bars: Bar[];
  selected: number | null;
  measure: Measure;
  lang: string;
  name: (key: number) => string;
  title: string;
  onPick: (key: number) => void;
}) {
  const t = useT();
  const BAR = 8;
  const GAP = 2;
  const H = 64;
  const max = Math.max(...bars.map((b) => b.value), 0) || 1;
  const width = Math.max(bars.length * (BAR + GAP), 1);
  return (
    <div className="hits-bars">
      <span className="hits-bars-max muted">{formatValue(max, measure, lang)}</span>
      <svg className="search-chart" viewBox={`0 0 ${width} ${H + 2}`} preserveAspectRatio="none" role="img" aria-label={title}>
        {bars.map((b, i) => {
          const h = b.value === 0 ? 0 : Math.max(2, (b.value / max) * H);
          return (
            // a11y-ignore: mouse shortcut only; the book and chapter selects above do the same by keyboard
            <g key={b.key} className={`bar${selected === b.key ? ' selected' : ''}${selected != null && selected !== b.key ? ' dim' : ''}`} onClick={() => onPick(b.key)}>
              <title>{t('hits.bar', { name: name(b.key), n: b.count.toLocaleString(lang), rate: formatValue(b.words ? (b.count * 1000) / b.words : 0, 'rate', lang) })}</title>
              <rect x={i * (BAR + GAP)} y={0} width={BAR + GAP} height={H} className="hit" />
              <rect x={i * (BAR + GAP)} y={H - h} width={BAR} height={h} />
            </g>
          );
        })}
        <line x1={0} x2={width} y1={H + 0.5} y2={H + 0.5} className="axis" />
      </svg>
      {bars.length > 0 && (
        <div className="hits-bars-ends muted">
          <span>{name(bars[0]!.key)}</span>
          <span>{name(bars.at(-1)!.key)}</span>
        </div>
      )}
    </div>
  );
}

function FormTable({ title, forms, picked, onPick, lang, textLang }: {
  title: string;
  forms: HitAnalysis['forms'];
  picked: number | null;
  onPick: (i: number) => void;
  lang: string;
  textLang?: string;
}) {
  const t = useT();
  const [all, setAll] = useState(false);
  const shown = all ? forms : forms.slice(0, FORMS_SHOWN);
  return (
    <section className="hits-forms" aria-label={title}>
      <h4>{title}</h4>
      <table>
        <thead>
          <tr>
            <th />
            <th>{t('hits.form.count')}</th>
            <th>{t('hits.form.verses')}</th>
          </tr>
        </thead>
        <tbody>
          {shown.map((f, i) => (
            <tr key={f.form} className={picked === i ? 'on' : ''}>
              <td>
                <button type="button" className="hits-form" lang={textLang} aria-pressed={picked === i} title={t('hits.form.filter')} onClick={() => onPick(i)}>
                  {f.form}
                </button>
              </td>
              <td className="num">{f.count.toLocaleString(lang)}</td>
              <td className="num">{f.verses.length.toLocaleString(lang)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {forms.length > FORMS_SHOWN && (
        <button type="button" className="search-link" onClick={() => setAll((a) => !a)}>
          {all ? t('hits.less') : t('hits.more', { n: forms.length })}
        </button>
      )}
    </section>
  );
}

/** Verse text of one row (free editions only); `undefined` while its batch loads. */
function VerseText({ text, lang }: { text: string | null | undefined; lang?: string }) {
  return (
    <span className="txt" lang={lang}>
      {text === undefined ? '…' : (text ?? '')}
    </span>
  );
}

/**
 * The ids whose verse texts the list loads for rows `first`..`last`: whole aligned blocks of
 * `LOOKUP_CHUNK` rows, so scrolling asks once per block (one `lookup_verses` call) instead of once
 * per row, and the result stays the same array while the rows move inside the blocks.
 */
export function rowBlock(first: number, last: number): [number, number] {
  return [Math.floor(first / LOOKUP_CHUNK) * LOOKUP_CHUNK, Math.ceil(Math.max(first + 1, last) / LOOKUP_CHUNK) * LOOKUP_CHUNK];
}

interface Combined {
  name: string;
  ids: number[];
  truncated: boolean;
}

export function HitAnalysisView({ source, tab, label, bookName, textVersion, textLang, edition, onOpen }: Props) {
  const t = useT();
  const lang = useSettings((s) => s.uiLang);
  const defaultVersion = useSettings((s) => s.defaultVersion);
  const sourceKey = JSON.stringify(source);
  const [data, setData] = useState<{ key: string; a: HitAnalysis } | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [measure, setMeasure] = useState<Measure>('abs');
  const [sel, setSel] = useState<Selection>(NO_SELECTION);
  const [operand, setOperand] = useState('');
  const [op, setOp] = useState<SetOp>('and');
  const [combined, setCombined] = useState<Combined | null>(null);
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState<SavedSearch[]>([]);
  const [lists, setLists] = useState<Collection[]>([]);
  const [ranges] = useSavedRanges();
  const tabResults = useTabResults((s) => s.results);

  useEffect(() => {
    let alive = true;
    setError(null);
    setSel(NO_SELECTION);
    setCombined(null);
    hitsApi
      .analyse(JSON.parse(sourceKey) as HitSource)
      .then((a) => alive && setData({ key: sourceKey, a }))
      .catch((e) => alive && setError(e));
    return () => {
      alive = false;
    };
  }, [sourceKey]);

  useEffect(() => {
    searchesApi.list().then(setSaved).catch(() => undefined);
    userApi.listCollections().then(setLists).catch(() => undefined);
  }, []);

  const a = data?.key === sourceKey ? data.a : null;
  const books = useMemo(() => (a ? bookBars(a.refs, a.words, measure) : []), [a, measure]);
  const chapters = useMemo(() => (a && sel.book != null ? chapterBars(a.refs, a.words, sel.book, measure) : []), [a, sel.book, measure]);
  const indices = useMemo(() => (a ? selectedIndices(a, sel) : []), [a, sel]);
  const selIds = useMemo(() => (a ? indices.map((i) => a.refs[i]![0]) : []), [a, indices]);
  const ids = combined?.ids ?? selIds;
  const filtered = sel.book != null || sel.form != null;
  // Verse texts of the rendered rows, a block of rows per lookup.
  const [block, setBlock] = useState<[number, number]>([0, LOOKUP_CHUNK]);
  const onRange = useCallback((first: number, last: number) => {
    const [a0, b0] = rowBlock(first, last);
    setBlock((old) => (old[0] === a0 && old[1] === b0 ? old : [a0, b0]));
  }, []);
  const blockIds = useMemo(() => ids.slice(block[0], block[1]), [ids, block]);
  const verseTexts = useVersesIn(textVersion, blockIds);

  const selName = useMemo(() => {
    if (!a) return label;
    const parts = [label];
    if (sel.book != null) parts.push(sel.chapter != null ? `${bookName(sel.book)} ${sel.chapter}` : bookName(sel.book));
    if (sel.form) parts.push(`„${a[sel.form.table][sel.form.index]?.form ?? ''}“`);
    return parts.join(' · ');
  }, [a, sel, label, bookName]);

  const otherTabs = (Object.entries(tabResults) as [ResultTab, NonNullable<(typeof tabResults)[ResultTab]>][]).filter(([k]) => k !== tab);
  const savedUsable = saved.filter((s) => OPERAND_KINDS.includes(s.kind));

  const operandName = (o: Operand): string => {
    if (o.kind === 'tab') return tabResults[o.tab]?.label ?? '';
    if (o.kind === 'saved') return saved.find((s) => s.id === o.id)?.name ?? '';
    return lists.find((l) => l.id === o.id)?.name ?? '';
  };

  const runCombine = async () => {
    const o = parseOperandKey(operand);
    if (!o || !a) return;
    setBusy(true);
    setError(null);
    try {
      let r: Resolved;
      if (o.kind === 'tab') {
        const src = tabResults[o.tab]?.source;
        if (!src) return;
        r = await sourceIds(src);
      } else if (o.kind === 'saved') {
        const s = saved.find((x) => x.id === o.id);
        const src = s ? savedSource(s, ranges, defaultVersion, lang) : null;
        if (!src) {
          setError(t('hits.combine.badSaved'));
          return;
        }
        r = await sourceIds(src);
      } else {
        r = await listIds(o.id);
      }
      setCombined({ name: combinedName(selName, operandName(o), op), ids: combine(selIds, r.ids, op), truncated: r.truncated || a.truncated });
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };

  const notice = (text: string, err = false) => useUi.getState().showNotice({ text, error: err });
  const name = combined?.name ?? selName;

  const saveList = () => {
    const anchors = toAnchors(ids);
    if (anchors.length > MAX_LIST_ITEMS) {
      notice(t('hits.save.tooMany', { n: MAX_LIST_ITEMS.toLocaleString(lang) }), true);
      return;
    }
    useUi.getState().openPrompt({
      title: t('hits.save.name'),
      value: name.slice(0, 120),
      onSubmit: (n) => {
        if (!n.trim()) return;
        hitsApi
          .createListWithItems(n.trim(), anchors)
          .then((c) => {
            setLists((l) => [...l, c]);
            notice(t('hits.save.done', { name: c.name, n: c.itemCount }));
          })
          .catch((e) => notice(errorText(e, t), true));
      },
    });
  };

  const copyRefs = () => {
    void navigator.clipboard
      .writeText(passageTextOf(ids, lang))
      .then(() => notice(t('hits.copyRefs.done', { n: ids.length.toLocaleString(lang) })))
      .catch((e) => notice(errorText(e, t), true));
  };

  if (error != null && !a) return <p className="search-note">{errorText(error, t)}</p>;
  if (!a) return <p className="muted search-empty">{t('hits.loading')}</p>;

  const opKey = (o: Operand) => operandKey(o);
  return (
    <div className="hits-an">
      <div className="hits-an-top">
        {a.truncated && <p className="search-note">{t('hits.truncated', { n: a.refs.length.toLocaleString(lang) })}</p>}
        <div className="hits-an-bar">
          <div className="meaning-scope" role="radiogroup" aria-label={t('hits.measure')}>
            {(['abs', 'rate'] as Measure[]).map((m) => (
              <button key={m} type="button" role="radio" aria-checked={measure === m} className={measure === m ? 'on' : ''} onClick={() => setMeasure(m)}>
                {t(`hits.measure.${m}`)}
              </button>
            ))}
          </div>
          <select aria-label={t('hits.allBooks')} value={sel.book ?? ''} onChange={(e) => setSel((s) => ({ ...s, book: e.target.value ? Number(e.target.value) : null, chapter: null }))}>
            <option value="">{t('hits.allBooks')}</option>
            {books.map((b) => (
              <option key={b.key} value={b.key}>
                {bookName(b.key)} ({b.count})
              </option>
            ))}
          </select>
          {sel.book != null && (
            <select aria-label={t('hits.chapter', { n: '' })} value={sel.chapter ?? ''} onChange={(e) => setSel((s) => ({ ...s, chapter: e.target.value ? Number(e.target.value) : null }))}>
              <option value="">{t('hits.chapter', { n: '–' })}</option>
              {chapters.map((c) => (
                <option key={c.key} value={c.key} disabled={c.count === 0}>
                  {t('hits.chapter', { n: c.key })} ({c.count})
                </option>
              ))}
            </select>
          )}
          {filtered && (
            <button type="button" className="search-link" onClick={() => setSel(NO_SELECTION)}>
              {t('hits.clear')}
            </button>
          )}
        </div>
        {sel.book == null ? (
          <Bars bars={books} selected={null} measure={measure} lang={lang} name={bookName} title={t('hits.books')} onPick={(b) => setSel((s) => ({ ...s, book: b, chapter: null }))} />
        ) : (
          <Bars
            bars={chapters}
            selected={sel.chapter}
            measure={measure}
            lang={lang}
            name={(c) => `${bookName(sel.book!)} ${c}`}
            title={t('hits.chapters', { book: bookName(sel.book) })}
            onPick={(c) => setSel((s) => ({ ...s, chapter: s.chapter === c ? null : c }))}
          />
        )}
        <p className="muted hits-caption">{sel.book == null ? t('hits.books') : t('hits.chapters', { book: bookName(sel.book) })}</p>

        {(a.forms.length > 0 || a.originals.length > 0) && (
          <div className="hits-form-tables">
            {a.forms.length > 0 && (
              <FormTable
                title={source.kind === 'strong' ? t('hits.renderings', { edition }) : t('hits.forms')}
                forms={a.forms}
                picked={sel.form?.table === 'forms' ? sel.form.index : null}
                onPick={(i) => setSel((s) => ({ ...s, form: s.form?.table === 'forms' && s.form.index === i ? null : { table: 'forms', index: i } }))}
                lang={lang}
                textLang={source.kind === 'grammar' ? (source.query.testament === 'OT' ? 'hbo' : 'grc') : textLang}
              />
            )}
            {a.originals.length > 0 && (
              <FormTable
                title={t('hits.originals')}
                forms={a.originals}
                picked={sel.form?.table === 'originals' ? sel.form.index : null}
                onPick={(i) => setSel((s) => ({ ...s, form: s.form?.table === 'originals' && s.form.index === i ? null : { table: 'originals', index: i } }))}
                lang={lang}
                textLang={source.kind === 'strong' && source.testament === 'OT' ? 'hbo' : 'grc'}
              />
            )}
          </div>
        )}

        <section className="hits-combine" aria-label={t('hits.combine')}>
          <h4>{t('hits.combine')}</h4>
          {otherTabs.length + savedUsable.length + lists.length === 0 ? (
            <p className="muted">{t('hits.combine.none')}</p>
          ) : (
            <div className="hits-an-bar">
              <select aria-label={t('hits.combine.with')} value={operand} onChange={(e) => setOperand(e.target.value)}>
                <option value="">{t('hits.combine.pick')}</option>
                {otherTabs.length > 0 && (
                  <optgroup label={t('hits.combine.tabs')}>
                    {otherTabs.map(([k, r]) => (
                      <option key={k} value={opKey({ kind: 'tab', tab: k })}>
                        {t('hits.combine.tab', { tab: t(`search.tab.${k}`), label: r.label, n: r.total.toLocaleString(lang) })}
                      </option>
                    ))}
                  </optgroup>
                )}
                {savedUsable.length > 0 && (
                  <optgroup label={t('hits.combine.saved')}>
                    {savedUsable.map((s) => (
                      <option key={s.id} value={opKey({ kind: 'saved', id: s.id })}>
                        {s.name}
                      </option>
                    ))}
                  </optgroup>
                )}
                {lists.length > 0 && (
                  <optgroup label={t('hits.combine.lists')}>
                    {lists.map((l) => (
                      <option key={l.id} value={opKey({ kind: 'list', id: l.id })}>
                        {l.name} ({l.itemCount})
                      </option>
                    ))}
                  </optgroup>
                )}
              </select>
              <div className="meaning-scope" role="radiogroup" aria-label={t('hits.combine')}>
                {SET_OPS.map((o) => (
                  <button key={o} type="button" role="radio" aria-checked={op === o} className={op === o ? 'on' : ''} title={t(`hits.op.${o}`)} onClick={() => setOp(o)}>
                    {o === 'union' ? 'A ∪ B' : o === 'and' ? 'A ∩ B' : 'A − B'}
                  </button>
                ))}
              </div>
              <button type="button" className="saved-btn primary" disabled={!operand || busy} onClick={() => void runCombine()}>
                {t('hits.combine.run')}
              </button>
            </div>
          )}
          {error != null && <p className="search-note">{typeof error === 'string' ? error : errorText(error, t)}</p>}
        </section>
      </div>

      <div className="hits-an-status">
        {combined ? (
          <>
            <strong>{t('hits.combine.result', { name: combined.name, n: combined.ids.length.toLocaleString(lang) })}</strong>
            <button type="button" className="icon-btn" onClick={() => setCombined(null)} aria-label={t('hits.combine.close')} title={t('hits.combine.close')}>
              <X size={14} />
            </button>
            {combined.truncated && <span className="muted">{t('hits.combine.truncated')}</span>}
          </>
        ) : (
          <strong>{filtered ? t('hits.selection', { n: ids.length.toLocaleString(lang) }) : t('hits.selection.all', { n: ids.length.toLocaleString(lang) })}</strong>
        )}
        <span className="hits-actions">
          <button type="button" className="icon-btn" disabled={ids.length === 0} onClick={saveList} aria-label={t('hits.save')} title={t('hits.save')}>
            <ListPlus size={15} />
          </button>
          <button type="button" className="icon-btn" disabled={ids.length === 0} onClick={copyRefs} aria-label={t('hits.copyRefs')} title={t('hits.copyRefs')}>
            <ClipboardCopy size={15} />
          </button>
          <button
            type="button"
            className="icon-btn"
            disabled={ids.length === 0}
            onClick={() => openCopyVerses({ passage: passageTextOf(ids, lang), ...(textVersion ? { edition: textVersion } : {}) })}
            aria-label={t('hits.copyVerses')}
            title={t('hits.copyVerses')}
          >
            <Copy size={15} />
          </button>
          <button type="button" className="search-link" onClick={() => openPanel('collections', {}, { reuse: true })}>
            {t('hits.openLists')}
          </button>
        </span>
      </div>
      <VirtualList
        count={ids.length}
        rowHeight={textVersion ? 66 : 32}
        resetKey={combined ?? sel}
        onRange={onRange}
        render={(i) => {
          const id = ids[i]!;
          return (
            <button type="button" className="search-hit" onClick={() => onOpen(id)}>
              <span className="ref">{refText(id)}</span>
              {textVersion && <VerseText text={verseTexts.get(id)} lang={textLang} />}
            </button>
          );
        }}
      />
    </div>
  );
}
