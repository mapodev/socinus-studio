/**
 * Highlights overview (V030-PLAN F2; MyBible highlight categories, Logos Notes tool): all
 * highlights in canon order under book / work headings, filtered by colour chips (with the user's
 * colour names and counts), style and scope. Several rows can be selected and recoloured or deleted
 * as one undoable action; double-click or Enter opens the passage, the arrow keys move between rows
 * (Shift extends the selection). Previews resolve through `userApi.resolveQuotes` (free and
 * protected anchors in separate calls, protected ones count against the read throttle; never
 * stored); the Markdown export holds references and colour names only.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Check, Download, Highlighter, Palette, Trash2, Underline, X } from 'lucide-react';
import { api, inTauri, MARK_COLORS, parseGuardError, userApi, type Anchor, type MarkColor, type MarkStyle, type ResolvedQuote } from '../../ipc/api';
import { HIGHLIGHT_LABEL_MAX, HIGHLIGHTS_MAX_IDS, HIGHLIGHTS_PAGE, highlightsApi, type HighlightFilter, type HighlightRow } from '../../ipc/highlights';
import { useLinks, useSettings } from '../../app/store';
import { useT } from '../../app/i18n';
import { LIST_DELAY_MS, anchorPassage, errorText, useUserData } from '../../app/userData';
import { usePanelVisible } from '../usePanelVisible';
import { openPanel, openWork } from '../../app/workspaceApi';
import { recordInfo } from '../../app/undo';
import { MeasuredList, type MeasuredListHandle } from '../../app/virtual/MeasuredList';
import { PanelHeader, usePanelGroup } from '../PanelHeader';
import type { PanelProps } from '../registry';
import {
  anchorKey,
  bookLabel,
  clickSelect,
  colorName,
  groupRows,
  headCount,
  isProtectedAnchor,
  nextItem,
  rowRef,
  scopeFilter,
  staleScope,
  type ColorNames,
  type Scope,
} from './model';
import { useColorNames } from './labels';
import { collectTexts, EXPORT_FORMATS, exportContent, type ExportFormat } from './exportFormats';
import { useHighlightPages } from './pages';
import './texts';
import '../reader/marks.css';
import './highlights.css';

/** Anchors per `resolveQuotes` call (the command accepts at most 50). */
const RESOLVE_BATCH = 50;
/** Most pages the export collects (10,000 highlights). */
const EXPORT_PAGES = 20;

