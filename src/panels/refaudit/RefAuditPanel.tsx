/**
 * Reference auditor (FEATURES N29) and scripture index generator (N30). Open or drop a manuscript
 * (DOCX, ODT, Markdown, TeX, text, PDF) or paste text: the Rust core (`src-tauri/src/audit`) finds
 * every Bible reference – German, English, Polish and 16th–17th-century Latin forms – and flags
 * what does not exist, needs another versification, is ambiguous or breaks the document's format.
 * Each hit jumps to the passage; the corrected list and the scripture index are saved as files.
 * The file is read locally; nothing is uploaded.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ClipboardPaste, FileSearch, FileUp, ListChecks, RefreshCw } from 'lucide-react';
import { useT } from '../../app/i18n';
import { useSettings } from '../../app/store';
import { inTauri } from '../../ipc/api';
import { modulesApi } from '../../ipc/modules';
import { claimDrops } from '../../app/dropClaims';
import {
  auditApi,
  filterHits,
  hitSeverity,
  isManuscript,
  type AuditExportFormat,
  type AuditHit,
  type AuditLang,
  type AuditOptions,
  type AuditReport,
  type HitFilter,
  type PsalmNumbering,
} from '../../ipc/audit';
import { goToRange } from '../modules/RichText';
import { PanelHeader, usePanelGroup } from '../PanelHeader';
import type { PanelProps } from '../registry';
import './refaudit.css';
import './texts';
import { errorText } from '../../app/userData';
import { FIND_ROOT } from '../../app/find/registry';

const LANGS: { id: AuditLang; label: string }[] = [
  { id: 'auto', label: '' },
  { id: 'de', label: 'Deutsch' },
  { id: 'en', label: 'English' },
  { id: 'pl', label: 'Polski' },
  { id: 'la', label: '' },
];
const FILTERS: HitFilter[] = ['all', 'flagged', 'error', 'warning', 'info'];
const EXPORTS: AuditExportFormat[] = ['csv', 'markdown', 'index-latex', 'index-typst', 'index-markdown'];
const PAGE = 300;

type Source = { path: string } | { text: string };

/** Opens on the most serious findings, so a few real errors are not buried under format notes. */
function firstFilter(c: AuditReport['counts']): HitFilter {
  if (c.errors > 0) return 'error';
  if (c.warnings > 0) return 'warning';
  return c.infos > 0 ? 'flagged' : 'all';
}

function HitRow({ hit, onGo }: { hit: AuditHit; onGo: (h: AuditHit) => void }) {
  const t = useT();
  const severity = hitSeverity(hit);
  const before = [...hit.context].slice(0, hit.at).join('');
  const marked = [...hit.context].slice(hit.at, hit.at + hit.len).join('');
  const after = [...hit.context].slice(hit.at + hit.len).join('');
  return (
    <li className={`ra-hit${severity ? ` ra-${severity}` : ''}`}>
      <div className="ra-where">
        {hit.part === 'notes' && <span>{t('refaudit.notes')}</span>}
        {hit.page != null && <span>{t('refaudit.page', { n: hit.page })}</span>}
        <span>{t('refaudit.line', { n: hit.line })}</span>
      </div>
      <div className="ra-body">
        <div className="ra-refline">
          <span className="ra-found">{hit.found}</span>
          {hit.corrected !== hit.found && (
            <span className="ra-corrected" title={t('refaudit.corrected')}>
              → {hit.corrected}
            </span>
          )}
          {hit.ranges.length > 0 && (
            <button type="button" className="ra-go" onClick={() => onGo(hit)} title={t('refaudit.goTo')}>
              {hit.label}
            </button>
          )}
        </div>
        {hit.flags.length > 0 && (
          <ul className="ra-flags">
            {hit.flags.map((f, i) => (
              <li key={i} className={`ra-flag ra-${f.severity}`}>
                <span className="ra-dot" aria-hidden />
                {f.message}
              </li>
            ))}
          </ul>
        )}
        <p className="ra-context">
          {before}
          <mark>{marked}</mark>
          {after}
        </p>
      </div>
    </li>
  );
}

