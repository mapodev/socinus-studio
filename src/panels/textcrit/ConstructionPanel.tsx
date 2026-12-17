/**
 * Construction finder (FEATURES N03): preset, explainable grammar queries over the Greek NT
 * (Granville Sharp, Colwell, θεός with/without article, ὁ ὤν, ἐγώ εἰμι, προσκυνέω objects). Each
 * preset shows its rule and caveats, the hits with jump-to-verse, lets the user exclude false hits
 * and exports the list as PDF (document template) or Markdown.
 */
import './texts';
import './textcrit.css';
import './marks.css';
import { useEffect, useEffectEvent, useMemo, useState } from 'react';
import { FileDown, FileText, Printer, RotateCcw, Waypoints, X } from 'lucide-react';
import { api, inTauri, userApi } from '../../ipc/api';
import { textcritApi, type ConstructionHit, type ConstructionPreset, type ConstructionResult, type TextBasis } from '../../ipc/textcrit';
import { useSettings } from '../../app/store';
import { useT } from '../../app/i18n';
import { errorText } from '../../app/userData';
import { pdfOptions } from '../../app/docExport';
import { PanelHeader, usePanelGroup } from '../PanelHeader';
import type { PanelProps } from '../registry';
import { readingLabel } from '../plans/plans';
import { PRESETS, presetInfo } from './presets';
import { exportBlocks, exportMarkdown, exportTitle, groupText, hitKey, labelText, witnessClassName, type ExportInput } from './model';
import { Attribution, NT_BOOKS, ntBookName, openVerse } from './shared';
import { FIND_ROOT } from '../../app/find/registry';

/** Hits rendered at once; the rest follow with "more". */
const PAGE = 300;

function HitRow({
  hit,
  result,
  excluded,
  onToggle,
  onOpen,
}: {
  hit: ConstructionHit;
  result: ConstructionResult;
  excluded: boolean;
  onToggle: () => void;
  onOpen: () => void;
}) {
  const t = useT();
  const lang = useSettings((s) => s.uiLang);
  const label = labelText(hit.label, result.lemmas, t);
  return (
    <li className={`tc-hit${excluded ? ' excluded' : ''}`}>
      <button type="button" className="tc-ref" onClick={onOpen}>
        {readingLabel([hit.canonId, hit.canonId], lang)}
      </button>
      <span className="tc-hit-greek" lang="grc">
        {hit.words.map((w) => (
          <span key={w.id}>
            <span className={`${w.role ? `tc-role tc-role-${w.role}` : ''} ${witnessClassName(w.witness, true)}`.trim() || undefined} title={w.role ? `${w.role}${w.morph ? ` · ${w.morph}` : ''}` : undefined}>
              {w.surface.replace(/¶/g, '')}
            </span>{' '}
          </span>
        ))}
      </span>
      <span className="tc-hit-tags">
        <span className="tc-tag">{groupText(hit.group, t)}</span>
        {label && <span className="tc-tag">{label}</span>}
        {hit.witness.map((c) => (
          <span key={c} className={`tc-tag ${witnessClassName(c, true)}`} title={t('tc.witnessOfHit', { classes: t(`tc.class.${c}`) })}>
            {t(`tc.class.${c}`)}
          </span>
        ))}
        {hit.approx && (
          <span className="tc-tag" title={t('tc.approx')}>
            ≈ TR
          </span>
        )}
      </span>
      <button type="button" className="icon-btn tc-hit-x" onClick={onToggle} aria-label={excluded ? t('tc.include') : t('tc.exclude')} title={excluded ? t('tc.include') : t('tc.exclude')}>
        {excluded ? <RotateCcw size={14} /> : <X size={14} />}
      </button>
    </li>
  );
}

