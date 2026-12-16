/**
 * Grammar tab of the search panel (V040-ACCORDANCE #1, "construct" light): a builder of up to six
 * word slots (lemma/Strong number and morphology from dropdowns), the distance between them,
 * testament, NT text basis and search range; a text form for power users; the hit list with the
 * matched words marked, hits per book as a small bar chart, click → reader, export as Markdown/PDF.
 * Loaded lazily with the tab.
 */
import { Suspense, useCallback, useEffect, useEffectEvent, useMemo, useRef, useState } from 'react';
import { ChevronDown, ChevronUp, FileDown, FileText, Plus, RotateCcw, X } from 'lucide-react';
import { api, inTauri, userApi, type BookInfo, type StrongHit, type VersionInfo } from '../../../ipc/api';
import { grammarApi, grammarErrorKey, type GrammarBasis, type GrammarDim, type GrammarFacets, type GrammarLink, type GrammarPage, type GrammarTestament } from '../../../ipc/grammar';
import { useLinks, useSettings } from '../../../app/store';
import { useT } from '../../../app/i18n';
import { getDockApi, openPanel } from '../../../app/workspaceApi';
import { errorText } from '../../../app/userData';
import { pdfOptions } from '../../../app/docExport';
import { anchorPoint } from '../../../app/contextmenu/detect';
import { isContextMenuKey, openContextMenu } from '../../../app/contextmenu/open';
import { refText } from '../../../app/contextmenu/common';
import type { SearchHitTarget } from '../../../app/contextmenu/types';
import { VirtualList } from '../../../app/virtual/VirtualList';
import { usePanelGroup } from '../../PanelHeader';
import type { PanelProps } from '../../registry';
import { bookNameLabel } from '../../reader/bookLabels';
import { morphDimensionTitle, morphValueLabel } from '../../lexicon/morphLabels';
import { versionLabel } from '../../../ipc/modules';
import { BookChart } from '../BookChart';
import { HitsInSelect, OpenInButton, useHitsTarget, useVersesIn } from '../HitsIn';
import { RangeSelect, spansOfKey, useSavedRanges } from '../RangeSelect';
import { builtinName, BUILTIN_RANGES, parseRangeKey } from '../ranges';
import { extractInlineRange } from '../inlineRange';
import { DIMS, MAX_DISTANCE, MAX_SLOTS, defaultLink, emptySlot, grammarText, parseGrammarText, slotIsEmpty, toDto, type GrammarState, type Slot, type Vocabulary } from './model';
import { EXPORT_MAX, exportBlocks, exportMarkdown, type ExportInput } from './export';
import { HitAnalysisView, KwicView, openVerse, ViewSwitch, type HitView } from '../analysis/ViewSwitch';
import { useTabResults } from '../analysis/results';
import { SaveSearchButton, useSavedRun } from '../saved/SavedSearches';
import { sanitizeGrammar } from '../saved/model';
import './texts';
import './grammar.css';

const PAGE = 50;
const EMPTY: GrammarState = { testament: 'NT', slots: [emptySlot()], links: [] };

const facetCache = new Map<GrammarTestament, Promise<GrammarFacets>>();
function loadFacets(t: GrammarTestament): Promise<GrammarFacets> {
  let p = facetCache.get(t);
  if (!p) {
    p = grammarApi.facets(t);
    p.catch(() => facetCache.delete(t));
    facetCache.set(t, p);
  }
  return p;
}

function useFacets(t: GrammarTestament): GrammarFacets | null {
  const [f, setF] = useState<{ t: GrammarTestament; f: GrammarFacets } | null>(null);
  useEffect(() => {
    let alive = true;
    loadFacets(t)
      .then((x) => alive && setF({ t, f: x }))
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [t]);
  return f?.t === t ? f.f : null;
}

/** Values per dimension over all parts of speech (for the text form). */
function vocabOf(f: GrammarFacets | null): Vocabulary {
  const all = f?.byPos['*'] ?? {};
  const out: Vocabulary = {};
  for (const d of DIMS) {
    const v = all[d];
    if (v) out[d] = v.map(([x]) => x);
  }
  return out;
}

function useDebounced<T>(value: T, ms: number): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const id = setTimeout(() => setV(value), ms);
    return () => clearTimeout(id);
  }, [value, ms]);
  return v;
}