export function RefAuditPanel(props: PanelProps) {
  const t = useT();
  const ui = useSettings((s) => s.uiLang);
  const [group] = usePanelGroup(props);
  const savedPath = typeof props.params.path === 'string' ? props.params.path : null;
  const [source, setSource] = useState<Source | null>(savedPath ? { path: savedPath } : null);
  const [options, setOptions] = useState<AuditOptions>({
    lang: (props.params.auditLang as AuditLang | undefined) ?? 'auto',
    psalms: (props.params.psalms as PsalmNumbering | undefined) ?? 'hebrew',
  });
  const [report, setReport] = useState<AuditReport | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [filter, setFilter] = useState<HitFilter>('flagged');
  const [shown, setShown] = useState(PAGE);
  const [pasting, setPasting] = useState(false);
  const [draft, setDraft] = useState('');
  const [over, setOver] = useState(false);

  const run = useCallback(
    async (src: Source, opts: AuditOptions) => {
      if (!inTauri()) return;
      setBusy(true);
      setError(null);
      setNote(null);
      try {
        const r = 'path' in src ? await auditApi.scan(src.path, opts, ui) : await auditApi.scanText(src.text, opts, ui);
        setReport(r);
        setShown(PAGE);
        setFilter(firstFilter(r.counts));
      } catch (e) {
        setReport(null);
        setError(errorText(e, t));
      } finally {
        setBusy(false);
      }
    },
    [ui, t],
  );

  // Scan on source, options or interface language change.
  useEffect(() => {
    if (source) void run(source, options);
  }, [source, options, run]);

  const paramsRef = useRef(props.params);
  paramsRef.current = props.params;
  const openPath = useCallback(
    (path: string) => {
      setPasting(false);
      setSource({ path });
      props.api.updateParameters({ ...paramsRef.current, path });
    },
    [props.api],
  );

  // A manuscript dropped onto the window while this panel is visible is read here, not turned into
  // a personal book (`ModuleDrop` routes only unclaimed files).
  useEffect(
    () =>
      claimDrops((paths) => {
        if (!props.api.isVisible) return [];
        const p = paths.find(isManuscript);
        if (!p) return [];
        openPath(p);
        return [p];
      }),
    [openPath, props.api],
  );
  useEffect(() => {
    if (!inTauri()) return;
    let off: (() => void) | undefined;
    let alive = true;
    void modulesApi
      .onDrop(
        () => undefined,
        (o) => setOver(o && props.api.isVisible),
      )
      .then((u) => {
        if (alive) off = u;
        else u();
      });
    return () => {
      alive = false;
      off?.();
    };
  }, [props.api]);

  const pick = async (hint?: string) => {
    const p = await auditApi.pickFile(t('refaudit.files'), hint);
    if (p) openPath(p);
  };

  const setOpt = (o: Partial<AuditOptions>) => {
    const next = { ...options, ...o };
    setOptions(next);
    props.api.updateParameters({ ...props.params, auditLang: next.lang, psalms: next.psalms });
  };

  const doExport = async (format: AuditExportFormat) => {
    if (!source) return;
    setError(null);
    try {
      const saved = await auditApi.exportTo(source, options, ui, format);
      if (saved) setNote(t('refaudit.saved', { path: saved }));
    } catch (e) {
      setError(errorText(e, t));
    }
  };

  const go = (h: AuditHit) => {
    // Several passages ("6:14; 18:35"): the first one.
    const first = h.ranges[0];
    if (first) goToRange(group, first[0], first[1]);
  };

  const hits = useMemo(() => (report ? filterHits(report.hits, filter) : []), [report, filter]);
  const counts = report?.counts;
  const countOf = (f: HitFilter): number | null => {
    if (!counts) return null;
    switch (f) {
      case 'all':
        return counts.refs;
      case 'flagged':
        return report ? report.hits.filter((h) => h.flags.length > 0).length : 0;
      case 'error':
        return counts.errors;
      case 'warning':
        return counts.warnings;
      default:
        return counts.infos;
    }
  };
  const title = source && 'path' in source ? source.path.split(/[\\/]/).pop() : pasting || (source && 'text' in source) ? t('refaudit.paste') : null;

  return (
    <div className={`panel refaudit${over ? ' ra-over' : ''}`}>
      <PanelHeader props={props}>
        <FileSearch size={15} aria-hidden />
        <span className="panel-title">{t('panel.refaudit')}</span>
        {title && <span className="ra-file muted">· {title}</span>}
      </PanelHeader>
      <div className="ra-toolbar">
        <button type="button" className="ra-btn ra-primary" onClick={() => void pick()} disabled={!inTauri()}>
          <FileUp size={14} aria-hidden /> {t('refaudit.open')}
        </button>
        <button type="button" className={`ra-btn${pasting ? ' on' : ''}`} onClick={() => setPasting((p) => !p)} aria-pressed={pasting}>
          <ClipboardPaste size={14} aria-hidden /> {t('refaudit.paste')}
        </button>
        <label className="ra-field">
          <span>{t('refaudit.lang')}</span>
          <select value={options.lang} onChange={(e) => setOpt({ lang: e.target.value as AuditLang })}>
            {LANGS.map((l) => (
              <option key={l.id} value={l.id}>
                {l.id === 'auto' ? t('refaudit.lang.auto') : l.id === 'la' ? t('refaudit.lang.la') : l.label}
              </option>
            ))}
          </select>
        </label>
        <label className="ra-field">
          <span>{t('refaudit.psalms')}</span>
          <select value={options.psalms} onChange={(e) => setOpt({ psalms: e.target.value as PsalmNumbering })}>
            <option value="hebrew">{t('refaudit.psalms.hebrew')}</option>
            <option value="vulgate">{t('refaudit.psalms.vulgate')}</option>
          </select>
        </label>
        {source && (
          <button type="button" className="ra-btn ra-icon" onClick={() => void run(source, options)} title={t('refaudit.rescan')} aria-label={t('refaudit.rescan')} disabled={busy}>
            <RefreshCw size={14} aria-hidden />
          </button>
        )}
      </div>
      <div className="ra-scroll" {...FIND_ROOT}>
        {pasting && (
          <div className="ra-paste">
            <textarea value={draft} onChange={(e) => setDraft(e.target.value)} placeholder={t('refaudit.pastePlaceholder')} rows={6} aria-label={t('refaudit.paste')} />
            <button type="button" className="ra-btn ra-primary" disabled={!draft.trim()} onClick={() => setSource({ text: draft })}>
              <ListChecks size={14} aria-hidden /> {t('refaudit.check')}
            </button>
          </div>
        )}
        {!source && !pasting && (
          <div className="ra-empty">
            <FileSearch size={34} aria-hidden className="ra-empty-icon" />
            <p>{t('refaudit.intro')}</p>
            <p className="ra-drop">{t('refaudit.drop')}</p>
            <p className="muted small">{t('refaudit.local')}</p>
          </div>
        )}
        {busy && <p className="ra-status muted">{t('refaudit.busy')}</p>}
        {error && (
          <p className="ra-status ra-error-text">
            {error.includes('[audit:format]') ? t('refaudit.unsupported') : error.includes('[audit:pick]') ? t('refaudit.pickAgain') : error}
            {error.includes('[audit:pick]') && source && 'path' in source && (
              <>
                {' '}
                <button type="button" className="ra-btn" onClick={() => void pick(source.path)}>
                  {t('refaudit.chooseAgain')}
                </button>
              </>
            )}
          </p>
        )}
        {note && <p className="ra-status muted">{note}</p>}
        {report && !busy && (
          <>
            <div className="ra-summary">
              <p className="ra-counts">{t('refaudit.summary', { refs: report.counts.refs })}</p>
              <p className="muted small">
                {t('refaudit.scheme', { scheme: report.scheme })} · {t(`refaudit.pages.${report.pages}`)}
              </p>
              <div className="ra-filters" role="group">
                {FILTERS.map((f) => (
                  <button key={f} type="button" className={`ra-chip${filter === f ? ' on' : ''}${f !== 'all' && f !== 'flagged' ? ` ra-${f}` : ''}`} aria-pressed={filter === f} onClick={() => { setFilter(f); setShown(PAGE); }}>
                    {t(`refaudit.filter.${f}`)} <span className="ra-n">{countOf(f)}</span>
                  </button>
                ))}
              </div>
              <details className="ra-export">
                <summary>{t('refaudit.export')}</summary>
                <div className="ra-export-list">
                  {EXPORTS.map((f) => (
                    <button key={f} type="button" className="ra-btn" onClick={() => void doExport(f)}>
                      {t(`refaudit.export.${f}`)}
                    </button>
                  ))}
                </div>
              </details>
            </div>
            {report.hits.length === 0 ? (
              <p className="ra-status muted">{t('refaudit.none')}</p>
            ) : hits.length === 0 ? (
              <p className="ra-status muted">{t('refaudit.noneFiltered')}</p>
            ) : (
              <ol className="ra-hits">
                {hits.slice(0, shown).map((h, i) => (
                  <HitRow key={`${h.part}-${h.line}-${h.at}-${i}`} hit={h} onGo={go} />
                ))}
              </ol>
            )}
            {hits.length > shown && (
              <button type="button" className="ra-btn ra-more" onClick={() => setShown((n) => n + PAGE)}>
                {t('refaudit.more', { n: Math.min(PAGE, hits.length - shown) })}
              </button>
            )}
            {report.truncated && <p className="ra-status muted">{t('refaudit.truncated')}</p>}
          </>
        )}
      </div>
    </div>
  );
}
