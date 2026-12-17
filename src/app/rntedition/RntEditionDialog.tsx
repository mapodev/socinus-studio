/**
 * RNT 1630 reading edition (FEATURES B31b): choose books, PDF or EPUB 3 and the layout, then save
 * through the save dialog. Rust reads, grants (export guard) and typesets the text; the dialog sends
 * book numbers and options only, shows the progress and can cancel. Mounted once in `MenuDialogs`.
 */
import { useEffect, useRef, useState } from 'react';
import { BookOpen } from 'lucide-react';
import {
  api,
  inTauri,
  rntEditionApi,
  type RntEditionInfo,
  type RntEditionProgress,
  type RntEditionSaved,
  type RntNotePlacement,
  type RntVerseNumbers,
} from '../../ipc/api';
import { useDialogFocus } from '../focusTrap';
import { useT } from '../i18n';
import { useSettings } from '../store';
import { errorText } from '../userData';
import { rntEditionErrorText } from './errors';
import { buildRequest, FONT_SIZES, fileStem, scopeProblem, scopeVerses, toggleBook } from './model';
import { useRntEdition } from './store';
import './texts';
import './rntedition.css';

type T = ReturnType<typeof useT>;

function progressText(p: RntEditionProgress, t: T): string {
  return t(`rntedition.phase.${p.phase}`, { done: p.done, total: p.total });
}

function savedText(s: RntEditionSaved, t: T): string {
  return s.format === 'pdf' ? t('rntedition.savedPdf', { pages: s.pages ?? 0, path: s.path }) : t('rntedition.savedEpub', { path: s.path });
}