export function HighlightsPanel(props: PanelProps) {
  const t = useT();
  const uiLang = useSettings((s) => s.uiLang);
  const defaultVersion = useSettings((s) => s.defaultVersion);
  const [group] = usePanelGroup(props);
  const names = useColorNames();
  const [colors, setColors] = useState<MarkColor[]>([]);
  const [style, setStyle] = useState<MarkStyle | ''>('');
  const [scope, setScope] = useState<Scope>('all');
  const [naming, setNaming] = useState(false);
  const [message, setMessage] = useState<{ text: string; error?: boolean } | null>(null);

  const base: HighlightFilter = useMemo(() => ({ ...scopeFilter(scope), style: style || null }), [scope, style]);
  const filter: HighlightFilter = useMemo(() => ({ ...base, colors }), [base, colors]);
  const filterKey = JSON.stringify(filter);
  // Chips and scope menu count all colours; the list headings count the chosen colours.
  const baseKey = JSON.stringify(base);
  // in a hidden dock tab, marking verses in the reader only marks the lists stale
  const visible = usePanelVisible(props.api);
  const listOpts = { delayMs: LIST_DELAY_MS, visible };
  const counts = useUserData(
    () => (inTauri() ? highlightsApi.counts(base).then((data) => ({ ...data, key: baseKey })) : Promise.reject(new Error('no user data'))),
    ['highlights'],
    [baseKey],
    listOpts,
  );
  const colorCounts = useUserData(
    () => (inTauri() && colors.length > 0 ? highlightsApi.counts(filter) : Promise.resolve(null)),
    ['highlights'],
    [filterKey],
    listOpts,
  );
  const headCounts = colors.length > 0 ? (colorCounts.data ?? undefined) : counts.data;

  // A book or work scope whose last highlight is gone falls back to "all" (with a style filter
  // the scope menu lists only matching books, so the scope is kept there).
  // Only counts loaded for the current scope and style decide (not the previous filter's).
  const freshCounts = !counts.loading && counts.data?.key === baseKey ? counts.data : undefined;
  useEffect(() => {
    if (!style && freshCounts && staleScope(scope, freshCounts)) setScope('all');
  }, [freshCounts, scope, style]);

  const { rows, total, error: loadError, loadMore } = useHighlightPages(filter, inTauri(), visible);
  const list = useMemo(() => groupRows(rows, uiLang), [rows, uiLang]);
  const ids = useMemo(() => rows.map((r) => r.id), [rows]);

  // Selection (ids of loaded rows only).
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const anchorId = useRef<number | null>(null);
  useEffect(() => {
    setSelected((s) => {
      const present = new Set(ids);
      const kept = [...s].filter((id) => present.has(id));
      return kept.length === s.size ? s : new Set(kept);
    });
  }, [ids]);
  const select = (id: number, shift: boolean) => {
    setSelected((s) => clickSelect(s, ids, id, anchorId.current, shift));
    if (!shift) anchorId.current = id;
  };

  // Keyboard: the arrow keys move the focus between rows (Shift extends the selection); the
  // focused row is remembered, so it gets the focus back when it is rendered again after scrolling.
  const listHandle = useRef<MeasuredListHandle>(null);
  const [focusId, setFocusId] = useState<number | null>(null);
  const move = (from: number, dir: 1 | -1, shift: boolean) => {
    const to = nextItem(list, from, dir);
    if (to == null) return;
    const cur = list[from];
    const target = list[to];
    if (target?.kind !== 'item') return;
    if (shift) {
      if (anchorId.current == null && cur?.kind === 'item') anchorId.current = cur.row.id;
      setSelected((s) => clickSelect(s, ids, target.row.id, anchorId.current, true));
    } else {
      anchorId.current = target.row.id;
    }
    setFocusId(target.row.id);
    listHandle.current?.scrollToIndex(to);
  };

  // Previews of the rendered rows, keyed by anchor: free and protected anchors are resolved in
  // separate calls (at most 50 each). Results are kept while scrolling; after a read pause the
  // protected rows show their reference only, and the notice appears once.
  const [previews, setPreviews] = useState<Record<string, ResolvedQuote>>({});
  const requested = useRef(new Set<string>());
  const previewGen = useRef(0);
  const [paused, setPaused] = useState(false);
  const pauseNoticed = useRef(false);
  const [range, setRange] = useState<[number, number]>([0, 0]);
  const onRange = useCallback((first: number, last: number) => setRange((r) => (r[0] === first && r[1] === last ? r : [first, last])), []);
  useEffect(() => {
    previewGen.current += 1;
    requested.current = new Set();
    setPreviews({});
    setPaused(false);
    pauseNoticed.current = false;
  }, [defaultVersion]);
  useEffect(() => {
    if (!inTauri()) return;
    const free: Anchor[] = [];
    const guarded: Anchor[] = [];
    const seen = new Set<string>();
    for (const r of list.slice(range[0], range[1])) {
      if (r.kind !== 'item') continue;
      const a = r.row.anchor;
      // A work whose content is not loaded has no text to show: no request, no throttle.
      if (a.type === 'work' && !r.row.place) continue;
      const key = anchorKey(a);
      if (requested.current.has(key) || seen.has(key)) continue;
      seen.add(key);
      const into = isProtectedAnchor(a) ? guarded : free;
      if (into === guarded && paused) continue;
      if (into.length < RESOLVE_BATCH) into.push(a);
    }
    if (free.length + guarded.length === 0) return;
    const timer = window.setTimeout(() => {
      const gen = previewGen.current;
      for (const batch of [free, guarded]) {
        if (batch.length === 0) continue;
        const keys = batch.map(anchorKey);
        for (const k of keys) requested.current.add(k);
        userApi.resolveQuotes(batch, defaultVersion).then(
          (qs) => {
            if (previewGen.current !== gen) return;
            setPreviews((prev) => {
              const next = { ...prev };
              keys.forEach((k, i) => {
                const q = qs[i];
                if (q) next[k] = q;
              });
              return next;
            });
          },
          (e: unknown) => {
            if (previewGen.current !== gen) return;
            // Asked again when the rows are rendered next time.
            for (const k of keys) requested.current.delete(k);
            if (parseGuardError(e)) {
              if (!pauseNoticed.current) setMessage({ text: errorText(e, t), error: true });
              pauseNoticed.current = true;
              setPaused(true);
            } else {
              setMessage({ text: errorText(e, t), error: true });
            }
          },
        );
      }
    }, 60);
    return () => window.clearTimeout(timer);
  }, [list, range, defaultVersion, paused, t]);

  const run = async (job: () => Promise<string | null>) => {
    try {
      const text = await job();
      setMessage(text ? { text } : null);
    } catch (e) {
      setMessage({ text: errorText(e, t), error: true });
    }
  };

  const chosen = [...selected];
  const tooMany = chosen.length > HIGHLIGHTS_MAX_IDS;
  const recolor = (color: MarkColor | null, st: MarkStyle | null) =>
    run(async () => {
      await highlightsApi.recolor(chosen, color, st);
      return null;
    });
  const remove = () =>
    run(async () => {
      const n = await highlightsApi.remove(chosen);
      setSelected(new Set());
      return t('highlights.deleted', { n });
    });

  const open = (row: HighlightRow) => {
    const a = row.anchor;
    if (a.type === 'bible') {
      useLinks.getState().setPassage(group ?? 'A', anchorPassage(a));
      openPanel('reader', a.version ? { version: a.version } : {}, { reuse: true });
    } else if (row.place) {
      openWork(row.place.workId, a.blockId);
    } else {
      setMessage({ text: t('highlights.workMissing'), error: true });
    }
  };

  const [exporting, setExporting] = useState(false);
  const [exportFormat, setExportFormat] = useState<ExportFormat>('md');
  const [withText, setWithText] = useState(false);
  const exportList = () =>
    run(async () => {
      const format = exportFormat;
      const title = t('highlights.exportTitle');
      const target = await api.pickSaveTarget(format, `${title}.${format}`);
      if (!target) return null;
      const all: HighlightRow[] = [];
      let found = 0;
      for (let p = 0; p < EXPORT_PAGES; p++) {
        const page = await highlightsApi.list(filter, all.length, HIGHLIGHTS_PAGE);
        found = page.total;
        all.push(...page.items);
        if (all.length >= page.total || page.items.length === 0) break;
      }
      // Texts only through the export guard (`exportQuotes`); protected ones it holds back stay references.
      const texts = withText ? await collectTexts(all, defaultVersion, { exportQuotes: (a, v) => userApi.exportQuotes(a, v) }) : undefined;
      const path = await api.saveTextFile(target.ticket, format, exportContent(format, all, names, uiLang, t, texts));
      recordInfo('undo.highlights.export', { n: all.length });
      setExporting(false);
      const parts = [all.length < found ? t('highlights.exportedPart', { n: all.length, total: found }) : t('highlights.exportedTo', { path })];
      if (texts && texts.withheld > 0) parts.push(t('highlights.textsWithheld', { n: texts.withheld }));
      return parts.join(' ');
    });

  const toggleColor = (c: MarkColor) => setColors((cs) => (cs.includes(c) ? cs.filter((x) => x !== c) : MARK_COLORS.filter((x) => x === c || cs.includes(x))));
  const countOf = (c: MarkColor) => counts.data?.colors.find((x) => x.color === c)?.count ?? 0;
  const unavailable = loadError ?? (counts.error && inTauri() ? counts.error : null);
  // With a style filter a scope can point to a book / work without matching highlights.
  const missingScope = freshCounts && style && staleScope(scope, freshCounts) ? scope : null;

  const itemKey = useCallback(
    (i: number) => {
      const r = list[i]!;
      return r.kind === 'head' ? r.key : r.row.id;
    },
    [list],
  );

  return (
    <div className="panel hl-panel">
      <PanelHeader props={props}>
        <Highlighter size={15} aria-hidden />
        <span className="panel-title">{t('panel.highlights')}</span>
        {total != null && <span className="muted hl-small">{t('highlights.total', { n: total })}</span>}
        <span className="hl-grow" />
        <button type="button" className="hl-tool" onClick={() => setNaming(!naming)} aria-pressed={naming}>
          <Palette size={14} aria-hidden /> {t('highlights.name')}
        </button>
        <button type="button" className="hl-tool" onClick={() => setExporting(!exporting)} aria-pressed={exporting} aria-expanded={exporting} disabled={!total}>
          <Download size={14} aria-hidden /> {t('highlights.export')}
        </button>
      </PanelHeader>

      {exporting && (
        <div className="hl-export" role="group" aria-label={t('highlights.export')}>
          <label>
            {t('highlights.exportFormat')}{' '}
            <select value={exportFormat} onChange={(e) => setExportFormat(e.target.value as ExportFormat)}>
              {EXPORT_FORMATS.map((f) => (
                <option key={f} value={f}>
                  {t(`highlights.format.${f}`)}
                </option>
              ))}
            </select>
          </label>
          <label title={t('highlights.withTextHint')}>
            <input type="checkbox" checked={withText} onChange={(e) => setWithText(e.target.checked)} /> {t('highlights.withText')}
          </label>
          <button type="button" className="hl-tool primary" onClick={() => void exportList()}>
            {t('highlights.exportSave')}
          </button>
          <button type="button" className="hl-tool" onClick={() => setExporting(false)} aria-label={t('highlights.exportCancel')} title={t('highlights.exportCancel')}>
            <X size={14} aria-hidden />
          </button>
        </div>
      )}

      {naming && <ColorNamesEditor names={names} onDone={() => setNaming(false)} onError={(text) => setMessage({ text, error: true })} />}

      <div className="hl-filters">
        <div className="hl-chips" role="group" aria-label={t('highlights.nameTitle')}>
          {MARK_COLORS.map((c) => (
            <button
              key={c}
              type="button"
              className={`hl-chip${colors.includes(c) ? ' on' : ''}`}
              aria-pressed={colors.includes(c)}
              aria-label={t('highlights.filterColor', { color: colorName(t, c, names) })}
              title={t('highlights.filterColor', { color: colorName(t, c, names) })}
              onClick={() => toggleColor(c)}
            >
              <span className={`hl-dot hl-c-${c}`} aria-hidden />
              <span className="hl-chip-name">{names[c] ?? t(`highlights.color.${c}`)}</span>
              <span className="hl-chip-count">{countOf(c)}</span>
            </button>
          ))}
        </div>
        <div className="hl-selects">
          <select value={style} aria-label={t('highlights.style')} onChange={(e) => setStyle(e.target.value as MarkStyle | '')}>
            <option value="">{t('highlights.style.all')}</option>
            <option value="fill">{t('highlights.style.fill')}</option>
            <option value="underline">{t('highlights.style.underline')}</option>
          </select>
          <select value={scope} aria-label={t('highlights.scope')} onChange={(e) => setScope(e.target.value)}>
            <option value="all">{t('highlights.scope.all')}</option>
            <option value="bible">{t('highlights.scope.bible')}</option>
            <option value="ot">{t('highlights.scope.ot')}</option>
            <option value="nt">{t('highlights.scope.nt')}</option>
            {(counts.data?.books.length ?? 0) > 0 && (
              <optgroup label={t('highlights.scope.books')}>
                {counts.data!.books.map((b) => (
                  <option key={b.book} value={`book:${b.book}`}>
                    {bookLabel(b.book, uiLang)} ({b.count})
                  </option>
                ))}
              </optgroup>
            )}
            <option value="works">{t('highlights.scope.works')}</option>
            {(counts.data?.works.length ?? 0) > 0 && (
              <optgroup label={t('highlights.scope.workList')}>
                {counts.data!.works.map((w) => (
                  <option key={`${w.lang}:${w.workSlug}`} value={`work:${w.lang}:${w.workSlug}`}>
                    {w.title ?? w.workSlug} · {w.lang} ({w.count})
                  </option>
                ))}
              </optgroup>
            )}
            {missingScope && (
              <option value={missingScope}>
                {missingScope.startsWith('book:') ? bookLabel(Number(missingScope.slice(5)), uiLang) : missingScope.split(':').slice(2).join(':')} (0)
              </option>
            )}
          </select>
        </div>
      </div>

      {selected.size > 0 && (
        <div className="hl-selbar" role="toolbar" aria-label={t('highlights.selected', { n: selected.size })}>
          <span className="hl-selcount">{t('highlights.selected', { n: selected.size })}</span>
          {MARK_COLORS.map((c) => (
            <button
              key={c}
              type="button"
              className={`rd-swatch sw-${c}`}
              disabled={tooMany}
              title={t('highlights.recolor', { color: colorName(t, c, names) })}
              aria-label={t('highlights.recolor', { color: colorName(t, c, names) })}
              onClick={() => void recolor(c, null)}
            />
          ))}
          <button type="button" className="hl-icon" disabled={tooMany} title={t('highlights.toFill')} aria-label={t('highlights.toFill')} onClick={() => void recolor(null, 'fill')}>
            <Highlighter size={15} />
          </button>
          <button type="button" className="hl-icon" disabled={tooMany} title={t('highlights.toUnderline')} aria-label={t('highlights.toUnderline')} onClick={() => void recolor(null, 'underline')}>
            <Underline size={15} />
          </button>
          <span className="hl-grow" />
          <button type="button" className="hl-danger" disabled={tooMany} onClick={() => void remove()}>
            <Trash2 size={14} aria-hidden /> {t('highlights.delete')}
          </button>
          <button type="button" className="hl-icon" title={t('highlights.selectNone')} aria-label={t('highlights.selectNone')} onClick={() => setSelected(new Set())}>
            <X size={15} />
          </button>
        </div>
      )}
      {tooMany && (
        <p className="hl-message error" role="status">
          {t('highlights.tooMany', { max: HIGHLIGHTS_MAX_IDS })}
        </p>
      )}
      {selected.size === 0 && rows.length > 0 && (
        <div className="hl-hintbar">
          <button type="button" className="hl-link" onClick={() => setSelected(new Set(ids.slice(0, HIGHLIGHTS_MAX_IDS)))}>
            {t('highlights.selectAll')}
          </button>
          <span className="muted hl-small">{t('highlights.openHint')}</span>
        </div>
      )}

      {message && (
        <p className={`hl-message${message.error ? ' error' : ''}`} role="status">
          {message.text}
        </p>
      )}
      {unavailable ? <p className="error hl-empty">{errorText(unavailable, t) || t('highlights.unavailable')}</p> : null}
      {!unavailable && total === 0 && <p className="muted hl-empty">{(counts.data?.bible ?? 0) + (counts.data?.work ?? 0) === 0 && colors.length === 0 && scope === 'all' && !style ? t('highlights.empty') : t('highlights.noMatch')}</p>}

      <MeasuredList
        className="hl-list"
        findRoot
        scroll="self"
        count={list.length}
        estimate={58}
        resetKey={filterKey}
        handle={listHandle}
        itemKey={itemKey}
        onRange={onRange}
        onNearEnd={loadMore}
        findText={(i) => {
          const r = list[i]!;
          if (r.kind === 'head') return r.label;
          const q = previews[anchorKey(r.row.anchor)];
          return `${rowRef(r.row, uiLang)} ${q && !q.error ? q.parts.map((p) => p.text).join(' ').slice(0, 200) : ''}`;
        }}
        render={(i) => {
          const r = list[i]!;
          if (r.kind === 'head') {
            return (
              <h3 className="hl-head">
                {r.label} <span className="hl-head-count">{headCount(r.key, headCounts) ?? r.count}</span>
              </h3>
            );
          }
          return (
            <Row
              row={r.row}
              index={i}
              names={names}
              preview={previews[anchorKey(r.row.anchor)]}
              selected={selected.has(r.row.id)}
              focus={focusId === r.row.id}
              onSelect={select}
              onOpen={open}
              onMove={move}
              onFocusRow={setFocusId}
            />
          );
        }}
      />
    </div>
  );
}

