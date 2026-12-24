/**
 * PDF typesetting (PLAN §5.8): choose a template, enter passages, versions and options; the
 * preview on the right is typeset by Typst in Rust. Only references and own notes leave the
 * panel — Rust fetches all texts and applies the export guard.
 */
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { BookA, BookOpenText, Columns3, FileText, Languages, Mic, NotebookPen, Printer, Save, Sigma } from 'lucide-react';
import { api, inTauri, type PdfOptions, type PdfPreview, type PdfTemplate, type VersionInfo } from '../../ipc/api';
import { groupByLanguage } from '../../core/editions';
import { useLinks, useSettings } from '../../app/store';
import { useT } from '../../app/i18n';
import { errorText } from '../../app/userData';
import { PanelHeader, usePanelGroup } from '../PanelHeader';
import type { PanelProps } from '../registry';
import {
  DEFAULT_OPTIONS,
  READER_THRESHOLDS,
  TEMPLATES,
  buildData,
  formProblem,
  parsePassages,
  testamentOf,
  versionBounds,
  type PdfForm,
} from './model';
import './texts';
import './pdf.css';
import { versionLabel } from '../../ipc/modules';
import '../modules/modules.css';

const ICONS: Record<PdfTemplate, typeof FileText> = {
  studyFolder: NotebookPen,
  comparison: Columns3,
  interlinear: Languages,
  wordStudy: Sigma,
  handout: BookOpenText,
  sermon: Mic,
  readerEdition: BookA,
};

const PREVIEW_DELAY_MS = 450;

function initialForm(template: PdfTemplate, version: string): PdfForm {
  return {
    template,
    title: '',
    subtitle: '',
    passages: '',
    versions: [version],
    notes: {},
    crossRefs: true,
    workQuotes: true,
    strong: '',
    outline: '',
    questions: '',
    noteLines: 6,
  };
}

