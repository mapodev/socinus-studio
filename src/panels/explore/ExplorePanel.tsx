/**
 * Visual set (FEATURES L72): books explorer (L73), works ↔ Bible intertext heat map (B11) and
 * OT ↔ NT cross-reference arcs (L75). Plain SVG, calm palette, every mark is a labelled button.
 */
import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type RefObject } from 'react';
import { entityApi } from '../../ipc/api';
import type { BookLink, BookStat, IntertextWork, PairVerses } from '../../ipc/entity';
import { useT, type UiLang } from '../../app/i18n';
import { useLinks, useSettings } from '../../app/store';
import { openEntity } from '../../app/workspaceApi';
import { refAttrs } from '../../app/RefHoverCard';
import { bookAbbr, bookName, CANON_BOOK_GROUPS } from '../../core/bibleref';
import { PanelHeader, usePanelGroup } from '../PanelHeader';
import type { PanelProps } from '../registry';
import { WORK_LANGS } from '../library/texts';
import { passageOf, refLabel } from '../work/refs';
import { arcPath, arcWidth, bookAxis, DOT_LABEL_H, heatPercent, heatStep, layoutDots, sortWithinGroups } from './layout';
import '../entity/texts';
import './texts';
import './explore.css';
import { errorText } from '../../app/userData';
import { FIND_ROOT } from '../../app/find/registry';
import { instantAttrs } from '../../app/instantTargets';

type Tab = 'books' | 'intertext' | 'arcs';
type Metric = 'words' | 'verses' | 'chapters' | 'refs' | 'xrefs';
const METRICS: Metric[] = ['words', 'verses', 'chapters', 'refs', 'xrefs'];

function useWidth<T extends HTMLElement>(min = 320): [RefObject<T | null>, number] {
  const ref = useRef<T>(null);
  const [width, setWidth] = useState(640);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => e && setWidth(Math.max(min, Math.floor(e.contentRect.width))));
    ro.observe(el);
    return () => ro.disconnect();
  }, [min]);
  return [ref, width];
}

const activate = (fn: () => void) => ({
  role: 'button' as const,
  tabIndex: 0,
  onClick: fn,
  onKeyDown: (e: KeyboardEvent) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      fn();
    }
  },
});

const abbr = (book: number, ui: UiLang) => bookAbbr(book, ui) ?? String(book);
const name = (book: number, ui: UiLang) => bookName(book, ui) ?? String(book);
const GROUP_SLOT = new Map(CANON_BOOK_GROUPS.map((g, i) => [g.id, i % 5]));