function Row({
  row,
  index,
  names,
  preview,
  selected,
  focus,
  onSelect,
  onOpen,
  onMove,
  onFocusRow,
}: {
  row: HighlightRow;
  index: number;
  names: ColorNames;
  preview: ResolvedQuote | undefined;
  selected: boolean;
  /** The row had the keyboard focus: take it back when rendered again. */
  focus: boolean;
  onSelect: (id: number, shift: boolean) => void;
  onOpen: (row: HighlightRow) => void;
  onMove: (index: number, dir: 1 | -1, shift: boolean) => void;
  onFocusRow: (id: number | null) => void;
}) {
  const t = useT();
  const uiLang = useSettings((s) => s.uiLang);
  const button = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const el = button.current;
    if (!focus || !el || document.activeElement === el) return;
    // Only when the focus is still in the list (or was lost with the unmounted row).
    const active = document.activeElement;
    if (!active || active === document.body || el.closest('.hl-list')?.contains(active)) el.focus({ preventScroll: true });
  }, [focus]);
  const ref = rowRef(row, uiLang);
  const openable = row.anchor.type === 'bible' || row.place != null;
  const text = preview && !preview.error ? preview.parts.map((p) => p.text).join(' ').slice(0, 200) : '';
  return (
    <div className={`hl-row${selected ? ' selected' : ''}`}>
      <input type="checkbox" className="hl-check" tabIndex={-1} checked={selected} aria-label={t('highlights.select', { ref })} onChange={() => onSelect(row.id, false)} />
      <span className={`hl-mark ${row.style === 'underline' ? 'ul' : 'fill'} hl-c-${row.color}`} title={colorName(t, row.color, names)} aria-hidden />
      <button
        ref={button}
        type="button"
        className={`hl-main${openable ? '' : ' missing'}`}
        aria-pressed={selected}
        title={openable ? t('highlights.openHint') : t('highlights.workMissing')}
        onClick={(e) => onSelect(row.id, e.shiftKey)}
        onDoubleClick={() => onOpen(row)}
        onFocus={() => onFocusRow(row.id)}
        onBlur={(e) => {
          const next = e.relatedTarget;
          if (next instanceof Element) {
            if (!next.closest('.hl-list')) onFocusRow(null);
            return;
          }
          // Focus went nowhere: a row scrolled out of the list keeps its claim (it is no longer
          // in the document); a row still shown lost the focus for real.
          const el = e.currentTarget;
          window.requestAnimationFrame(() => {
            if (el.isConnected) onFocusRow(null);
          });
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            onOpen(row);
          } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
            e.preventDefault();
            onMove(index, e.key === 'ArrowDown' ? 1 : -1, e.shiftKey);
          }
        }}
      >
        <span className="hl-ref">{ref}</span>
        <span className="hl-color-name">{colorName(t, row.color, names)}</span>
        {text && <span className={`hl-text${preview?.protected ? ' protected' : ''}`}>{text}</span>}
      </button>
    </div>
  );
}


