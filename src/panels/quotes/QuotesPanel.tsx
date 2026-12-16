/**
 * OT quotations in the NT (V040 feature 10): Swete's table (1900) with Toy's (1884), each
 * quotation in three columns — Masoretic text (WLC), Septuagint, Greek NT — with the words the LXX
 * and the NT do not share marked and an estimate which source the NT wording follows. A switch
 * shows the translations instead (the user's Bible, Brenton's LXX). Follows the link group: the
 * quotations of the reader's chapter come first.
 */
import '../openviews/texts';
import '../openviews/openviews.css';
import { useEffect, useEffectEvent, useMemo, useState } from 'react';
import { Quote } from 'lucide-react';
import { inTauri } from '../../ipc/api';
import { openViewsApi, type OtQuote } from '../../ipc/openviews';
import { useLinks, useSettings } from '../../app/store';
import { useT } from '../../app/i18n';
import { errorText } from '../../app/userData';
import { parseOsisRange } from '../../core/bibleref/osis';
import { PanelHeader, usePanelGroup } from '../PanelHeader';
import type { PanelProps } from '../registry';
import { readingLabel } from '../plans/plans';
import { agreement, stem, verdict } from '../openviews/model';
import { Attribution, ColumnVerses, Missing, RefLink, columnTokens, firstInstalled, useColumns, useVersions, type ColumnSpec } from '../openviews/shared';
import { FIND_ROOT } from '../../app/find/registry';

/** Greek NT editions in order of preference (critical text first, as the LXX comparison). */
const GREEK_NT = ['NES1904', 'WH1881', 'TISCH8', 'RP2018', 'SCR1894', 'TR1550', 'ELZ1624'];

/** `Mic.5.1` / `Ps.90.11-Ps.90.12;Ps.90.13` → readable label. */
function osisLabel(osis: string, lang: 'de' | 'en' | 'pl'): string {
  return osis
    .split(';')
    .map((o) => {
      const r = parseOsisRange(o.trim());
      return r ? readingLabel([r.canonFrom, r.canonTo], lang) : o;
    })
    .join('; ');
}

/** True when quotation `q` touches the canon range `[a, b]` (NT or OT side). */
const touches = (q: OtQuote, [a, b]: readonly [number, number]) => [...q.ntRefs, ...q.otRefs].some(([x, y]) => x <= b && y >= a);

