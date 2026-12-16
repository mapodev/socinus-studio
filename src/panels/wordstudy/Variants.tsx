/**
 * Translation variants (Logos "Übersetzungs-Varianten") around the rendering donut:
 * - `ReverseDonut`: in the hover card of a rendering, a second donut of the source lemmas the edition
 *   renders with the same word (with glosses), the studied lemma emphasised.
 * - `VariantVerses`: after a click, the verses behind the slice ("herabgekommen | 9 of 80") with the
 *   rendered words marked, references linked to the reader.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { X } from 'lucide-react';
import type { Testament } from '../../ipc/api';
import { variantsApi, type VariantSources, type VariantVerse } from '../../ipc/variants';
import { useT } from '../../app/i18n';
import { useSettings, type LinkGroup } from '../../app/store';
import { refAttrs } from '../../app/RefHoverCard';
import { bookAbbr, fromCanonId } from '../../core/bibleref';
import { donutArcs } from './chartModel';
import { sliceColor } from './DonutChart';
import { layoutRingLabels, ringText, themeFont } from './ringLabels';
import { markedParts } from './variantModel';
import { plural } from './variantTexts';

/** Recent reverse lookups (insertion order = age; the oldest go beyond `SOURCE_CACHE`). */
const sourceCache = new Map<string, VariantSources | Promise<VariantSources>>();
const SOURCE_CACHE = 200;

function remember(id: string, v: VariantSources | Promise<VariantSources>): void {
  sourceCache.delete(id);
  sourceCache.set(id, v);
  while (sourceCache.size > SOURCE_CACHE) sourceCache.delete(sourceCache.keys().next().value!);
}
/** Hover delay before the reverse lookup starts (moving across the ring stays cheap). */
const FETCH_DELAY = 140;
const PAGE = 50;

function useSources(testament: Testament, version: string, key: string | null): { data: VariantSources | null; error: boolean } {
  const uiLang = useSettings((s) => s.uiLang);
  const id = key ? `${testament}|${version}|${uiLang}|${key}` : '';
  const cached = id ? sourceCache.get(id) : undefined;
  const [state, setState] = useState<{ id: string; data: VariantSources | null; error: boolean }>({ id: '', data: null, error: false });
  useEffect(() => {
    if (!id || !key) return;
    const hit = sourceCache.get(id);
    if (hit && !(hit instanceof Promise)) return;
    let live = true;
    const timer = window.setTimeout(() => {
      // A hover that moved on in the meantime ignores the answer (`live`); the backend caches it.
      const p = (hit as Promise<VariantSources> | undefined) ?? variantsApi.sources(testament, version, key, uiLang);
      remember(id, p);
      p.then((d) => {
        remember(id, d);
        if (live) setState({ id, data: d, error: false });
      }).catch(() => {
        sourceCache.delete(id);
        if (live) setState({ id, data: null, error: true });
      });
    }, hit ? 0 : FETCH_DELAY);
    return () => {
      live = false;
      window.clearTimeout(timer);
    };
  }, [id, key, testament, version, uiLang]);
  if (cached && !(cached instanceof Promise)) return { data: cached, error: false };
  return state.id === id ? { data: state.data, error: state.error } : { data: null, error: false };
}

const SR1 = 50;
const SR0 = 33;
const SLABEL_W = 118;
/** Vertical distance of the two-line labels. */
const SGAP = 27;