/** "Name colours…": one field per colour, saved when leaving the field or with Enter. */
function ColorNamesEditor({ names, onDone, onError }: { names: ColorNames; onDone: () => void; onError: (text: string) => void }) {
  const t = useT();
  return (
    <div className="hl-naming" role="group" aria-label={t('highlights.nameTitle')}>
      {MARK_COLORS.map((c) => (
        <NameField key={c} color={c} name={names[c] ?? ''} onError={onError} />
      ))}
      <button type="button" className="hl-tool" onClick={onDone}>
        <Check size={14} aria-hidden /> {t('highlights.nameDone')}
      </button>
    </div>
  );
}

function NameField({ color, name, onError }: { color: MarkColor; name: string; onError: (text: string) => void }) {
  const t = useT();
  const [value, setValue] = useState(name);
  useEffect(() => setValue(name), [name]);
  const save = () => {
    if (value.trim() === name) return;
    highlightsApi.setLabel(color, value.trim()).catch((e: unknown) => onError(errorText(e, t)));
  };
  // Closing the editor ("Done") unmounts the field without a blur: keep what was typed.
  const pending = useRef({ value, name });
  pending.current = { value, name };
  useEffect(
    () => () => {
      const p = pending.current;
      if (p.value.trim() !== p.name) highlightsApi.setLabel(color, p.value.trim()).catch(() => undefined);
    },
    [color],
  );
  return (
    <label className="hl-name">
      <span className={`hl-dot hl-c-${color}`} aria-hidden />
      <span className="hl-name-color">{t(`highlights.color.${color}`)}</span>
      <input
        value={value}
        maxLength={HIGHLIGHT_LABEL_MAX}
        placeholder={t('highlights.namePlaceholder')}
        onChange={(e) => setValue(e.target.value)}
        onBlur={save}
        onKeyDown={(e) => {
          if (e.key === 'Enter') save();
        }}
      />
    </label>
  );
}