const EXAMPLES: { key: string; state: GrammarState }[] = [
  {
    key: 'theos',
    state: { testament: 'NT', slots: [{ strongs: [], morph: { pos: ['article'] } }, { strongs: [2316], lemmaLabel: 'θεός', morph: {} }], links: [{ kind: 'followed', distance: 0, agree: true }] },
  },
  {
    key: 'ptc',
    state: {
      testament: 'NT',
      slots: [{ strongs: [], morph: { pos: ['article'] } }, { strongs: [], morph: { pos: ['verb'], tense: ['aorist'], mood: ['participle'] } }],
      links: [{ kind: 'followed', distance: 0, agree: true }],
    },
  },
  {
    key: 'ego',
    state: {
      testament: 'NT',
      slots: [{ strongs: [1473], lemmaLabel: 'ἐγώ', morph: { case: ['nominative'] } }, { strongs: [1510], lemmaLabel: 'εἰμί', morph: { person: ['1'] } }],
      links: [{ kind: 'followed', distance: 0, agree: false }],
    },
  },
  { key: 'bara', state: { testament: 'OT', slots: [{ strongs: [1254], lemmaLabel: 'בָּרָא', morph: { stem: ['qal'] } }], links: [] } },
];

// --- Slot editor -------------------------------------------------------------------------------

function LemmaPicker({ slot, testament, onChange }: { slot: Slot; testament: GrammarTestament; onChange: (s: Slot) => void }) {
  const t = useT();
  const uiLang = useSettings((s) => s.uiLang);
  const [text, setText] = useState('');
  const [cands, setCands] = useState<StrongHit[]>([]);
  const [focus, setFocus] = useState(false);
  const typed = useDebounced(text, 200);
  useEffect(() => {
    const q = typed.trim();
    if (!q || /^[GH]\d+$/i.test(q)) {
      setCands([]);
      return;
    }
    let alive = true;
    api
      .searchStrongEntries(q, 20, uiLang)
      .then((e) => alive && setCands(e.filter((x) => x.testament === testament).slice(0, 10)))
      .catch(() => alive && setCands([]));
    return () => {
      alive = false;
    };
  }, [typed, testament, uiLang]);
  const pick = (h: StrongHit) => {
    onChange({ ...slot, strongs: [h.number], lemmaLabel: h.lemma ?? undefined, lemma: undefined });
    setText('');
    setCands([]);
  };
  const commit = () => {
    const m = /^([GH])\s?0*(\d{1,5})$/i.exec(text.trim());
    if (m && (m[1]!.toUpperCase() === 'H') === (testament === 'OT')) {
      onChange({ ...slot, strongs: [Number(m[2])], lemmaLabel: undefined, lemma: undefined });
      setText('');
    } else if (cands[0]) pick(cands[0]);
  };
  const prefix = testament === 'OT' ? 'H' : 'G';
  if (slot.strongs.length > 0 || slot.lemma) {
    const label = slot.lemma ?? [slot.lemmaLabel, slot.strongs.map((n) => `${prefix}${n}`).join(', ')].filter(Boolean).join(' · ');
    return (
      <span className="gram-chip" lang={testament === 'OT' ? 'hbo' : 'grc'}>
        {label}
        <button type="button" className="icon-btn" aria-label={t('grammar.lemma.clear')} title={t('grammar.lemma.clear')} onClick={() => onChange({ ...slot, strongs: [], lemmaLabel: undefined, lemma: undefined })}>
          <X size={12} />
        </button>
      </span>
    );
  }
  return (
    <span className="gram-lemma">
      <input
        value={text}
        placeholder={t('grammar.lemma.placeholder')}
        aria-label={t('grammar.lemma')}
        title={t('grammar.lemma')}
        spellCheck={false}
        onChange={(e) => setText(e.target.value)}
        onFocus={() => setFocus(true)}
        onBlur={() => setTimeout(() => setFocus(false), 150)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') commit();
        }}
      />
      {focus && cands.length > 0 && (
        <span className="gram-cands" role="listbox" aria-label={t('grammar.lemma')}>
          {cands.map((h) => (
            <button key={h.number} type="button" role="option" aria-selected={false} onMouseDown={(e) => e.preventDefault()} onClick={() => pick(h)}>
              <span className="strong-no">{`${prefix}${h.number}`}</span> <span className="lemma">{h.lemma}</span> <span className="muted">{h.gloss?.text}</span>
            </button>
          ))}
        </span>
      )}
    </span>
  );
}