/** Second donut in the hover card: which source lemmas this rendering stands for. */
export function ReverseDonut({ testament, version, sliceKey, label, current }: { testament: Testament; version: string; sliceKey: string; label: string; current: number }) {
  const t = useT();
  const uiLang = useSettings((s) => s.uiLang);
  const { data, error } = useSources(testament, version, sliceKey);
  const script = testament === 'OT' ? 'hebrew' : 'greek';
  const fonts = useMemo(
    () => ({
      lemma: script === 'hebrew' ? themeFont(600, 14, '--font-hebrew') : themeFont(600, 13, '--font-text'),
      gloss: themeFont(500, 10.5),
      center: themeFont(600, 12),
    }),
    [script],
  );
  const items = useMemo(() => {
    if (!data) return [];
    const list: { key: string; n: number; slot: number | null; item: VariantSources['items'][number] | null }[] = data.items.map((it, i) => ({
      key: String(it.number),
      n: it.n,
      slot: i < 8 ? i + 1 : null,
      item: it,
    }));
    if (data.moreN > 0) list.push({ key: 'more', n: data.moreN, slot: null, item: null });
    return list;
  }, [data]);
  if (error) return <p className="ws-rev-note">{t('wordstudy.variants.reverse.error')}</p>;
  if (!data) return <p className="ws-rev-note">{t('wordstudy.variants.reverse.loading', { word: label })}</p>;
  if (items.length === 0) return <p className="ws-rev-note">{t('wordstudy.variants.reverse.none')}</p>;
  const size = (SR1 + 10) * 2;
  const w = size + SLABEL_W * 2;
  // Room for the label band (ring ± gap) and the two text lines of the outermost labels.
  const h = (SR1 + SGAP) * 2 + 30;
  const cx = w / 2;
  const cy = h / 2;
  const arcs = donutArcs(items, cx, cy, SR0, SR1, 1.5);
  const labels = layoutRingLabels(arcs, { cx, cy, r: SR1, gap: SGAP, offset: 16, minSweep: 0.12, max: 10 });
  const fmt = (n: number) => n.toLocaleString(uiLang);
  const textW = SLABEL_W - 8;
  const lemmaFont = fonts.lemma;
  const glossFont = fonts.gloss;
  return (
    <div className="ws-rev">
      <span className="ws-rev-title">{t(plural('wordstudy.variants.reverse.title', data.items.length + data.more, uiLang), { word: label, n: data.items.length + data.more })}</span>
      <svg width={w} height={h} viewBox={`0 0 ${w} ${h}`} aria-hidden>
        {arcs.map((a, i) => (
          <path key={a.key} d={a.d} className={`ws-rev-arc${items[i]!.item?.number === current ? ' own' : ''}`} style={{ fill: sliceColor(items[i]!.slot) }} />
        ))}
        {labels.map((l) => {
          const it = items[l.index]!;
          const anchor = l.side === 'right' ? 'start' : 'end';
          return (
            <g key={`l-${it.key}`} className={`ws-rev-label${it.item?.number === current ? ' own' : ''}`}>
              <path className="ws-ring-leader" d={l.path} style={{ stroke: sliceColor(it.slot) }} />
              {it.item ? (
                <>
                  <text className={`ws-rev-lemma ${script}`} x={l.x} y={l.y - 2} textAnchor={anchor}>
                    {ringText(it.item.lemma ?? `${testament === 'OT' ? 'H' : 'G'}${it.item.number}`, textW, lemmaFont)}
                  </text>
                  <text className="ws-rev-gloss" x={l.x} y={l.y + 10} textAnchor={anchor}>
                    {ringText(`${it.item.gloss?.text ?? ''} (${fmt(it.n)})`, textW, glossFont)}
                  </text>
                </>
              ) : (
                <text className="ws-rev-gloss" x={l.x} y={l.y + 4} textAnchor={anchor}>
                  {t(plural('wordstudy.variants.reverse.more', data.more, uiLang), { n: fmt(data.more) })}
                </text>
              )}
            </g>
          );
        })}
        <text className="ws-rev-center" x={cx} y={cy + 4} textAnchor="middle">
          {ringText(label, SR0 * 2 - 8, fonts.center)}
        </text>
      </svg>
      {data.partial && <span className="ws-rev-note">{t('wordstudy.variants.reverse.partial')}</span>}
    </div>
  );
}

/** Text with the rendered words marked. */
function Marked({ text, marks }: { text: string; marks: [number, number][] }) {
  return (
    <>
      {markedParts(text, marks).map((p, i) =>
        p.mark ? (
          <mark key={i} className="ws-var-mark">
            {p.text}
          </mark>
        ) : (
          <span key={i}>{p.text}</span>
        ),
      )}
    </>
  );
}