export function ExplorePanel(props: PanelProps) {
  const t = useT();
  const initial = props.params.tab;
  const [tab, setTab] = useState<Tab>(initial === 'intertext' || initial === 'arcs' ? initial : 'books');
  // A reused panel follows a new tab request (Study › Explore Visually in the menus).
  useEffect(() => {
    if (initial === 'books' || initial === 'intertext' || initial === 'arcs') setTab(initial);
  }, [initial]);
  const choose = (k: Tab) => {
    setTab(k);
    props.api.updateParameters({ ...props.params, tab: k });
  };
  return (
    <div className="panel explore">
      <PanelHeader props={props}>
        <div className="ex-tabs" role="tablist">
          {(['books', 'intertext', 'arcs'] as const).map((k) => (
            <button key={k} type="button" role="tab" aria-selected={tab === k} className={`ex-tab${tab === k ? ' active' : ''}`} onClick={() => choose(k)}>
              {t(`explore.tab.${k}`)}
            </button>
          ))}
        </div>
      </PanelHeader>
      <div className="ex-body" {...FIND_ROOT}>
        {tab === 'books' && <BooksExplorer />}
        {tab === 'intertext' && <Intertext />}
        {tab === 'arcs' && <Arcs props={props} />}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
// Books explorer (L73)

function BooksExplorer() {
  const t = useT();
  const uiLang = useSettings((s) => s.uiLang);
  const [stats, setStats] = useState<BookStat[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [metric, setMetric] = useState<Metric>('words');
  const [order, setOrder] = useState<'canon' | 'value'>('canon');
  const [ref, width] = useWidth<HTMLDivElement>();

  useEffect(() => {
    entityApi.books().then(setStats).catch((e) => setError(errorText(e, t)));
  }, [t]);

  const items = useMemo(() => (stats ?? []).map((s) => ({ book: s.book, value: s[metric] })), [stats, metric]);
  const total = items.reduce((a, b) => a + b.value, 0) || 1;
  const maxR = Math.min(30, Math.max(16, width / 26));
  const ot = useMemo(() => layoutDots(sortWithinGroups(items.filter((i) => i.book < 40), order), width, maxR), [items, order, width, maxR]);
  const nt = useMemo(() => layoutDots(sortWithinGroups(items.filter((i) => i.book >= 40), order), width, maxR), [items, order, width, maxR]);
  const fmt = (n: number) => n.toLocaleString(uiLang === 'de' ? 'de-DE' : uiLang === 'pl' ? 'pl-PL' : 'en-US');

  return (
    <div className="ex-pane" ref={ref}>
      <p className="ex-hint">{t('explore.books.hint')}</p>
      <div className="ex-controls">
        <label className="ex-control">
          <span>{t('explore.size')}</span>
          <select value={metric} onChange={(e) => setMetric(e.target.value as Metric)}>
            {METRICS.map((m) => (
              <option key={m} value={m}>
                {t(`explore.metric.${m}`)}
              </option>
            ))}
          </select>
        </label>
        <div className="ex-seg" role="radiogroup" aria-label={t('explore.order')}>
          {(['canon', 'value'] as const).map((o) => (
            <button key={o} type="button" role="radio" aria-checked={order === o} className={order === o ? 'active' : ''} onClick={() => setOrder(o)}>
              {t(`explore.order.${o}`)}
            </button>
          ))}
        </div>
      </div>
      {error && <p className="error">{error}</p>}
      {!stats && !error && <p className="muted">{t('explore.loading')}</p>}
      {stats &&
        ([['OT', ot], ['NT', nt]] as const).map(([testament, lay]) => (
          <section key={testament} className="ex-testament">
            <h3 className="ex-h3">{t(`entity.${testament}`)}</h3>
            <svg width={lay.width} height={lay.height} role="group" aria-label={t(`entity.${testament}`)}>
              {lay.rows.map((r) => (
                <text key={r.group} className="ex-row-label" x={4} y={r.y + 13}>
                  {t(`entity.group.${r.group}`)}
                </text>
              ))}
              {lay.dots.map((d) => {
                const label = t('explore.books.dot', {
                  book: name(d.book, uiLang),
                  value: fmt(d.value),
                  metric: t(`explore.metric.${metric}`),
                  pct: ((d.value / total) * 100).toFixed(1).replace('.', uiLang === 'en' ? '.' : ','),
                });
                return (
                  <g key={d.book} className={`ex-dot g${GROUP_SLOT.get(d.group) ?? 0}`} aria-label={label} {...activate(() => openEntity('book', d.book))} {...instantAttrs('book', d.book)}>
                    <title>{label}</title>
                    <circle cx={d.cx} cy={d.cy} r={d.r} />
                    <text className="ex-dot-label" x={d.cx} y={d.cy + maxR + DOT_LABEL_H - 3} textAnchor="middle">
                      {abbr(d.book, uiLang)}
                    </text>
                  </g>
                );
              })}
            </svg>
          </section>
        ))}
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
// Works ↔ Bible intertext (B11)

const LABEL_W = 230;
const ROW_H = 16;
const HEAD_H = 34;

function Intertext() {
  const t = useT();
  const uiLang = useSettings((s) => s.uiLang);
  const [lang, setLang] = useState<string>(uiLang);
  const [works, setWorks] = useState<IntertextWork[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [ref, width] = useWidth<HTMLDivElement>(480);

  useEffect(() => {
    let alive = true;
    setWorks(null);
    entityApi
      .intertext(lang)
      .then((w) => alive && setWorks(w))
      .catch((e) => alive && setError(errorText(e, t)));
    return () => {
      alive = false;
    };
  }, [lang, t]);

  const cell = Math.max(5, (width - LABEL_W - 8) / 66);
  const x = (book: number) => LABEL_W + (book - 1) * cell;
  const colTotals = useMemo(() => {
    const m = new Map<number, number>();
    for (const w of works ?? []) for (const b of w.books) m.set(b.book, (m.get(b.book) ?? 0) + b.n);
    return m;
  }, [works]);
  const colMax = Math.max(1, ...colTotals.values());

  return (
    <div className="ex-pane" ref={ref}>
      <p className="ex-hint">{t('explore.intertext.hint')}</p>
      <div className="ex-controls">
        <div className="ex-seg" role="radiogroup" aria-label={t('explore.intertext.lang')}>
          {[...WORK_LANGS, 'all'].map((l) => (
            <button key={l} type="button" role="radio" aria-checked={lang === l} className={lang === l ? 'active' : ''} onClick={() => setLang(l)}>
              {l === 'all' ? t('explore.intertext.all') : l.toUpperCase()}
            </button>
          ))}
        </div>
        {works && <span className="ex-muted">{t('explore.intertext.works', { n: works.length })}</span>}
      </div>
      {error && <p className="error">{error}</p>}
      {!works && !error && <p className="muted">{t('explore.loading')}</p>}
      {works && works.length === 0 && <p className="muted">{t('explore.intertext.none')}</p>}
      {works && works.length > 0 && (
        <svg className="ex-matrix" width={LABEL_W + 66 * cell + 8} height={HEAD_H + works.length * ROW_H + 4} role="group" aria-label={t('explore.tab.intertext')}>
          {/* Column totals as a thin bar per book; the book label opens the book page. */}
          {Array.from({ length: 66 }, (_, i) => i + 1).map((book) => {
            const n = colTotals.get(book) ?? 0;
            const h = n ? Math.max(1.5, Math.sqrt(n / colMax) * (HEAD_H - 14)) : 0;
            return (
              <g key={book} className={`ex-col${book >= 40 ? ' nt' : ''}`} aria-label={`${name(book, uiLang)}: ${n}`} {...activate(() => openEntity('book', book))} {...instantAttrs('book', book)}>
                <title>{`${name(book, uiLang)}: ${n}`}</title>
                <rect className="ex-col-hit" x={x(book)} y={0} width={cell} height={HEAD_H} />
                <rect className="ex-col-bar" x={x(book) + 0.5} y={HEAD_H - 4 - h} width={Math.max(1, cell - 1)} height={h} />
              </g>
            );
          })}
          <line className="ex-split" x1={x(40) - 0.5} x2={x(40) - 0.5} y1={HEAD_H - 2} y2={HEAD_H + works.length * ROW_H} />
          {works.map((w, row) => {
            const y = HEAD_H + row * ROW_H;
            const max = Math.max(1, ...w.books.map((b) => b.n));
            return (
              <g key={w.workId} className="ex-row">
                <g className="ex-row-head" aria-label={w.title} {...activate(() => openEntity('work', w.workId))} {...instantAttrs('work', w.workId)}>
                  <title>{[w.title, w.author, w.year].filter(Boolean).join(' · ')}</title>
                  <rect className="ex-row-hit" x={0} y={y} width={LABEL_W - 6} height={ROW_H} />
                  <text className="ex-row-title" x={LABEL_W - 10} y={y + ROW_H / 2 + 1} textAnchor="end" dominantBaseline="middle">
                    {w.title.length > 34 ? `${w.title.slice(0, 33)}…` : w.title}
                    {lang === 'all' ? ` (${w.lang})` : ''}
                  </text>
                </g>
                {w.books.map((b) => {
                  const label = t('explore.intertext.cell', { work: w.title, book: name(b.book, uiLang), n: b.n });
                  return (
                    <rect
                      key={b.book}
                      className="ex-cell"
                      x={x(b.book) + 0.5}
                      y={y + 1}
                      width={Math.max(1, cell - 1)}
                      height={ROW_H - 2}
                      rx={1.5}
                      style={{ fill: `color-mix(in srgb, var(--c-accent) ${heatPercent(heatStep(b.n, max))}%, var(--c-background))` }}
                      aria-label={label}
                      {...activate(() => openEntity('work', w.workId))} {...instantAttrs('work', w.workId)}
                    >
                      <title>{label}</title>
                    </rect>
                  );
                })}
              </g>
            );
          })}
        </svg>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
// OT ↔ NT cross-reference arcs (L75)

const TOP_ARCS = 160;

function Arcs({ props }: { props: PanelProps }) {
  const t = useT();
  const uiLang = useSettings((s) => s.uiLang);
  const [group] = usePanelGroup(props);
  const setPassage = useLinks((s) => s.setPassage);
  const [links, setLinks] = useState<BookLink[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [focus, setFocus] = useState<number | null>(null);
  const [pair, setPair] = useState<BookLink | null>(null);
  const [verses, setVerses] = useState<PairVerses | null>(null);
  const [ref, width] = useWidth<HTMLDivElement>(480);

  useEffect(() => {
    entityApi.otNt().then(setLinks).catch((e) => setError(errorText(e, t)));
  }, [t]);
  useEffect(() => {
    setVerses(null);
    if (!pair) return;
    let alive = true;
    entityApi
      .pairVerses(pair.ot, pair.nt)
      .then((v) => alive && setVerses(v))
      .catch((e) => alive && setError(errorText(e, t)));
    return () => {
      alive = false;
    };
  }, [pair, t]);

  const shown = useMemo(() => {
    const top = (links ?? []).slice(0, TOP_ARCS);
    // Keep every link of the focused book, even below the cut.
    if (focus != null) for (const l of links ?? []) if ((l.ot === focus || l.nt === focus) && !top.includes(l)) top.push(l);
    // Thin arcs first so strong ones are drawn on top.
    return [...top].sort((a, b) => a.n - b.n);
  }, [links, focus]);
  const axis = bookAxis(width, 18, 22);
  const base = Math.ceil((width - 36) / 2) + 12;
  const max = Math.max(1, ...(links ?? []).map((l) => l.n));
  const strongest = (links ?? []).slice(0, 8);

  return (
    <div className="ex-pane" ref={ref}>
      <p className="ex-hint">{t('explore.arcs.hint')}</p>
      {error && <p className="error">{error}</p>}
      {!links && !error && <p className="muted">{t('explore.loading')}</p>}
      {links && (
        <svg className={`ex-arcs${focus != null || pair ? ' focusing' : ''}`} width={width} height={base + 44} role="group" aria-label={t('explore.tab.arcs')}>
          {shown.map((l) => {
            const on = (focus != null && (l.ot === focus || l.nt === focus)) || (pair?.ot === l.ot && pair?.nt === l.nt);
            const label = t('explore.arcs.arc', { ot: name(l.ot, uiLang), nt: name(l.nt, uiLang), n: l.n });
            return (
              <path
                key={`${l.ot}-${l.nt}`}
                className={`ex-arc${on ? ' on' : ''}`}
                d={arcPath(axis.get(l.ot) ?? 0, axis.get(l.nt) ?? 0, base)}
                strokeWidth={arcWidth(l.n, max)}
                aria-label={label}
                {...activate(() => setPair(l))}
              >
                <title>{label}</title>
              </path>
            );
          })}
          <line className="ex-baseline" x1={8} x2={width - 8} y1={base + 0.5} y2={base + 0.5} />
          {Array.from({ length: 66 }, (_, i) => i + 1).map((book) => {
            const bx = axis.get(book) ?? 0;
            return (
              <g
                key={book}
                className={`ex-axis-book${focus === book ? ' on' : ''}${book >= 40 ? ' nt' : ''}`}
                aria-label={name(book, uiLang)}
                onPointerEnter={() => setFocus(book)}
                onPointerLeave={() => setFocus(null)}
                {...activate(() => openEntity('book', book))} {...instantAttrs('book', book)}
              >
                <title>{name(book, uiLang)}</title>
                <circle cx={bx} cy={base} r={2.6} />
                <text x={bx} y={base + 8} dominantBaseline="central" transform={`rotate(90 ${bx} ${base + 8})`}>
                  {abbr(book, uiLang)}
                </text>
              </g>
            );
          })}
        </svg>
      )}
      <div className="ex-pairs">
        <h3 className="ex-h3">{pair ? t('explore.arcs.pair', { ot: name(pair.ot, uiLang), nt: name(pair.nt, uiLang) }) : t('explore.arcs.top')}</h3>
        {!pair && (
          <div className="ex-chips">
            {strongest.map((l) => (
              <button key={`${l.ot}-${l.nt}`} type="button" className="ex-chip" onClick={() => setPair(l)}>
                {abbr(l.ot, uiLang)} ↔ {abbr(l.nt, uiLang)} <span className="ex-chip-n">{l.n}</span>
              </button>
            ))}
          </div>
        )}
        {pair && verses && (
          <>
            <p className="ex-muted">{t('explore.arcs.pairTotal', { shown: verses.links.length, total: verses.total })}</p>
            <ul className="ex-links">
              {verses.links.map((v, i) => (
                <li key={i}>
                  <button type="button" className="ex-ref" {...refAttrs(v.nt, v.nt, group)} onClick={() => setPassage(group ?? 'A', passageOf(v.nt, v.nt))}>
                    {refLabel(v.nt, v.nt, uiLang)}
                  </button>
                  <span className="ex-arrow">↔</span>
                  <button type="button" className="ex-ref" {...refAttrs(v.otFrom, v.otTo, group)} onClick={() => setPassage(group ?? 'A', passageOf(v.otFrom, v.otTo))}>
                    {refLabel(v.otFrom, v.otTo, uiLang)}
                  </button>
                </li>
              ))}
            </ul>
          </>
        )}
      </div>
    </div>
  );
}
