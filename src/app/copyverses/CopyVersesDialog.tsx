/**
 * Copy Bible Verses (F4, after Logos): one dialog to copy any passages in a chosen layout, in up
 * to three editions, with the reference before or after and a live preview. Opened from
 * Edit › Copy Bible Verses…, the verse context menu ("Copy as…") and the one box (`copy Joh 3,16`).
 * Mounted once in `MenuDialogs`.
 */
import { useEffect, useMemo, useRef, useState, type SyntheticEvent } from 'react';
import { ClipboardCopy, X } from 'lucide-react';
import { api, citeApi, inTauri, type VersionInfo } from '../../ipc/api';
import { CITE_STYLE_NAMES } from '../../core/cite/styles';
import { useCiteSettings } from '../cite/settings';
import { useDialogFocus } from '../focusTrap';
import { useT } from '../i18n';
import { useSettings } from '../store';
import { errorText } from '../userData';
import { CLIPBOARD_MAX_CHARS, LAYOUTS, REF_FORMS, REF_POSITIONS, renderCopyVerses, type CopyOptions } from './format';
import { clearGrantedCache, copyableEditions, defaultEdition, LimitError, loadPassages, PROTECTED_EDITION, TooLongError, type Loaded } from './load';
import { MAX_CHAPTERS, MAX_VERSES, overLimit, parsePassages, sizeOf } from './passages';
import { useCopyVerses } from './store';
import { MAX_EDITIONS, useCopyVersesPrefs } from './templates';
import './texts';
import './copyverses.css';