function SlotEditor({
  index,
  slot,
  testament,
  facets,
  onChange,
  onRemove,
}: {
  index: number;
  slot: Slot;
  testament: GrammarTestament;
  facets: GrammarFacets | null;
  onChange: (s: Slot) => void;
  onRemove: (() => void) | null;
}) {
  const t = useT();
  const lang = useSettings((s) => s.uiLang);
  const pos = slot.morph.pos?.[0] ?? '';
  const posList = (facets?.byPos['*']?.pos ?? []).filter(([v]) => v !== 'unknown');
  const dims = facets ? (pos ? facets.byPos[pos] : facets.byPos['*']) ?? {} : {};
  const shownDims = DIMS.filter((d) => d !== 'pos' && (dims[d]?.length ?? 0) > 0);
  const setDim = (d: GrammarDim, v: string) => {
    const morph = { ...slot.morph };
    if (v) morph[d] = [v];
    else delete morph[d];
    if (d === 'pos' && v) {
      // Keep only features the new part of speech has.
      const allowed = facets?.byPos[v] ?? {};
      for (const k of DIMS) if (k !== 'pos' && morph[k] && !allowed[k]) delete morph[k];
    }
    onChange({ ...slot, morph });
  };
  return (
    <div className="gram-slot" role="group" aria-label={t('grammar.word', { n: index + 1 })}>
      <span className="gram-slot-no">{index + 1}</span>
      <LemmaPicker slot={slot} testament={testament} onChange={onChange} />
      <div className="gram-dims">
        <select aria-label={morphDimensionTitle('pos', lang)} title={morphDimensionTitle('pos', lang)} value={pos} onChange={(e) => setDim('pos', e.target.value)} className={pos ? 'set' : ''}>
          <option value="">{`${morphDimensionTitle('pos', lang)}: ${t('grammar.any')}`}</option>
          {posList.map(([v]) => (
            <option key={v} value={v}>
              {morphValueLabel('pos', v, lang)}
            </option>
          ))}
        </select>
        {shownDims.map((d) => {
          const value = slot.morph[d]?.[0] ?? '';
          const title = morphDimensionTitle(d, lang);
          return (
            <select key={d} aria-label={title} title={title} value={value} onChange={(e) => setDim(d, e.target.value)} className={value ? 'set' : ''}>
              <option value="">{`${title}: ${t('grammar.any')}`}</option>
              {(dims[d] ?? []).map(([v]) => (
                <option key={v} value={v}>
                  {morphValueLabel(d, v, lang)}
                </option>
              ))}
            </select>
          );
        })}
      </div>
      {onRemove && (
        <button type="button" className="icon-btn gram-remove" onClick={onRemove} aria-label={t('grammar.removeWord')} title={t('grammar.removeWord')}>
          <X size={13} />
        </button>
      )}
    </div>
  );
}

function LinkEditor({ link, onChange }: { link: GrammarLink; onChange: (l: GrammarLink) => void }) {
  const t = useT();
  return (
    <div className="gram-link" role="group" aria-label={t('grammar.link')}>
      <select aria-label={t('grammar.link')} title={t('grammar.link')} value={link.kind} onChange={(e) => onChange({ ...link, kind: e.target.value as GrammarLink['kind'] })}>
        {(['followed', 'within', 'any'] as const).map((k) => (
          <option key={k} value={k}>
            {t(`grammar.link.${k}`)}
          </option>
        ))}
      </select>
      {link.kind !== 'any' && (
        <label className="gram-dist">
          <span>{t('grammar.link.distance')}</span>
          <input
            type="number"
            min={0}
            max={MAX_DISTANCE}
            value={link.distance}
            aria-label={t('grammar.link.distance')}
            onChange={(e) => onChange({ ...link, distance: Math.max(0, Math.min(MAX_DISTANCE, Number(e.target.value) || 0)) })}
          />
        </label>
      )}
      <label className="gram-agree">
        <input type="checkbox" checked={link.agree} onChange={(e) => onChange({ ...link, agree: e.target.checked })} />
        <span>{t('grammar.link.agree')}</span>
      </label>
    </div>
  );
}