/** Object URLs of SVG pages, revoked when the pages change. */
function useSvgUrls(pages: string[]): string[] {
  const urls = useMemo(() => pages.map((svg) => URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' }))), [pages]);
  useEffect(() => () => urls.forEach((u) => URL.revokeObjectURL(u)), [urls]);
  return urls;
}

export function PdfPanel(props: PanelProps) {
  const t = useT();
  const [group] = usePanelGroup(props);
  const uiLang = useSettings((s) => s.uiLang);
  const defaultVersion = useSettings((s) => s.defaultVersion);
  const linkedWord = useLinks((s) => (group ? s.word[group] : null));
  const initialTemplate = TEMPLATES.includes(props.params.template as PdfTemplate) ? (props.params.template as PdfTemplate) : 'studyFolder';

  const [form, setForm] = useState<PdfForm>(() => initialForm(initialTemplate, defaultVersion));
  const [options, setOptions] = useState<PdfOptions>({ ...DEFAULT_OPTIONS, lang: uiLang });
  const [versions, setVersions] = useState<VersionInfo[]>([]);
  const [preview, setPreview] = useState<PdfPreview | null>(null);
  /** The live preview is being typeset. */
  const [rendering, setRendering] = useState(false);
  /** A save or print runs: its own state, so a preview that finishes meanwhile does not enable the
   *  export buttons again (a second click would typeset and count the export twice). */
  const [exporting, setExporting] = useState(false);
  const exportRunning = useRef(false);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const request = useRef(0);
  /** This panel's place in Rust's preview queue: only its newest request is typeset. */
  const slot = useId();

  useEffect(() => {
    api.listVersions().then(setVersions).catch((e) => setError(errorText(e, t)));
  }, [t]);

  // Passages handed over by other panels (context menu "Print / PDF"): `passages`, `version`, `nav`.
  const paramPassages = props.params.passages as string | undefined;
  const paramVersion = props.params.version as string | undefined;
  useEffect(() => {
    if (paramPassages) setForm((f) => ({ ...f, passages: paramPassages, versions: paramVersion ? [paramVersion] : f.versions }));
  }, [paramPassages, paramVersion, props.params.nav]);

  // A word chosen in the linked group fills the word study.
  useEffect(() => {
    if (linkedWord) setForm((f) => ({ ...f, strong: `${linkedWord.testament === 'OT' ? 'H' : 'G'}${linkedWord.strong}` }));
  }, [linkedWord]);

  const passages = useMemo(() => parsePassages(form.passages, uiLang), [form.passages, uiLang]);
  const problem = formProblem(form, uiLang);
  const data = useMemo(() => buildData(form, uiLang), [form, uiLang]);

  // Live preview, debounced; only the newest answer is shown.
  useEffect(() => {
    if (problem || !inTauri()) {
      // A preview still being typeset for the form before is not wanted any more: "Rendering…"
      // must not stay on (its answer would be dropped as overtaken).
      request.current++;
      setRendering(false);
      setPreview(null);
      return;
    }
    const id = ++request.current;
    const timer = setTimeout(() => {
      setRendering(true);
      api
        .pdfRender(form.template, data, options, slot)
        .then((p) => {
          // `null`: overtaken by a newer request of this panel, whose answer follows.
          if (id !== request.current || !p) return;
          setPreview(p);
          setError(null);
        })
        .catch((e) => id === request.current && setError(errorText(e, t)))
        .finally(() => id === request.current && setRendering(false));
    }, PREVIEW_DELAY_MS);
    return () => clearTimeout(timer);
  }, [data, options, form.template, problem, slot, t]);

  const urls = useSvgUrls(preview?.svgPages ?? []);
  const update = (patch: Partial<PdfForm>) => setForm((f) => ({ ...f, ...patch }));
  const setOption = <K extends keyof PdfOptions>(key: K, value: PdfOptions[K]) => setOptions((o) => ({ ...o, [key]: value }));

  const chooseTemplate = (template: PdfTemplate) => {
    const { max, min } = versionBounds(template);
    setForm((f) => {
      let v = f.versions.slice(0, max);
      if (v.length < min) {
        const extra = versions.map((x) => x.code).filter((c) => !v.includes(c));
        v = [...v, ...extra].slice(0, min);
      }
      return { ...f, template, versions: v };
    });
    props.api.updateParameters({ ...props.params, template });
  };

  const toggleVersion = (code: string) => {
    const { max } = versionBounds(form.template);
    setForm((f) => {
      if (f.versions.includes(code)) return { ...f, versions: f.versions.filter((c) => c !== code) };
      if (max === 1) return { ...f, versions: [code] };
      if (f.versions.length >= max) return f;
      return { ...f, versions: [...f.versions, code] };
    });
  };

  const fileName = () => `${(form.title.trim() || passages[0]?.label || t(`pdf.tpl.${form.template}`)).replace(/[\\/:*?"<>|]/g, '_')}.pdf`;

  /** Runs one export at a time (save or print); further clicks while it runs do nothing. */
  const runExport = async (job: () => Promise<void>) => {
    if (exportRunning.current) return;
    exportRunning.current = true;
    setExporting(true);
    setStatus(null);
    try {
      await job();
    } catch (e) {
      setError(errorText(e, t));
    } finally {
      exportRunning.current = false;
      setExporting(false);
    }
  };

  const save = () =>
    runExport(async () => {
      const target = await api.pickSaveTarget('pdf', fileName());
      if (!target) return;
      const saved = await api.pdfSave(form.template, data, options, target.ticket);
      setStatus(t('pdf.saved', { path: saved.path, pages: saved.pageCount }));
    });

  const print = () =>
    runExport(async () => {
      await api.pdfOpen(form.template, { ...data, title: data.title ?? fileName().replace(/\.pdf$/, '') }, options);
      setStatus(t('pdf.opened'));
    });

  const bounds = versionBounds(form.template);
  const usesPassages = form.template !== 'wordStudy';
  const usesOutline = form.template === 'handout' || form.template === 'sermon';
  const reader = form.template === 'readerEdition';
  const readerThreshold = form.readerThreshold ?? READER_THRESHOLDS[passages[0] ? testamentOf(passages[0].from) : 'NT'];

  return (
    <div className="panel pdf">
      <PanelHeader props={props}>
        <span className="panel-title">{t('panel.pdf')}</span>
      </PanelHeader>
      <div className="pdf-body">
        <form className="pdf-form" onSubmit={(e) => e.preventDefault()}>
          <section>
            <h3>{t('pdf.template')}</h3>
            <div className="pdf-templates" role="radiogroup" aria-label={t('pdf.template')}>
              {TEMPLATES.map((tpl) => {
                const Icon = ICONS[tpl];
                return (
                  <button
                    key={tpl}
                    type="button"
                    role="radio"
                    aria-checked={form.template === tpl}
                    className={`pdf-template${form.template === tpl ? ' active' : ''}`}
                    onClick={() => chooseTemplate(tpl)}
                  >
                    <Icon size={18} />
                    <span className="pdf-template-name">{t(`pdf.tpl.${tpl}`)}</span>
                    <span className="pdf-template-hint">{t(`pdf.tpl.${tpl}.hint`)}</span>
                  </button>
                );
              })}
            </div>
          </section>

          <section>
            <h3>{t('pdf.content')}</h3>
            <label className="pdf-field">
              <span>{t('pdf.title')}</span>
              <input value={form.title} placeholder={t('pdf.titlePlaceholder')} onChange={(e) => update({ title: e.target.value })} />
            </label>
            {(form.template === 'studyFolder' || form.template === 'handout' || form.template === 'sermon') && (
              <label className="pdf-field">
                <span>{t('pdf.subtitle')}</span>
                <input value={form.subtitle} onChange={(e) => update({ subtitle: e.target.value })} />
              </label>
            )}

            {usesPassages && (
              <label className="pdf-field">
                <span>{t('pdf.passages')}</span>
                <input
                  value={form.passages}
                  placeholder={t(reader ? 'pdf.readerPassagesPlaceholder' : 'pdf.passagesPlaceholder')}
                  onChange={(e) => update({ passages: e.target.value })}
                />
                {passages.length > 0 && (
                  <span className="pdf-chips">
                    {passages.map((p, i) => (
                      <span key={i} className="pdf-chip">
                        {p.label}
                      </span>
                    ))}
                  </span>
                )}
              </label>
            )}

            {form.template === 'wordStudy' && (
              <label className="pdf-field">
                <span>{t('pdf.strong')}</span>
                <input value={form.strong} placeholder={t('pdf.strongPlaceholder')} onChange={(e) => update({ strong: e.target.value })} />
              </label>
            )}

            {reader && (
              <>
                <label className="pdf-field pdf-inline">
                  <span>{t('pdf.readerThreshold')}</span>
                  <input
                    type="number"
                    min={1}
                    max={1000}
                    value={readerThreshold}
                    onChange={(e) => update({ readerThreshold: Math.max(1, Math.min(1000, Number(e.target.value) || 1)) })}
                  />
                </label>
                <small className="muted">{t('pdf.readerThresholdHint')}</small>
                <div className="pdf-field pdf-inline">
                  <span>{t('pdf.readerPlacement')}</span>
                  <div className="pdf-segments">
                    {(['footnote', 'margin'] as const).map((p) => (
                      <button
                        key={p}
                        type="button"
                        className={(form.readerPlacement ?? 'footnote') === p ? 'active' : ''}
                        onClick={() => update({ readerPlacement: p })}
                      >
                        {t(p === 'footnote' ? 'pdf.readerFootnote' : 'pdf.readerMargin')}
                      </button>
                    ))}
                  </div>
                </div>
                <label className="pdf-check">
                  <input type="checkbox" checked={form.readerNames ?? false} onChange={(e) => update({ readerNames: e.target.checked })} />
                  {t('pdf.readerNames')}
                </label>
              </>
            )}

            {!reader && (
              <fieldset className="pdf-field">
                <legend>
                  {form.template === 'interlinear' ? t('pdf.translation') : form.template === 'wordStudy' ? t('pdf.concordanceVersion') : t('pdf.versions')}
                </legend>
                <div className="pdf-versions">
                  {form.template === 'interlinear' && (
                    <label className="pdf-check">
                      <input type="radio" checked={form.versions.length === 0} onChange={() => update({ versions: [] })} />
                      {t('pdf.none')}
                    </label>
                  )}
                  {groupByLanguage(versions, uiLang).map((g) => (
                    <div key={g.lang} className="pdf-version-group" role="group" aria-label={g.name}>
                      <div className="pdf-version-lang">{g.name}</div>
                      {g.versions.map((v) => (
                        <label key={v.code} className="pdf-check" title={v.title}>
                          <input
                            type={bounds.max === 1 ? 'radio' : 'checkbox'}
                            checked={form.versions.includes(v.code)}
                            onChange={() => toggleVersion(v.code)}
                          />
                          <span className="pdf-version-code">{versionLabel(v)}</span>
                          <span className="pdf-version-title">{v.title}</span>
                          {v.protected && <span className="pdf-protected">{t('pdf.protected')}</span>}
                          {v.module && <span className="mm-badge">{t('modules.badge')}</span>}
                        </label>
                      ))}
                    </div>
                  ))}
                </div>
              </fieldset>
            )}

            {form.template === 'studyFolder' && (
              <>
                {passages.map((p, i) => (
                  <label key={i} className="pdf-field">
                    <span>{t('pdf.notesFor', { ref: p.label })}</span>
                    <textarea rows={3} value={form.notes[i] ?? ''} onChange={(e) => update({ notes: { ...form.notes, [i]: e.target.value } })} />
                  </label>
                ))}
                <label className="pdf-check">
                  <input type="checkbox" checked={form.crossRefs} onChange={(e) => update({ crossRefs: e.target.checked })} />
                  {t('pdf.crossRefs')}
                </label>
                <label className="pdf-check">
                  <input type="checkbox" checked={form.workQuotes} onChange={(e) => update({ workQuotes: e.target.checked })} />
                  {t('pdf.workQuotes')}
                </label>
              </>
            )}

            {usesOutline && (
              <label className="pdf-field">
                <span>{t('pdf.outline')}</span>
                <textarea rows={6} value={form.outline} onChange={(e) => update({ outline: e.target.value })} />
                <small className="muted">{t('pdf.outlineHint')}</small>
              </label>
            )}
            {form.template === 'handout' && (
              <label className="pdf-field">
                <span>{t('pdf.questions')}</span>
                <textarea rows={4} value={form.questions} onChange={(e) => update({ questions: e.target.value })} />
              </label>
            )}
            {usesOutline && (
              <label className="pdf-field pdf-inline">
                <span>{t('pdf.noteLines')}</span>
                <input
                  type="number"
                  min={0}
                  max={60}
                  value={form.noteLines}
                  onChange={(e) => update({ noteLines: Math.max(0, Math.min(60, Number(e.target.value) || 0)) })}
                />
              </label>
            )}
          </section>

          <section>
            <h3>{t('pdf.layout')}</h3>
            <div className="pdf-field pdf-inline">
              <span>{t('pdf.paper')}</span>
              <div className="pdf-segments">
                {(['a4', 'a5', 'letter'] as const).map((p) => (
                  <button key={p} type="button" className={options.paper === p ? 'active' : ''} onClick={() => setOption('paper', p)}>
                    {p === 'letter' ? 'Letter' : p.toUpperCase()}
                  </button>
                ))}
              </div>
            </div>
            <label className="pdf-field pdf-inline">
              <span>
                {t('pdf.margin')} <em>{options.marginMm} mm</em>
              </span>
              <input type="range" min={10} max={40} step={1} value={options.marginMm} onChange={(e) => setOption('marginMm', Number(e.target.value))} />
            </label>
            <label className="pdf-field pdf-inline">
              <span>
                {t('pdf.fontSize')} <em>{options.fontSize} pt</em>
              </span>
              <input type="range" min={8} max={16} step={0.5} value={options.fontSize} onChange={(e) => setOption('fontSize', Number(e.target.value))} />
            </label>
            <div className="pdf-field pdf-inline">
              <span>{t('pdf.columns')}</span>
              <div className="pdf-segments">
                {([1, 2] as const).map((c) => (
                  <button key={c} type="button" className={options.columns === c ? 'active' : ''} onClick={() => setOption('columns', c)}>
                    {c}
                  </button>
                ))}
              </div>
            </div>
            <div className="pdf-field pdf-inline">
              <span>{t('pdf.lang')}</span>
              <div className="pdf-segments">
                {(['de', 'en', 'pl'] as const).map((l) => (
                  <button key={l} type="button" className={options.lang === l ? 'active' : ''} onClick={() => setOption('lang', l)}>
                    {l.toUpperCase()}
                  </button>
                ))}
              </div>
            </div>
            <label className="pdf-check">
              <input type="checkbox" checked={options.toc} onChange={(e) => setOption('toc', e.target.checked)} />
              {t('pdf.toc')}
            </label>
          </section>

          <div className="pdf-actions">
            <button type="button" className="pdf-primary" disabled={!!problem || exporting} onClick={save}>
              <Save size={15} /> {t('pdf.save')}
            </button>
            <button type="button" className="pdf-secondary" disabled={!!problem || exporting} onClick={print}>
              <Printer size={15} /> {t('pdf.print')}
            </button>
          </div>
          {status && <p className="pdf-status">{status}</p>}
        </form>

        <div className="pdf-preview" aria-label={t('pdf.preview')} aria-busy={rendering || exporting}>
          <div className="pdf-preview-bar">
            <span>{preview ? t('pdf.pages', { n: preview.pageCount }) : t('pdf.preview')}</span>
            {(rendering || exporting) && <span className="muted">{t('pdf.rendering')}</span>}
          </div>
          {problem && <p className="pdf-hint">{t(problem)}</p>}
          {error && <p className="error pdf-hint">{error}</p>}
          <div className={`pdf-pages${rendering ? ' stale' : ''}`}>
            {urls.map((u, i) => (
              <img key={u} src={u} className="pdf-page" alt={t('pdf.page', { n: i + 1 })} draggable={false} />
            ))}
            {preview && preview.pageCount > preview.svgPages.length && (
              <p className="muted pdf-hint">{t('pdf.morePages', { shown: preview.svgPages.length, n: preview.pageCount })}</p>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
