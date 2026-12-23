/**
 * The dialog after a stream or presentation ends (A4), also opened from the preaching log: names
 * the session (title, place), and offers its three outputs — YouTube chapter lines, a description
 * text with the full references, and "Save as verse list" (one undo step). Used by the Live Studio
 * window and the preaching log panel; calls only the commands the Live Studio may call.
 */
import { useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useT } from '../../app/i18n';
import { useSettings } from '../../app/store';
import { errorText } from '../../app/userData';
import { useDialogFocus } from '../../app/focusTrap';
import { preachingApi, type PreachingEntry } from '../../ipc/api';
import { chapterLines, chapters, dateLabel, description, MIN_CHAPTERS } from './chapters';
import './texts';
import './preachinglog.css';

/** Name of the verse list made from an entry: "Stream 16.12.2026", otherwise its title. */
export function verseListName(entry: Pick<PreachingEntry, 'kind' | 'title' | 'heldAt'>, t: (key: string, vars?: Record<string, string | number>) => string, lang: Parameters<typeof dateLabel>[1]): string {
  const date = dateLabel(entry.heldAt, lang);
  return entry.kind === 'stream' ? t('preaching.streamTitle', { date }) : entry.title.trim() || t('preaching.presentationTitle', { date });
}

export function SessionDialog({ entry: initial, onClose, onChange }: { entry: PreachingEntry; onClose: () => void; onChange?: (e: PreachingEntry) => void }) {
  const t = useT();
  const lang = useSettings((s) => s.uiLang);
  const [entry, setEntry] = useState(initial);
  const [title, setTitle] = useState(initial.title);
  const [place, setPlace] = useState(initial.place);
  const [status, setStatus] = useState<{ text: string; error: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const ref = useRef<HTMLDivElement | null>(null);
  useDialogFocus(ref, true, { modal: true, onClose });

  const list = useMemo(() => chapters(entry.marks, lang, t('preaching.intro'), entry.durationS || undefined), [entry, lang, t]);
  const lines = chapterLines(list);
  const text = useMemo(
    () => description({ title: entry.title, place: entry.place, heldAt: entry.heldAt, passages: entry.passages, chapters: list }, lang, { passages: t('preaching.passages'), chapters: t('preaching.chapters') }),
    [entry, list, lang, t],
  );
  const dirty = title.trim() !== entry.title || place.trim() !== entry.place;

  const run = async (f: () => Promise<string | null>) => {
    setBusy(true);
    try {
      const done = await f();
      setStatus(done ? { text: done, error: false } : null);
    } catch (e) {
      setStatus({ text: errorText(e, t), error: true });
    } finally {
      setBusy(false);
    }
  };

  const save = () =>
    run(async () => {
      const next = await preachingApi.update(entry.id, { title: title.trim(), place: place.trim(), heldAt: entry.heldAt });
      setEntry(next);
      setTitle(next.title);
      setPlace(next.place);
      onChange?.(next);
      return t('preaching.saved');
    });

  // A copy blocks nothing else (a clipboard that never answers must not disable the dialog); a
  // refused write is said in the UI language, never as the web view's own message.
  const copy = async (value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setStatus({ text: t('preaching.copied'), error: false });
    } catch {
      setStatus({ text: t('preaching.copyFailed'), error: true });
    }
  };

  const toList = () =>
    run(async () => {
      const name = verseListName(entry, t, lang);
      const created = await preachingApi.verseList(entry.id, name);
      return t('preaching.verseListDone', { name: created.name });
    });

  // In `document.body`: a dock panel is the containing block of fixed elements and cuts them.
  return createPortal(
    <div className="pl-backdrop" role="presentation" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div ref={ref} className="pl-dialog" role="dialog" aria-modal="true" aria-labelledby="pl-dialog-title">
        <h2 id="pl-dialog-title">{t('preaching.dialogTitle')}</h2>
        <p className="pl-muted">{t('preaching.dialogIntro', { n: entry.markCount || entry.marks.length })}</p>
        <form
          className="pl-row"
          onSubmit={(e) => {
            e.preventDefault();
            if (dirty && title.trim()) void save();
          }}
        >
          <label className="pl-field">
            <span>{t('preaching.title')}</span>
            <input value={title} maxLength={200} onChange={(e) => setTitle(e.target.value)} />
          </label>
          <label className="pl-field">
            <span>{t('preaching.place')}</span>
            <input value={place} maxLength={200} onChange={(e) => setPlace(e.target.value)} />
          </label>
          <button type="submit" disabled={busy || !dirty || !title.trim()}>
            {t('preaching.save')}
          </button>
        </form>

        <section className="pl-output" aria-labelledby="pl-chapters">
          <div className="pl-output-head">
            <h3 id="pl-chapters">{t('preaching.youtube')}</h3>
            <button type="button" disabled={busy || lines === ''} onClick={() => void copy(lines)}>
              {t('preaching.copy')}
            </button>
          </div>
          <textarea readOnly rows={Math.min(8, Math.max(3, list.length))} value={lines} aria-labelledby="pl-chapters" spellCheck={false} />
          <p className="pl-muted">{list.length < MIN_CHAPTERS ? t('preaching.tooFew', { n: MIN_CHAPTERS }) : t('preaching.youtubeHint')}</p>
        </section>

        <section className="pl-output" aria-labelledby="pl-description">
          <div className="pl-output-head">
            <h3 id="pl-description">{t('preaching.description')}</h3>
            <button type="button" disabled={busy} onClick={() => void copy(text)}>
              {t('preaching.copy')}
            </button>
          </div>
          <textarea readOnly rows={8} value={text} aria-labelledby="pl-description" spellCheck={false} />
        </section>

        {status && (
          <p className={status.error ? 'pl-status pl-error' : 'pl-status'} role={status.error ? 'alert' : 'status'}>
            {status.text}
          </p>
        )}
        <div className="pl-actions">
          {entry.passages.length === 0 ? (
            <span className="pl-muted">{t('preaching.noPassages')}</span>
          ) : (
            <button type="button" disabled={busy} onClick={() => void toList()}>
              {t('preaching.verseList')}
            </button>
          )}
          <button type="button" className="pl-primary" onClick={onClose}>
            {t('preaching.close')}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