// --- Tab ---------------------------------------------------------------------------------------

function Marked({ segs }: { segs: GrammarPage['hits'][number]['segs'] }) {
  return (
    <>
      {segs.map((s, i) => (s.h ? <mark key={i}>{s.t}</mark> : <span key={i}>{s.t}</span>))}
    </>
  );
}

export function GrammarTab({ props }: { props: PanelProps }) {
  const t = useT();
  const lang = useSettings((s) => s.uiLang);
  const defaultVersion = useSettings((s) => s.defaultVersion);
  const setPassage = useLinks((s) => s.setPassage);
  const [group] = usePanelGroup(props);

  const [state, setState] = useState<GrammarState>(() => (props.params.grammar as GrammarState | undefined) ?? EMPTY);
  /**
   * The builder is folded to one line once a finished search was handed over (example, text form,
   * saved search, "Find this lemma"), so the hits get the height; editing a dropdown keeps it open.
   */
  const [builderOpen, setBuilderOpen] = useState(() => props.params.grammar == null);
  // "Find this lemma" from the reader: a new request replaces the builder.
  const at = props.params.grammarAt as number | undefined;
  // Optional NT basis of the request (the paradigm explorer counts TR or NA).
  const askedBasis = props.params.grammarBasis as GrammarBasis | undefined;
  const onRequest = useEffectEvent(() => {
    const g = props.params.grammar as GrammarState | undefined;
    if (g && at) {
      setState(g);
      setBook(null);
      setBuilderOpen(false);
      if (askedBasis === 'na' || askedBasis === 'tr' || askedBasis === 'all') setBasis(askedBasis);
    }
  });
  // Only a new request (`grammarAt`) replaces the builder, not every parameter update.
  useEffect(() => onRequest(), [at]);
  const [basis, setBasis] = useState<GrammarBasis>(askedBasis === 'tr' || askedBasis === 'all' ? askedBasis : 'na');
  const [range, setRange] = useState('');
  const [savedRanges] = useSavedRanges();
  const [book, setBook] = useState<number | null>(null);
  const [page, setPage] = useState<GrammarPage | null>(null);
  const [loading, setLoading] = useState(false);
  /** The failure of the last search (translated when shown). */
  const [error, setError] = useState<unknown>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [textOpen, setTextOpen] = useState(false);
  const [textDraft, setTextDraft] = useState('');
  const [textError, setTextError] = useState<string | null>(null);
  const [versions, setVersions] = useState<VersionInfo[]>([]);
  const [books, setBooks] = useState<BookInfo[]>([]);
  const seq = useRef(0);
  const loadingMore = useRef(false);
  const savedNote = useSavedRun(props, ['grammar'], (r) => {
    const g = sanitizeGrammar(r.filters.grammar);
    if (!g) return;
    setState(g);
    setBook(null);
    setBasis(r.filters.basis ?? 'na');
    setRange(r.filters.range ?? '');
    setTextOpen(false);
    setBuilderOpen(false);
  });

  const facets = useFacets(state.testament);
  const otherFacets = useFacets(state.testament === 'NT' ? 'OT' : 'NT');
  const vocab = useMemo(() => vocabOf(facets), [facets]);
  const text = useMemo(() => grammarText(state, vocab), [state, vocab]);

  useEffect(() => {
    api.listVersions().then(setVersions).catch(() => undefined);
    api.listBooks(defaultVersion).then(setBooks).catch(() => setBooks([]));
  }, [defaultVersion]);

  const spans = useMemo(() => spansOfKey(range, savedRanges) ?? [], [range, savedRanges]);
  const dto = useMemo(() => toDto(state, basis, spans), [state, basis, spans]);
  const debounced = useDebounced(dto, 250);
  const query = useMemo(() => (debounced ? JSON.stringify(debounced) : ''), [debounced]);

  const run = useCallback((offset: number) => grammarApi.search(JSON.parse(query), book, offset, PAGE), [query, book]);

  useEffect(() => {
    const id = ++seq.current;
    loadingMore.current = false;
    if (!query) {
      setPage(null);
      setError(null);
      setLoading(false);
      return;
    }
    setLoading(true);
    run(0)
      .then((p) => {
        if (id !== seq.current) return;
        setPage(p);
        setError(null);
      })
      .catch((e) => {
        if (id !== seq.current) return;
        setError(e ?? 'error');
        setPage(null);
      })
      .finally(() => id === seq.current && setLoading(false));
    // `t` is left out on purpose: it is a new function on every render.
  }, [run, query]);

  const loadMore = useCallback(() => {
    if (!page?.more || loadingMore.current) return;
    loadingMore.current = true;
    const id = seq.current;
    run(page.hits.length)
      .then((p) => {
        if (id !== seq.current) return;
        setPage((old) => (old ? { ...old, hits: [...old.hits, ...p.hits], more: p.more } : p));
      })
      .catch(() => undefined)
      .finally(() => {
        loadingMore.current = false;
      });
  }, [page, run]);

  const update = (f: (s: GrammarState) => GrammarState) => {
    setState(f);
    setBook(null);
  };
  const setSlot = (i: number, s: Slot) => update((st) => ({ ...st, slots: st.slots.map((x, k) => (k === i ? s : x)) }));
  const removeSlot = (i: number) =>
    update((st) => {
      const slots = st.slots.filter((_, k) => k !== i);
      const links = [...st.links];
      links.splice(Math.max(0, i - 1), 1);
      return { ...st, slots: slots.length ? slots : [emptySlot()], links: slots.length > 1 ? links.slice(0, slots.length - 1) : [] };
    });
  const setLink = (i: number, l: GrammarLink) => update((st) => ({ ...st, links: st.slots.slice(1).map((_, k) => (k === i ? l : (st.links[k] ?? defaultLink()))) }));
  const addSlot = () => update((st) => ({ ...st, slots: [...st.slots, emptySlot()], links: [...st.slots.slice(1).map((_, k) => st.links[k] ?? defaultLink()), defaultLink()] }));
  const setTestament = (tt: GrammarTestament) => {
    if (tt === state.testament) return;
    update(() => ({ testament: tt, slots: [emptySlot()], links: [] }));
    setRange((r) => {
      const ref = parseRangeKey(r);
      if (ref?.kind !== 'builtin') return r;
      const b = BUILTIN_RANGES.find((x) => x.id === ref.id);
      return b && b.books.some((n) => (tt === 'NT' ? n >= 40 : n < 40)) ? r : '';
    });
  };
  const applyText = () => {
    // `in:Paulusbriefe` at the end: a named range (the tab keeps ranges by key).
    const inline = extractInlineRange(textDraft, lang, savedRanges);
    if (inline.unknown.length > 0) {
      setTextError(t('grammar.text.rangeUnknown', { token: inline.unknown.join(', ') }));
      return;
    }
    if (inline.keys.length > 1 || inline.keys.some((k) => k == null)) {
      setTextError(t('grammar.text.range', { token: inline.labels.join(', ') }));
      return;
    }
    const r = parseGrammarText(inline.rest, (tt) => (tt === state.testament ? vocab : vocabOf(otherFacets)), state.testament);
    if (r.error || !r.state) {
      setTextError(t(`grammar.text.${r.error?.key ?? 'noSlot'}`, { token: r.error?.token ?? '' }));
      return;
    }
    setTextError(null);
    update(() => r.state!);
    setRange(inline.keys[0] ?? '');
    setTextOpen(false);
    setBuilderOpen(false);
  };

  const bookList = useMemo(() => books.filter((b) => b.testament === state.testament && b.book <= 66), [books, state.testament]);
  const bookLabel = useCallback((b: BookInfo) => bookNameLabel(b, undefined, lang), [lang]);
  const hitsTarget = useHitsTarget('', versions);
  const hitIds = useMemo(() => page?.hits.map((h) => h.canonId) ?? [], [page]);
  const altVerses = useVersesIn(hitsTarget?.code ?? null, hitIds);
  const readerVersion = hitsTarget?.code ?? defaultVersion;

  const [view, setView] = useState<HitView>('list');
  const publish = useTabResults((s) => s.publish);
  const total = page?.total ?? 0;
  // The label is read when the results change, not on every keystroke ahead of the debounced query.
  const labelNow = useEffectEvent(() => text);
  useEffect(() => {
    if (loading) return;
    publish('grammar', query && total > 0 ? { label: labelNow(), source: { kind: 'grammar', query: JSON.parse(query) }, total } : null);
  }, [publish, query, total, loading]);
  const freeVersion = versions.find((v) => v.code === readerVersion && !v.protected) ? readerVersion : 'LUT1912';

  const go = (h: GrammarPage['hits'][number]) => {
    setPassage(group ?? 'A', { book: h.book, chapter: h.chapter, verse: h.verse });
    const dock = getDockApi();
    if (dock && !dock.panels.some((p) => p.api.component === 'reader')) openPanel('reader', { version: readerVersion });
  };
  const hitTarget = (h: GrammarPage['hits'][number]): SearchHitTarget => ({ kind: 'searchHit', canonId: h.canonId, version: readerVersion, query: text, group, open: () => go(h) });

  /** Name of the picked range in the UI language, or null. */
  const rangeName = (): string | null => {
    const r = parseRangeKey(range);
    return (r?.kind === 'builtin' ? builtinName(BUILTIN_RANGES.find((b) => b.id === r.id)!, lang) : r?.kind === 'saved' ? savedRanges.find((s) => s.id === r.id)?.name : null) ?? null;
  };
  const scopeName = () => {
    const name = rangeName();
    const picked = book ? bookList.find((b) => b.book === book) : undefined;
    return [t(`grammar.testament.${state.testament}`), state.testament === 'NT' ? basis.toUpperCase() : null, name, picked ? bookLabel(picked) : null].filter(Boolean).join(' · ');
  };

  const doExport = async (kind: 'md' | 'pdf') => {
    if (!page || !query) return;
    setStatus(null);
    try {
      const hits = [...page.hits];
      while (hits.length < Math.min(page.total, EXPORT_MAX)) {
        const p = await grammarApi.search(JSON.parse(query), book, hits.length, 100);
        if (p.hits.length === 0) break;
        hits.push(...p.hits);
      }
      const input: ExportInput = {
        title: t('grammar.exportTitle', { query: text.length > 60 ? `${text.slice(0, 59)}…` : text }),
        query: text,
        summary: t('grammar.exportCount', { v: page.total, m: page.matches, scope: scopeName() }),
        cut: page.total > EXPORT_MAX ? t('grammar.exportCut', { n: EXPORT_MAX }) : null,
        hits: hits.slice(0, EXPORT_MAX).map((h) => ({ ref: refText(h.canonId), segs: h.segs })),
        attribution: t('grammar.attribution'),
      };
      if (kind === 'md') {
        const path = await userApi.saveMarkdown(input.title, exportMarkdown(input));
        if (path) setStatus(t('grammar.exported', { path }));
        return;
      }
      const target = await api.pickSaveTarget('pdf', `${input.title.replace(/[^\p{L}\p{N} -]/gu, '_').slice(0, 80)}.pdf`);
      if (!target) return;
      const saved = await api.pdfSave('document', { title: input.title, passages: [], versions: [], blocks: exportBlocks(input) }, pdfOptions(lang), target.ticket);
      setStatus(t('grammar.exported', { path: saved.path }));
    } catch (e) {
      setStatus(errorText(e, t));
    }
  };

  const textLang = state.testament === 'OT' ? 'hbo' : 'grc';
  const empty = state.slots.every(slotIsEmpty);
  /** An empty search always shows the builder (there is nothing to fold). */
  const showBuilder = builderOpen || empty;

  return (
    <div className="gram">
      <div className="gram-builder">
        <div className="search-filters">
          <span className="meaning-scope" role="radiogroup" aria-label={t('search.tab.grammar')}>
            {(['NT', 'OT'] as const).map((tt) => (
              <button key={tt} type="button" role="radio" aria-checked={state.testament === tt} className={state.testament === tt ? 'on' : ''} onClick={() => setTestament(tt)}>
                {t(`grammar.testament.${tt}`)}
              </button>
            ))}
          </span>
          {state.testament === 'NT' && (
            <select aria-label={t('grammar.basis')} title={t('grammar.basis')} value={basis} onChange={(e) => setBasis(e.target.value as GrammarBasis)}>
              {(['na', 'tr', 'all'] as const).map((b) => (
                <option key={b} value={b}>
                  {t(`grammar.basis.${b}`)}
                </option>
              ))}
            </select>
          )}
          <RangeSelect value={range} onChange={(k) => { setRange(k); setBook(null); }} testament={state.testament} />
          <HitsInSelect version="" versions={versions} />
          {!empty && (
            <button type="button" className="search-link" onClick={() => update(() => ({ testament: state.testament, slots: [emptySlot()], links: [] }))}>
              <RotateCcw size={12} aria-hidden /> {t('grammar.reset')}
            </button>
          )}
          {!empty && (
            <SaveSearchButton
              draft={{ kind: 'grammar', query: text, filters: { grammar: state, ...(state.testament === 'NT' ? { basis } : {}), ...(range ? { range } : {}) } }}
            />
          )}
          {!empty && (
            <button type="button" className="search-link" aria-expanded={showBuilder} aria-controls={`${props.api.id}-gram-slots`} onClick={() => setBuilderOpen((o) => !o)}>
              {showBuilder ? <ChevronUp size={12} aria-hidden /> : <ChevronDown size={12} aria-hidden />} {t(showBuilder ? 'grammar.fold' : 'grammar.unfold')}
            </button>
          )}
        </div>
        {!showBuilder && (
          <button type="button" className="gram-summary" onClick={() => setBuilderOpen(true)} title={t('grammar.unfold')}>
            <code lang={textLang}>{text}</code>
          </button>
        )}
        {showBuilder && (
        <div className="gram-slots" id={`${props.api.id}-gram-slots`}>
        {state.slots.map((s, i) => (
          <div key={i} className="gram-step">
            {i > 0 && <LinkEditor link={state.links[i - 1] ?? defaultLink()} onChange={(l) => setLink(i - 1, l)} />}
            <SlotEditor index={i} slot={s} testament={state.testament} facets={facets} onChange={(x) => setSlot(i, x)} onRemove={state.slots.length > 1 ? () => removeSlot(i) : null} />
          </div>
        ))}
        <div className="gram-actions">
          {state.slots.length < MAX_SLOTS && (
            <button type="button" className="search-link" onClick={addSlot}>
              <Plus size={12} aria-hidden /> {t('grammar.addWord')}
            </button>
          )}
          <button
            type="button"
            className="search-link"
            aria-expanded={textOpen}
            onClick={() => {
              setTextDraft(rangeName() ? `${text} in:"${rangeName()}"` : text);
              setTextError(null);
              setTextOpen((o) => !o);
            }}
          >
            {t('grammar.textForm')}
          </button>
          {empty && (
            <span className="gram-examples">
              {t('grammar.examples')}
              {EXAMPLES.map((ex) => (
                <button
                  key={ex.key}
                  type="button"
                  className="search-link"
                  onClick={() => {
                    update(() => ex.state);
                    setBuilderOpen(false);
                  }}
                >
                  {t(`grammar.example.${ex.key}`)}
                </button>
              ))}
            </span>
          )}
        </div>
        {textOpen && (
          <form
            className="gram-text"
            onSubmit={(e) => {
              e.preventDefault();
              applyText();
            }}
          >
            <div className="search-input">
              <input value={textDraft} onChange={(e) => setTextDraft(e.target.value)} aria-label={t('grammar.textForm')} placeholder={t('grammar.textForm')} spellCheck={false} />
              <button type="submit" className="saved-btn primary">
                {t('grammar.textForm.apply')}
              </button>
            </div>
            {textError ? <p className="search-note">{textError}</p> : <p className="muted gram-help">{t('grammar.textForm.help')}</p>}
          </form>
        )}
        </div>
        )}
      </div>

      {savedNote}
      <div className="search-status">
        {loading ? (
          <span className="muted">{t('search.loading')}</span>
        ) : page ? (
          <>
            <strong>{t('grammar.status', { v: page.total.toLocaleString(lang), m: page.matches.toLocaleString(lang) })}</strong>
            <span className="muted">{t('search.ms', { ms: page.ms })}</span>
            {inTauri() && page.total > 0 && (
              <span className="search-present">
                <button type="button" className="icon-btn" onClick={() => void doExport('md')} title={t('grammar.exportMd')} aria-label={t('grammar.exportMd')}>
                  <FileText size={14} />
                </button>
                <button type="button" className="icon-btn" onClick={() => void doExport('pdf')} title={t('grammar.exportPdf')} aria-label={t('grammar.exportPdf')}>
                  <FileDown size={14} />
                </button>
              </span>
            )}
            {page.total > 0 && <ViewSwitch value={view} onChange={setView} kwic />}
          </>
        ) : empty ? (
          <span className="muted">{t('grammar.hint')}</span>
        ) : null}
      </div>
      {error != null && <p className="search-note">{grammarErrorKey(error) ? t(`grammar.err.${grammarErrorKey(error)}`) : errorText(error, t)}</p>}
      {status && (
        <p className="muted gram-help" role="status">
          {status}
        </p>
      )}
      {view === 'analysis' && query && page && page.total > 0 ? (
        <Suspense fallback={<p className="muted search-empty">{t('search.loading')}</p>}>
          <HitAnalysisView
            source={{ kind: 'grammar', query: JSON.parse(query) }}
            tab="grammar"
            label={text}
            bookName={(b) => {
              const x = books.find((k) => k.book === b);
              return x ? bookLabel(x) : String(b);
            }}
            textVersion={freeVersion}
            textLang={versions.find((v) => v.code === freeVersion)?.lang}
            edition={state.testament === 'OT' ? 'TAHOT' : 'TAGNT'}
            onOpen={(id) => openVerse(group, id, readerVersion)}
          />
        </Suspense>
      ) : view === 'kwic' && page && page.total > 0 ? (
        <Suspense fallback={<p className="muted search-empty">{t('search.loading')}</p>}>
          <KwicView hits={page.hits} total={page.total} more={page.more} onLoadMore={loadMore} onOpen={(i) => go(page.hits[i]!)} protectedText={false} textLang={textLang} />
        </Suspense>
      ) : (
      <>
      {page && page.byBook.length > 0 && bookList.length > 0 && (
        <div className="search-chart-box" title={t('search.chart')}>
          <BookChart
            books={bookList}
            counts={page.byBook}
            selected={book}
            label={bookLabel}
            tooltip={(b, n) => t('search.chart.book', { book: b, n })}
            title={t('search.chart')}
            onPick={(b) => setBook(b)}
          />
        </div>
      )}
      {page && page.total === 0 && !loading && <p className="muted search-empty">{t('search.none')}</p>}
      <VirtualList
        count={page?.hits.length ?? 0}
        rowHeight={hitsTarget ? 112 : 66}
        resetKey={run}
        onNearEnd={loadMore}
        render={(i) => {
          const h = page!.hits[i]!;
          const inTarget = hitsTarget ? altVerses.get(h.canonId) : undefined;
          return (
            <div className="search-hit-row">
              <button
                type="button"
                className="search-hit"
                onClick={() => go(h)}
                onContextMenu={(e) => {
                  e.preventDefault();
                  void openContextMenu(hitTarget(h), { x: e.clientX, y: e.clientY });
                }}
                onKeyDown={(e) => {
                  if (!isContextMenuKey(e)) return;
                  e.preventDefault();
                  void openContextMenu(hitTarget(h), { ...anchorPoint(e.currentTarget), keyboard: true });
                }}
              >
                <span className="ref">{refText(h.canonId)}</span>
                <span className="txt" lang={textLang}>
                  <Marked segs={h.segs} />
                </span>
                {hitsTarget && (
                  <span className="alt" lang={hitsTarget.lang}>
                    {inTarget === undefined ? '…' : (inTarget ?? t('lookup.missing', { edition: versionLabel(hitsTarget) }))}
                  </span>
                )}
              </button>
              {hitsTarget && <OpenInButton edition={hitsTarget} passage={h} group={group} />}
            </div>
          );
        }}
      />
      </>
      )}
      <p className="muted gram-attr">{t('grammar.attribution')}</p>
    </div>
  );
}