export function ConstructionPanel(props: PanelProps) {
  const t = useT();
  const lang = useSettings((s) => s.uiLang);
  const [group] = usePanelGroup(props);
  const p = props.params;
  const presetId = (PRESETS.some((x) => x.id === p.preset) ? p.preset : 'sharp') as ConstructionPreset;
  const preset = presetInfo(presetId);
  const basis = (p.basis === 'tr' ? 'tr' : 'na') as TextBasis;
  const book = typeof p.book === 'number' ? p.book : null;
  const broad = p.broad === true && preset.broadOption === true;
  const setParams = (patch: Record<string, unknown>) => props.api.updateParameters({ ...props.params, ...patch });

  const [result, setResult] = useState<ConstructionResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [excluded, setExcluded] = useState<Set<string>>(new Set());
  const [showExcluded, setShowExcluded] = useState(false);
  const [groupFilter, setGroupFilter] = useState<string | null>(null);
  const [labelFilter, setLabelFilter] = useState<string | null>(null);
  const [limit, setLimit] = useState(PAGE);

  // Formats an error in the current UI language; a language switch must not re-run the load.
  const errorOf = useEffectEvent((e: unknown) => errorText(e, t));
  useEffect(() => {
    if (!inTauri()) return;
    let live = true;
    setBusy(true);
    setError(null);
    setGroupFilter(null);
    setLabelFilter(null);
    setExcluded(new Set());
    setLimit(PAGE);
    textcritApi
      .constructionRun(presetId, basis, { broad }, book)
      .then((r) => live && setResult(r))
      .catch((e) => live && setError(errorOf(e)))
      .finally(() => live && setBusy(false));
    return () => {
      live = false;
    };
  }, [presetId, basis, book, broad]);

  const visible = useMemo(
    () =>
      (result?.hits ?? []).filter(
        (h) =>
          (groupFilter == null || h.group === groupFilter) &&
          (labelFilter == null || h.label === labelFilter) &&
          (showExcluded || !excluded.has(hitKey(h))),
      ),
    [result, groupFilter, labelFilter, excluded, showExcluded],
  );
  const labels = useMemo(() => Object.entries(result?.labels ?? {}).sort((a, b) => b[1] - a[1]), [result]);

  const toggle = (h: ConstructionHit) =>
    setExcluded((s) => {
      const next = new Set(s);
      const k = hitKey(h);
      if (next.has(k)) next.delete(k);
      else next.add(k);
      return next;
    });

  const exportInput = (): ExportInput | null => {
    if (!result) return null;
    const filtered = { ...result, hits: result.hits.filter((h) => (groupFilter == null || h.group === groupFilter) && (labelFilter == null || h.label === labelFilter)) };
    return { preset, basis, scope: book ? ntBookName(book, lang) : t('tc.scopeAll'), result: filtered, excluded, lang, t };
  };
  const doExport = async (kind: 'pdf' | 'print' | 'md') => {
    const input = exportInput();
    if (!input) return;
    setStatus(null);
    try {
      const title = exportTitle(input);
      if (kind === 'md') {
        const path = await userApi.saveMarkdown(title, exportMarkdown(input));
        if (path) setStatus(t('tc.exported', { path }));
        return;
      }
      const data = { title, passages: [], versions: [], blocks: exportBlocks(input) };
      if (kind === 'print') {
        await api.pdfOpen('document', data, pdfOptions(lang));
        return;
      }
      const target = await api.pickSaveTarget('pdf', `${title.replace(/[^\p{L}\p{N} -]/gu, '_').slice(0, 80)}.pdf`);
      if (!target) return;
      const saved = await api.pdfSave('document', data, pdfOptions(lang), target.ticket);
      setStatus(t('tc.exported', { path: saved.path }));
    } catch (e) {
      setStatus(errorText(e, t));
    }
  };

  return (
    <div className="panel tc-panel">
      <PanelHeader props={props}>
        <Waypoints size={15} aria-hidden />
        <span className="panel-title">{t('panel.constructions')}</span>
      </PanelHeader>
      <div className="tc-scroll" {...FIND_ROOT}>
        <div className="tc-page">
          <div className="tc-controls">
            <label className="tc-field">
              <span>{t('tc.preset')}</span>
              <select className="tc-select" value={presetId} onChange={(e) => setParams({ preset: e.target.value })}>
                {PRESETS.map((x) => (
                  <option key={x.id} value={x.id}>
                    {x.title[lang]}
                  </option>
                ))}
              </select>
            </label>
            <div className="tc-field">
              <span>{t('tc.basis')}</span>
              <div className="tc-segmented" role="group">
                {(['na', 'tr'] as const).map((b) => (
                  <button key={b} type="button" className={basis === b ? 'active' : ''} aria-pressed={basis === b} onClick={() => setParams({ basis: b })}>
                    {t(`tc.basis.${b}`)}
                  </button>
                ))}
              </div>
            </div>
            <label className="tc-field">
              <span>{t('tc.scope')}</span>
              <select className="tc-select" value={book ?? ''} onChange={(e) => setParams({ book: e.target.value ? Number(e.target.value) : null })}>
                <option value="">{t('tc.scopeAll')}</option>
                {NT_BOOKS.map((b) => (
                  <option key={b} value={b}>
                    {ntBookName(b, lang)}
                  </option>
                ))}
              </select>
            </label>
            {preset.broadOption && (
              <label className="tc-check">
                <input type="checkbox" checked={broad} onChange={(e) => setParams({ broad: e.target.checked })} />
                {t('tc.broad')}
              </label>
            )}
          </div>

          <section className="tc-explain">
            <h3>{t('tc.rule')}</h3>
            <p>{preset.rule[lang]}</p>
            <details>
              <summary>{t('tc.caveats')}</summary>
              <p>{preset.caveats[lang]}</p>
              <p className="muted small">{t('tc.gaps')}</p>
            </details>
            <p className="tc-examples">
              <span className="muted small">{t('tc.examples')}:</span>
              {preset.examples.map((r) => (
                <button key={r[0]} type="button" className="tc-ref" onClick={() => openVerse(r[0], group)}>
                  {readingLabel(r, lang)}
                </button>
              ))}
            </p>
          </section>

          {error && <p className="error">{error}</p>}
          {busy && !result && <p className="muted">{t('tc.loading')}</p>}
          {result && (
            <section className={`tc-results${busy ? ' busy' : ''}`}>
              <div className="tc-results-head">
                <strong>{t('tc.hitsOf', { shown: visible.length, total: result.total })}</strong>
                {excluded.size > 0 && (
                  <>
                    <span className="muted small">{t('tc.excludedN', { n: excluded.size })}</span>
                    <label className="tc-check">
                      <input type="checkbox" checked={showExcluded} onChange={(e) => setShowExcluded(e.target.checked)} />
                      {t('tc.showExcluded')}
                    </label>
                    <button type="button" className="tc-link" onClick={() => setExcluded(new Set())}>
                      {t('tc.resetExcluded')}
                    </button>
                  </>
                )}
                <span className="tc-grow" />
                <button type="button" className="icon-btn" onClick={() => void doExport('pdf')} title={t('tc.exportPdf')} aria-label={t('tc.exportPdf')}>
                  <FileDown size={16} />
                </button>
                <button type="button" className="icon-btn" onClick={() => void doExport('print')} title={t('tc.exportPrint')} aria-label={t('tc.exportPrint')}>
                  <Printer size={16} />
                </button>
                <button type="button" className="icon-btn" onClick={() => void doExport('md')} title={t('tc.exportMd')} aria-label={t('tc.exportMd')}>
                  <FileText size={16} />
                </button>
              </div>
              {status && <p className="muted small">{status}</p>}
              {result.truncated && <p className="muted small">{t('tc.truncated', { n: result.hits.length })}</p>}
              <div className="tc-chips" role="group">
                <button type="button" className={groupFilter == null ? 'active' : ''} onClick={() => setGroupFilter(null)}>
                  {t('tc.allGroups')}
                </button>
                {Object.entries(result.groups).map(([g, n]) => (
                  <button key={g} type="button" className={groupFilter === g ? 'active' : ''} onClick={() => setGroupFilter(groupFilter === g ? null : g)}>
                    {groupText(g, t)} <span className="tc-n">{n}</span>
                  </button>
                ))}
              </div>
              {labels.length > 1 && (
                <label className="tc-field tc-label-filter">
                  <span>{presetId === 'theos' ? t('tc.referent') : presetId === 'proskyneo' ? t('tc.object') : presetId === 'sharp' ? t('tc.pair') : t('tc.predicate')}</span>
                  <select className="tc-select" value={labelFilter ?? ''} onChange={(e) => setLabelFilter(e.target.value || null)}>
                    <option value="">{t('tc.allLabels')}</option>
                    {labels.map(([l, n]) => (
                      <option key={l} value={l}>
                        {labelText(l, result.lemmas, t)} ({n})
                      </option>
                    ))}
                  </select>
                </label>
              )}
              <ul className="tc-hits">
                {visible.slice(0, limit).map((h) => (
                  <HitRow key={hitKey(h)} hit={h} result={result} excluded={excluded.has(hitKey(h))} onToggle={() => toggle(h)} onOpen={() => openVerse(h.canonId, group)} />
                ))}
              </ul>
              {visible.length > limit && (
                <button type="button" className="tc-link tc-more" onClick={() => setLimit((l) => l + PAGE)}>
                  {t('tc.hitsOf', { shown: limit, total: visible.length })} …
                </button>
              )}
            </section>
          )}
          <Attribution />
        </div>
      </div>
    </div>
  );
}