export function QuotesPanel(props: PanelProps) {
  const t = useT();
  const lang = useSettings((s) => s.uiLang);
  const defaultVersion = useSettings((s) => s.defaultVersion);
  const [group] = usePanelGroup(props);
  const linked = useLinks((s) => (group ? s.passage[group] : null));
  const p = props.params;
  const selectedId = typeof p.quote === 'number' ? p.quote : null;
  const translations = p.translations === true;
  const marks = p.marks !== false;
  const setParams = (patch: Record<string, unknown>) => props.api.updateParameters({ ...props.params, ...patch });

  const versions = useVersions();
  const [all, setAll] = useState<OtQuote[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!inTauri()) return;
    openViewsApi
      .otQuotes()
      .then(setAll)
      .catch((e: unknown) => setError(errorText(e, t)));
  }, [t]);

  // Quotations touching the reader's chapter (NT or OT side).
  const chapterStart = linked ? linked.book * 1_000_000 + linked.chapter * 1000 : null;
  const chapter = chapterStart == null ? null : [chapterStart, chapterStart + 999];
  const inChapter = useMemo(() => (chapterStart != null && all ? all.filter((q) => touches(q, [chapterStart, chapterStart + 999])) : []), [all, chapterStart]);
  // The reader's verse selects its quotation; a quotation the user picks stays until the verse changes.
  const followVerse = useEffectEvent((canon: number, quotes: OtQuote[]) => {
    const hit = quotes.find((q) => touches(q, [canon, canon]));
    if (hit && hit.id !== selectedId) setParams({ quote: hit.id });
  });
  useEffect(() => {
    if (!linked?.verse || !all) return;
    followVerse(linked.book * 1_000_000 + linked.chapter * 1000 + linked.verse, all);
  }, [linked?.book, linked?.chapter, linked?.verse, all]);

  const quote = all?.find((q) => q.id === selectedId) ?? null;
  const greek = (typeof p.greek === 'string' ? p.greek : null) ?? firstInstalled(versions, GREEK_NT) ?? 'NES1904';
  const codes = translations ? { heb: defaultVersion, lxx: 'M_LXXE', nt: defaultVersion } : { heb: 'WLC', lxx: 'M_LXXG', nt: greek };
  const installed = (code: string) => versions.length === 0 || versions.some((v) => v.code === code);
  const specs: ColumnSpec[] = quote
    ? [
        { key: 'heb', version: codes.heb, ranges: quote.otRefs },
        // Canon positions (English numbering): every package maps its own verse numbers to them.
        { key: 'lxx', version: codes.lxx, ranges: quote.otRefs },
        { key: 'nt', version: codes.nt, ranges: quote.ntRefs },
      ].filter((s) => installed(s.version))
    : [];
  const texts = useColumns(specs);
  const tokens = { heb: columnTokens(texts.heb), lxx: columnTokens(texts.lxx), nt: columnTokens(texts.nt) };
  const lxxFlat = tokens.lxx.flat();
  const ntFlat = tokens.nt.flat();
  // Marks and the estimate compare the two Greek columns only (never across languages).
  const compare = !translations && lxxFlat.length > 0 && ntFlat.length > 0;
  const lxxStems = new Set(lxxFlat.filter((x) => x.key).map((x) => stem(x.key)));
  const ntStems = new Set(ntFlat.filter((x) => x.key).map((x) => stem(x.key)));
  const onlyNt = compare && marks ? new Set([...ntStems].filter((s) => !lxxStems.has(s))) : null;
  const onlyLxx = compare && marks ? new Set([...lxxStems].filter((s) => !ntStems.has(s))) : null;
  const share = compare ? agreement(ntFlat, lxxFlat) : 0;
  const v = verdict(share, compare);
  const langOf = (code: string) => versions.find((x) => x.code === code)?.lang ?? '';
  const list = chapter && inChapter.length > 0 ? inChapter : (all ?? []);
  const refLang = lang === 'de' || lang === 'pl' ? lang : 'en';

  const column = (key: 'heb' | 'lxx' | 'nt', title: string, code: string, marked: Set<string> | null, refs: [number, number][]) => (
    <section className="ov-column" key={key}>
      <header className="ov-column-head">
        <strong>{title}</strong>
        <span className="muted small">{code}</span>
        <span className="ov-column-refs">
          {refs.map(([a, b]) => (
            <RefLink key={`${a}-${b}`} from={a} to={b} group={group} />
          ))}
        </span>
      </header>
      {installed(code) ? (
        <ColumnVerses column={texts[key]} tokens={tokens[key]} marked={marked} lang={langOf(code)} />
      ) : (
        <p className="muted ov-message">{t('ov.notInstalled', { code })}</p>
      )}
    </section>
  );

  return (
    <div className="panel ov-panel">
      <PanelHeader props={props}>
        <Quote size={15} aria-hidden />
        <span className="panel-title">{t('panel.quotes')}</span>
        {!translations && GREEK_NT.some((c) => versions.some((x) => x.code === c)) && (
          <select className="ov-select" aria-label={t('ov.edition')} title={t('ov.edition')} value={greek} onChange={(e) => setParams({ greek: e.target.value })}>
            {GREEK_NT.filter((c) => versions.some((x) => x.code === c)).map((c) => (
              <option key={c} value={c}>
                {versions.find((x) => x.code === c)?.title ?? c}
              </option>
            ))}
          </select>
        )}
      </PanelHeader>
      <div className="ov-toolbar">
        <label className="ov-check" title={t('ov.marksHint')}>
          <input type="checkbox" checked={marks} onChange={(e) => setParams({ marks: e.target.checked })} />
          {t('ov.marks')}
        </label>
        <label className="ov-check" title={t('q.translationsHint')}>
          <input type="checkbox" checked={translations} onChange={(e) => setParams({ translations: e.target.checked })} />
          {t('q.translations')}
        </label>
      </div>
      {error && <p className="error ov-message">{error}</p>}
      {all && all.length === 0 ? (
        <Missing />
      ) : (
        <div className="ov-split" {...FIND_ROOT}>
          <nav className="ov-nav" aria-label={t('panel.quotes')}>
            <p className="ov-part">{chapter && inChapter.length > 0 ? t('q.inChapter', { ref: readingLabel([chapter[0]!, chapter[1]!], lang) }) : t('q.all')}</p>
            {!all && <p className="muted ov-message">{t('ov.loading')}</p>}
            <ul className="ov-list">
              {list.map((q) => (
                <li key={q.id}>
                  <button type="button" className={`ov-row${q.id === selectedId ? ' active' : ''}`} onClick={() => setParams({ quote: q.id })}>
                    <span className="ov-row-main">{readingLabel([q.ntFrom, q.ntTo], lang)}</span>
                    <span className="ov-row-meta">← {q.otRefs.map((r) => readingLabel(r, lang)).join('; ')}</span>
                  </button>
                </li>
              ))}
            </ul>
          </nav>
          <article className="ov-detail">
            {!quote ? (
              <p className="muted ov-message">{t('q.pick')}</p>
            ) : (
              <>
                <h2 className="ov-title">
                  {readingLabel([quote.ntFrom, quote.ntTo], lang)} ← {quote.otRefs.map((r) => readingLabel(r, lang)).join('; ')}
                </h2>
                <p className="muted small">
                  {t(`q.source.${quote.source}`)}
                  {quote.swetePage && ` · ${t('q.page', { page: quote.swetePage.replace(/^p+\.\s*/, '') })}`}
                  {quote.otMt && ` · ${t('q.numbering.mt', { ref: osisLabel(quote.otMt, refLang) })}`}
                  {quote.lxx && ` · ${t('q.numbering.lxx', { ref: osisLabel(quote.lxx, refLang) })}`}
                </p>
                {!translations && (
                  <p className="ov-verdict">
                    {t(`q.verdict.${v}`, { p: Math.round(share * 100) })} <span className="muted small">{t('q.verdictNote')}</span>
                  </p>
                )}
                <div className="ov-columns" style={{ gridTemplateColumns: 'repeat(3, minmax(170px, 1fr))' }}>
                  {column('heb', t(translations ? 'q.ot' : 'q.hebrew'), codes.heb, null, quote.otRefs)}
                  {column('lxx', t(translations ? 'q.lxxEn' : 'q.lxx'), codes.lxx, onlyLxx, quote.otRefs)}
                  {column('nt', t('q.nt'), codes.nt, onlyNt, quote.ntRefs)}
                </div>
              </>
            )}
            <Attribution text={t('q.attribution')} />
          </article>
        </div>
      )}
    </div>
  );
}