/** Verses behind the selected rendering slice. */
export function VariantVerses({
  testament,
  strong,
  withWords,
  version,
  keys,
  label,
  group,
  onPassage,
  onClose,
  unlisted,
}: {
  testament: Testament;
  strong: number;
  withWords: number[];
  version: string;
  keys: string[];
  label: string;
  group: LinkGroup | null;
  onPassage: (canonId: number) => void;
  onClose: () => void;
  /** The Other slice also holds renderings the chart did not list one by one (not in this list). */
  unlisted?: { renderings: number; n: number };
}) {
  const t = useT();
  const uiLang = useSettings((s) => s.uiLang);
  const [rows, setRows] = useState<VariantVerse[]>([]);
  const [head, setHead] = useState<{ n: number; total: number; verses: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const keyId = JSON.stringify([testament, strong, withWords, version, keys]);
  // The list a page belongs to: a page that arrives after the slice changed is dropped.
  const current = useRef(keyId);
  const single = keys.length === 1 ? keys[0]! : null;
  const { data: reverse } = useSources(testament, version, single);

  useEffect(() => {
    current.current = keyId;
    let live = true;
    setRows([]);
    setHead(null);
    setError(null);
    setBusy(true);
    variantsApi
      .verses(testament, strong, { with: withWords, version, keys, offset: 0, limit: PAGE })
      .then((p) => live && (setRows(p.rows), setHead({ n: p.n, total: p.total, verses: p.verses })))
      .catch(() => live && setError('wordstudy.variants.verses.error'))
      .finally(() => live && setBusy(false));
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `keyId` covers testament, strong, version and the arrays by value
  }, [keyId]);

  const more = () => {
    const id = keyId;
    setBusy(true);
    variantsApi
      .verses(testament, strong, { with: withWords, version, keys, offset: rows.length, limit: PAGE })
      .then((p) => current.current === id && setRows((r) => (r.length === p.offset ? [...r, ...p.rows] : r)))
      .catch(() => current.current === id && setError('wordstudy.variants.verses.error'))
      .finally(() => current.current === id && setBusy(false));
  };

  // Book abbreviations in the interface language (Polish has its own); chapter:verse in English.
  const sep = uiLang === 'en' ? ':' : ',';
  const ref = (v: VariantVerse) => `${bookAbbr(fromCanonId(v.canonId).book, uiLang) ?? v.book} ${v.chapter}${sep}${v.verse}`;
  const fmt = (n: number) => n.toLocaleString(uiLang);
  const others = reverse?.items.filter((i) => i.number !== strong) ?? [];
  const script = testament === 'OT' ? 'hebrew' : 'greek';

  return (
    <section className="ws-var" aria-label={t('wordstudy.variants.verses.aria', { word: label })}>
      <header className="ws-var-head">
        <span className="ws-var-word">{label}</span>
        {head && <span className="ws-var-count">{t('wordstudy.variants.verses.count', { n: fmt(head.n), total: fmt(head.total) })}</span>}
        {head && head.verses !== head.n && <span className="ws-var-sub">{t(plural('wordstudy.variants.verses.verses', head.verses, uiLang), { n: fmt(head.verses) })}</span>}
        <span className="ws-chart-spacer" />
        <button type="button" className="ws-icon-btn" onClick={onClose} title={t('wordstudy.variants.verses.close')} aria-label={t('wordstudy.variants.verses.close')}>
          <X size={14} aria-hidden />
        </button>
      </header>
      {others.length > 0 && reverse && (
        // The reverse view of the hover card in text form (also for screen readers): every source
        // word with its gloss and count.
        <div className="ws-var-also">
          <span>{t('wordstudy.variants.verses.also', { word: label })}</span>
          <ul aria-label={t('wordstudy.variants.verses.sources')}>
            {others.map((o) => (
              <li key={o.number}>
                <span className={script} lang={script === 'hebrew' ? 'he' : 'grc'}>
                  {o.lemma ?? o.number}
                </span>
                {o.gloss?.text && <span className="ws-var-gloss"> “{o.gloss.text}”</span>} ({fmt(o.n)})
              </li>
            ))}
            {reverse.more > 0 && <li>{t(plural('wordstudy.variants.reverse.more', reverse.more, uiLang), { n: fmt(reverse.more) })}</li>}
          </ul>
        </div>
      )}
      {unlisted && unlisted.renderings > 0 && (
        <p className="ws-hint">{t('wordstudy.variants.verses.unlisted', { k: fmt(unlisted.renderings), n: fmt(unlisted.n) })}</p>
      )}
      {error && <p className="error">{t(error)}</p>}
      <ol className="ws-var-list">
        {rows.map((v) => (
          <li key={v.canonId}>
            <button type="button" className="ws-ref" onClick={() => onPassage(v.canonId)} {...refAttrs(v.canonId, v.canonId, group)}>
              {ref(v)}
            </button>
            <span className="ws-var-text">{v.text ? <Marked text={v.text} marks={v.marks} /> : <span className="muted">{t('wordstudy.variants.verses.noText')}</span>}</span>
          </li>
        ))}
      </ol>
      {busy && <p className="muted">{t('wordstudy.chart.loading')}</p>}
      {!busy && head && rows.length < head.verses && (
        <button type="button" className="ws-more" onClick={more}>
          {t(plural('wordstudy.variants.verses.more', head.verses - rows.length, uiLang), { n: fmt(head.verses - rows.length) })}
        </button>
      )}
    </section>
  );
}