export function RntEditionDialog() {
  const t = useT();
  const lang = useSettings((s) => s.uiLang);
  const { open, books: chosen, format, layout, close, setBooks, setFormat, setLayout } = useRntEdition();
  const [info, setInfo] = useState<RntEditionInfo | null>(null);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<RntEditionProgress | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const ref = useRef<HTMLDivElement>(null);
  const tRef = useRef(t);
  tRef.current = t;
  useDialogFocus(ref, open);

  // The book list in the UI language (book names); read again only when the language changes.
  useEffect(() => {
    if (!open || !inTauri()) return;
    let alive = true;
    rntEditionApi
      .info(lang)
      .then((i) => {
        if (alive) setInfo(i);
      })
      .catch((e: unknown) => {
        if (alive) setError(errorText(e, tRef.current));
      });
    return () => {
      alive = false;
    };
  }, [open, lang]);

  if (!open) return null;

  const max = info?.maxVerses ?? 0;
  const problem = info ? scopeProblem(info.books, chosen, max) : 'empty';
  const verses = info ? scopeVerses(info.books, chosen) : 0;

  const onClose = () => {
    if (busy) void rntEditionApi.cancel().catch(() => undefined);
    close();
  };

  const save = async () => {
    if (!info || problem) return;
    setError(null);
    setMessage(null);
    const target = await api.pickSaveTarget(format, fileStem(info.books, chosen)).catch((e: unknown) => {
      setError(errorText(e, t));
      return null;
    });
    if (!target) return;
    setBusy(true);
    setProgress(null);
    const unlisten = await rntEditionApi.onProgress(setProgress).catch(() => () => undefined);
    try {
      const saved = await rntEditionApi.exportEdition(buildRequest(chosen, format, lang, layout), target.ticket);
      setMessage(savedText(saved, t));
    } catch (e) {
      setError(rntEditionErrorText(e, t, info.maxVerses));
    } finally {
      unlisten();
      setBusy(false);
      setProgress(null);
    }
  };

  const radio = <V extends string>(name: string, value: V, current: V, label: string, onPick: (v: V) => void) => (
    <label key={value} className="rne-choice">
      <input type="radio" name={name} value={value} checked={current === value} disabled={busy} onChange={() => onPick(value)} />
      {label}
    </label>
  );

  return (
    <div className="backup-backdrop" role="presentation" onMouseDown={(e) => e.target === e.currentTarget && !busy && onClose()}>
      <div ref={ref} className="backup-dialog rne-dialog" role="dialog" aria-modal="true" aria-label={t('rntedition.title')} onKeyDown={(e) => e.key === 'Escape' && onClose()}>
        <h2>
          <BookOpen size={18} aria-hidden /> {t('rntedition.title')}
        </h2>
        <p className="small muted">{t('rntedition.intro')}</p>
        {!info && !error && <p className="small muted">{t('rntedition.loading')}</p>}
        {info && (
          <>
            <fieldset className="rne-books" disabled={busy}>
              <legend>{t('rntedition.books')}</legend>
              <div className="rne-books-head">
                <span className={`small ${problem === 'tooLarge' ? 'error' : 'muted'}`}>{t('rntedition.scope', { books: chosen.length, n: verses, max })}</span>
                {info.wholeNt && (
                  <button type="button" className="rne-link rne-all" onClick={() => setBooks(info.books.map((b) => b.id))}>
                    {t('rntedition.all')}
                  </button>
                )}
                <button type="button" className="rne-link" onClick={() => setBooks([])}>
                  {t('rntedition.none')}
                </button>
              </div>
              <ul className="rne-book-list">
                {info.books.map((b) => (
                  <li key={b.id}>
                    <label className="rne-book">
                      <input type="checkbox" checked={chosen.includes(b.id)} onChange={() => setBooks(toggleBook(chosen, b.id))} data-book={b.id} />
                      <span className="rne-book-name">{b.name}</span>
                      <span className="muted small">{t('rntedition.verses', { n: b.verses })}</span>
                    </label>
                  </li>
                ))}
              </ul>
            </fieldset>
            {problem === 'empty' && <p className="small muted">{t('rntedition.empty')}</p>}
            {problem === 'tooLarge' && <p className="small error rne-too-large">{t('rntedition.tooLarge', { max })}</p>}

            <fieldset className="rne-row" disabled={busy}>
              <legend>{t('rntedition.format')}</legend>
              {radio('rne-format', 'pdf', format, t('rntedition.pdf'), setFormat)}
              {radio('rne-format', 'epub', format, t('rntedition.epub'), setFormat)}
            </fieldset>

            <fieldset className="rne-layout" disabled={busy}>
              <legend>{t('rntedition.layout')}</legend>
              <div className="rne-grid">
                <label>
                  {t('rntedition.fontSize')}
                  <select value={layout.fontSize} onChange={(e) => setLayout({ fontSize: Number(e.target.value) })}>
                    {FONT_SIZES.map((n) => (
                      <option key={n} value={n}>
                        {t('rntedition.pt', { n })}
                      </option>
                    ))}
                  </select>
                </label>
                {format === 'pdf' && (
                  <>
                    <label>
                      {t('rntedition.columns')}
                      <select value={layout.columns} onChange={(e) => setLayout({ columns: e.target.value === '2' ? 2 : 1 })}>
                        <option value={1}>{t('rntedition.oneColumn')}</option>
                        <option value={2}>{t('rntedition.twoColumns')}</option>
                      </select>
                    </label>
                    <label>
                      {t('rntedition.paper')}
                      <select value={layout.paper} onChange={(e) => setLayout({ paper: e.target.value as 'a4' | 'a5' | 'letter' })}>
                        <option value="a4">A4</option>
                        <option value="a5">A5</option>
                        <option value="letter">Letter</option>
                      </select>
                    </label>
                  </>
                )}
                <label>
                  {t('rntedition.verseNumbers')}
                  <select value={layout.verseNumbers} onChange={(e) => setLayout({ verseNumbers: e.target.value as RntVerseNumbers })}>
                    {(['superscript', 'inline', 'none'] as const).map((v) => (
                      <option key={v} value={v}>
                        {t(`rntedition.vn.${v}`)}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
              {info.hasParagraphs && (
                <label className="rne-check">
                  <input type="checkbox" checked={layout.paragraphs} onChange={(e) => setLayout({ paragraphs: e.target.checked })} />
                  {t('rntedition.paragraphs')}
                </label>
              )}
              {info.hasHeadings && (
                <label className="rne-check">
                  <input type="checkbox" checked={layout.headings} onChange={(e) => setLayout({ headings: e.target.checked })} />
                  {t('rntedition.headings')}
                </label>
              )}
              {info.hasNotes && (
                <div className="rne-notes" role="radiogroup" aria-label={t('rntedition.notes')}>
                  <span className="rne-notes-label">{t('rntedition.notes')}</span>
                  {(['footnotes', 'endnotes', 'none'] as const).map((v) =>
                    radio<RntNotePlacement>('rne-notes', v, layout.notes, t(`rntedition.notes.${v}`), (notes) => setLayout({ notes })),
                  )}
                </div>
              )}
              {info.hasPreface && (
                <label className="rne-check">
                  <input type="checkbox" className="rne-preface" checked={layout.preface} onChange={(e) => setLayout({ preface: e.target.checked })} />
                  {t('rntedition.preface')}
                </label>
              )}
              {!info.hasIntros && <p className="small muted">{t('rntedition.noIntros')}</p>}
            </fieldset>
            <p className="small muted rne-attribution">{t('rntedition.attribution', { attribution: info.meta.attribution || info.meta.title })}</p>
          </>
        )}
        {busy && (
          <div className="rne-progress" role="status">
            <progress value={progress && progress.total > 0 ? progress.done : undefined} max={progress?.total || undefined} />
            <span className="small">{progress ? progressText(progress, t) : t('rntedition.loading')}</span>
          </div>
        )}
        {message && <p className="rne-success small">{message}</p>}
        {error && <p className="error small">{error}</p>}
        <div className="backup-actions end">
          {busy ? (
            <button type="button" className="rne-cancel" onClick={() => void rntEditionApi.cancel().catch(() => undefined)}>
              {t('rntedition.cancel')}
            </button>
          ) : (
            <button type="button" onClick={onClose}>
              {t('rntedition.close')}
            </button>
          )}
          <button type="button" className="primary rne-primary" disabled={busy || !info || problem !== null} onClick={() => void save()}>
            {t('rntedition.save')}
          </button>
        </div>
      </div>
    </div>
  );
}