function useEditions(): VersionInfo[] {
  const [list, setList] = useState<VersionInfo[]>([]);
  useEffect(() => {
    if (!inTauri()) return;
    let live = true;
    api
      .listVersions()
      .then((v) => live && setList(copyableEditions(v)))
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, []);
  return list;
}

function blockCopy(e: SyntheticEvent): void {
  e.preventDefault();
}

function Dialog({ onClose }: { onClose: () => void }) {
  const t = useT();
  const uiLang = useSettings((s) => s.uiLang);
  const { style, citeLang } = useCiteSettings();
  const prefs = useCopyVersesPrefs();
  const { options, editions: chosen, passage, templates } = prefs;
  const request = useCopyVerses((s) => s.request);
  const nonce = useCopyVerses((s) => s.nonce);
  const all = useEditions();
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [naming, setNaming] = useState<string | null>(null);
  const dialog = useRef<HTMLDivElement>(null);
  useDialogFocus(dialog, true, { onClose, modal: true });
  // Granted protected text lives only as long as the dialog is open.
  useEffect(() => clearGrantedCache, []);

  // A new request (menu, context menu, one box) fills the passage and the edition.
  useEffect(() => {
    if (!request) return;
    const p = useCopyVersesPrefs.getState();
    if (request.passage) p.setPassage(request.passage);
    if (request.edition && !p.editions.includes(request.edition)) p.setEditions([request.edition]);
    setStatus(null);
  }, [request, nonce]);

  // Editions: keep the known ones; start with a free edition in the interface language.
  const editions = useMemo(() => {
    const known = chosen.map((c) => all.find((v) => v.code === c)).filter((v): v is VersionInfo => !!v);
    if (known.length > 0) return known;
    const first = defaultEdition(all, uiLang);
    return first ? [first] : [];
  }, [chosen, all, uiLang]);
  const codes = editions.map((e) => e.code);

  const parsed = useMemo(() => parsePassages(passage, uiLang), [passage, uiLang]);
  const tooMany = editions.some((e) => !e.protected) && overLimit(parsed.ranges);
  const size = sizeOf(parsed.ranges);
  const rangesKey = parsed.ranges.map((r) => `${r.from}-${r.to}`).join(';');
  const placeholder = t('copyverses.protectedPending');

  // Live preview (free editions; the protected one only shows text granted by the last copy).
  useEffect(() => {
    setError(null);
    if (parsed.ranges.length === 0 || editions.length === 0 || tooMany || !inTauri()) {
      setLoaded(null);
      return;
    }
    let live = true;
    const id = window.setTimeout(() => {
      loadPassages(parsed.ranges, editions, { headings: options.headings, forCopy: false, placeholder })
        .then((l) => live && setLoaded(l))
        .catch((e: unknown) => live && setError(errorText(e, t)));
    }, 200);
    return () => {
      live = false;
      window.clearTimeout(id);
    };
    // `rangesKey` and the joined codes stand for the arrays.
  },[rangesKey, codes.join(','), options.headings, placeholder, tooMany]);

  const rendered = useMemo(
    () => (loaded ? renderCopyVerses({ passages: loaded.passages, options, style, citeLang }) : null),
    [loaded, options, style, citeLang],
  );
  const tooLong = !!rendered && rendered.chars > CLIPBOARD_MAX_CHARS;
  // Protected text in the preview is neither selectable nor copyable: it leaves only through the guarded copy.
  const guarded = editions.some((e) => e.protected && e.code === PROTECTED_EDITION);

  const copy = async () => {
    setBusy(true);
    setError(null);
    setStatus(null);
    try {
      // Loaded afresh: the preview may lag behind the field, and only a copy asks the guard.
      const fresh = await loadPassages(parsed.ranges, editions, {
        headings: options.headings,
        forCopy: true,
        placeholder,
        maxChars: CLIPBOARD_MAX_CHARS,
      });
      setLoaded(fresh);
      const out = renderCopyVerses({ passages: fresh.passages, options, style, citeLang });
      if (out.chars > CLIPBOARD_MAX_CHARS) {
        setError(t('copyverses.tooLong', { n: out.chars, max: CLIPBOARD_MAX_CHARS }));
        return;
      }
      const flavours = await citeApi.clipboardWrite(out);
      const done = t('copyverses.copied', { flavours: flavours.join(', ') });
      setStatus(fresh.truncated ? `${done} ${t('copyverses.truncated')}` : done);
    } catch (e) {
      setError(
        e instanceof LimitError
          ? t('copyverses.overLimit', { chapters: MAX_CHAPTERS, verses: MAX_VERSES })
          : e instanceof TooLongError
            ? t('copyverses.tooLong', { n: e.chars, max: CLIPBOARD_MAX_CHARS })
            : errorText(e, t),
      );
    } finally {
      setBusy(false);
    }
  };

  const set = (patch: Partial<CopyOptions>) => {
    prefs.setOptions(patch);
    setStatus(null);
  };
  const remaining = all.filter((v) => !codes.includes(v.code));
  const canCopy = !busy && parsed.ranges.length > 0 && editions.length > 0 && !tooMany && !tooLong;

  return (
    <div className="cv-backdrop" role="presentation" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div ref={dialog} className="cv-dialog" role="dialog" aria-modal="true" aria-labelledby="cv-title">
        <header className="cv-head">
          <h2 id="cv-title">
            <ClipboardCopy size={18} aria-hidden /> {t('copyverses.title')}
          </h2>
          <button type="button" className="icon-btn" aria-label={t('copyverses.close')} onClick={onClose}>
            <X size={16} />
          </button>
        </header>

        <label className="cv-field">
          <span>{t('copyverses.passage')}</span>
          <input
            value={passage}
            onChange={(e) => {
              prefs.setPassage(e.target.value);
              setStatus(null);
            }}
            onKeyDown={(e) => e.key === 'Enter' && canCopy && void copy()}
            placeholder={t('copyverses.passageHint')}
            aria-describedby="cv-passage-hint"
            spellCheck={false}
          />
          <small id="cv-passage-hint" className="cv-muted">
            {parsed.invalid.length > 0 ? <span className="cv-warn">{t('copyverses.invalid', { list: parsed.invalid.join('; ') })}</span> : t('copyverses.passageHint')}
          </small>
        </label>

        <div className="cv-field">
          <span>{t('copyverses.editions')}</span>
          <div className="cv-editions">
            {editions.map((e) => (
              <span key={e.code} className={`cv-chip${e.protected ? ' protected' : ''}`} title={e.title}>
                {e.short || e.code}
                {editions.length > 1 && (
                  <button type="button" aria-label={t('copyverses.removeEdition', { name: e.title })} onClick={() => prefs.setEditions(codes.filter((c) => c !== e.code))}>
                    <X size={12} />
                  </button>
                )}
              </span>
            ))}
            {editions.length < MAX_EDITIONS && remaining.length > 0 && (
              <select aria-label={t('copyverses.addEdition')} value="" onChange={(e) => e.target.value && prefs.setEditions([...codes, e.target.value])}>
                <option value="">{t('copyverses.addEdition')}</option>
                {remaining.map((v) => (
                  <option key={v.code} value={v.code}>
                    {v.title}
                  </option>
                ))}
              </select>
            )}
          </div>
          {editions.length > 1 && (
            <div className="cv-radios" role="radiogroup" aria-label={t('copyverses.arrange')}>
              {(['sequential', 'interleaved'] as const).map((a) => (
                <label key={a}>
                  <input type="radio" name="cv-arrange" checked={options.arrange === a} onChange={() => set({ arrange: a })} />
                  {t(`copyverses.arrange.${a}`)}
                </label>
              ))}
            </div>
          )}
        </div>

        <div className="cv-grid">
          <label className="cv-field">
            <span>{t('copyverses.layout')}</span>
            <select value={options.layout} onChange={(e) => set({ layout: e.target.value as CopyOptions['layout'] })}>
              {LAYOUTS.map((l) => (
                <option key={l} value={l}>
                  {t(`copyverses.layout.${l}`)}
                </option>
              ))}
            </select>
          </label>
          <label className="cv-field">
            <span>{t('copyverses.refPos')}</span>
            <select value={options.refPos} onChange={(e) => set({ refPos: e.target.value as CopyOptions['refPos'] })}>
              {REF_POSITIONS.map((p) => (
                <option key={p} value={p}>
                  {t(`copyverses.refPos.${p}`)}
                </option>
              ))}
            </select>
          </label>
          <label className="cv-field">
            <span>{t('copyverses.refForm')}</span>
            <select value={options.refForm} disabled={options.refPos === 'none'} onChange={(e) => set({ refForm: e.target.value as CopyOptions['refForm'] })}>
              {REF_FORMS.map((f) => (
                <option key={f} value={f}>
                  {t(`copyverses.refForm.${f}`, { style: CITE_STYLE_NAMES[style] })}
                </option>
              ))}
            </select>
          </label>
          <div className="cv-checks">
            <label>
              <input type="checkbox" checked={options.quotes} onChange={(e) => set({ quotes: e.target.checked })} />
              {t('copyverses.quotes')}
            </label>
            <label>
              <input type="checkbox" checked={options.headings} onChange={(e) => set({ headings: e.target.checked })} />
              {t('copyverses.headings')}
            </label>
          </div>
        </div>

        <div className="cv-templates">
          <label className="cv-label" htmlFor="cv-template">
            {t('copyverses.templates')}
          </label>
          <select
            id="cv-template"
            value=""
            onChange={(e) => {
              if (e.target.value) prefs.applyTemplate(e.target.value);
            }}
          >
            <option value="">{t('copyverses.templateNone')}</option>
            {templates.map((tp) => (
              <option key={tp.name} value={tp.name}>
                {tp.name}
              </option>
            ))}
          </select>
          {naming === null ? (
            <button type="button" className="cv-link" onClick={() => setNaming('')}>
              {t('copyverses.saveTemplate')}
            </button>
          ) : (
            <form
              className="cv-name"
              onSubmit={(e) => {
                e.preventDefault();
                prefs.saveTemplate(naming);
                setNaming(null);
              }}
            >
              <input autoFocus value={naming} aria-label={t('copyverses.templateName')} placeholder={t('copyverses.templateName')} maxLength={60} onChange={(e) => setNaming(e.target.value)} onKeyDown={(e) => e.key === 'Escape' && (e.stopPropagation(), setNaming(null))} />
              <button type="submit" disabled={!naming.trim()}>
                OK
              </button>
            </form>
          )}
          {templates.map((tp) => (
            <span key={tp.name} className="cv-chip small">
              {tp.name}
              <button type="button" aria-label={t('copyverses.deleteTemplate', { name: tp.name })} onClick={() => prefs.removeTemplate(tp.name)}>
                <X size={11} />
              </button>
            </span>
          ))}
        </div>

        <section className="cv-preview-wrap" aria-label={t('copyverses.preview')}>
          <div className="cv-preview-head">
            <span className="cv-label">{t('copyverses.preview')}</span>
            {rendered && !loaded?.pending && <span className="cv-muted">{t('copyverses.size', { verses: size.verses, chars: rendered.chars })}</span>}
          </div>
          {/* The HTML flavour is built from escaped text only (format.ts). */}
          {rendered ? (
            <div
              className={`cv-preview${guarded ? ' protected' : ''}`}
              onCopy={guarded ? blockCopy : undefined}
              onCut={guarded ? blockCopy : undefined}
              onContextMenu={guarded ? blockCopy : undefined}
              dangerouslySetInnerHTML={{ __html: rendered.html ?? '' }}
            />
          ) : (
            <div className="cv-preview cv-muted">{parsed.ranges.length === 0 ? t('copyverses.empty') : tooMany ? '' : t('copyverses.loading')}</div>
          )}
        </section>

        <p className="cv-muted cv-limit">{t('copyverses.limit', { chapters: MAX_CHAPTERS, verses: MAX_VERSES })}</p>
        {tooMany && <p className="cv-error">{t('copyverses.overLimit', { chapters: MAX_CHAPTERS, verses: MAX_VERSES })}</p>}
        {tooLong && rendered && <p className="cv-error">{t('copyverses.tooLong', { n: rendered.chars, max: CLIPBOARD_MAX_CHARS })}</p>}
        {loaded?.truncated && !status && <p className="cv-warn">{t('copyverses.truncated')}</p>}
        {loaded?.missing && <p className="cv-muted">{t('copyverses.missing')}</p>}
        {error && (
          <p className="cv-error" role="alert">
            {error}
          </p>
        )}

        <footer className="cv-actions">
          {status && (
            <span className="cv-status" role="status">
              {status}
            </span>
          )}
          <button type="button" onClick={onClose}>
            {t('copyverses.close')}
          </button>
          <button type="button" className="primary" disabled={!canCopy} onClick={() => void copy()}>
            {t('copyverses.copy')}
          </button>
        </footer>
      </div>
    </div>
  );
}

/** The dialog while open (mounted once in `MenuDialogs`). */
export function CopyVersesDialog() {
  const open = useCopyVerses((s) => s.request !== null);
  const close = useCopyVerses((s) => s.close);
  return open ? <Dialog onClose={close} /> : null;
}
