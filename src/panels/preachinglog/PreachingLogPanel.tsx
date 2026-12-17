/**
 * Preaching log (FEATURES N20) with the session log of streams and presentations (A4): every
 * sermon, stream and presentation with date, title, place and passages, newest first; search by
 * passage ("Röm 8" finds every entry that used a verse of Romans 8); own entries by hand; for a
 * recorded session the outputs dialog (YouTube chapters, description, verse list). Every change is
 * one undoable action (Rust). References and titles only, never text.
 *
 * Params: `entryId` (+ `nav`) opens the outputs dialog of that entry (after a presentation ends).
 */
import { useEffect, useState } from 'react';
import { useT, type UiLang } from '../../app/i18n';
import { useSettings } from '../../app/store';
import { errorText, useUserData } from '../../app/userData';
import { refAttrs } from '../../app/RefHoverCard';
import { preachingApi, type CanonSpan, type PreachingEntry } from '../../ipc/api';
import { PanelHeader } from '../PanelHeader';
import type { PanelProps } from '../registry';
import { dateLabel, passageLabel } from './chapters';
import { parseSpans } from './passages';
import { RepeatHint } from './RepeatHint';
import { SessionDialog } from './SessionDialog';
import './texts';
import './preachinglog.css';
import { FIND_ROOT } from '../../app/find/registry';

/** `YYYY-MM-DD` of a time in local time (for `<input type="date">`). */
export function dayInput(ms: number): string {
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** Local noon of a `YYYY-MM-DD` day (noon: the same day in every nearby time zone), `null` if invalid. */
export function dayMs(value: string): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!m) return null;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 12);
  return Number.isNaN(d.getTime()) ? null : d.getTime();
}

function refsLine(passages: readonly CanonSpan[], lang: UiLang): string {
  return passages.map((p) => passageLabel(p, lang)).filter(Boolean).join('; ');
}

export function PreachingLogPanel(props: PanelProps) {
  const t = useT();
  const lang = useSettings((s) => s.uiLang);
  const [query, setQuery] = useState('');
  const [spans, setSpans] = useState<CanonSpan[]>([]);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [message, setMessage] = useState<{ text: string; error: boolean } | null>(null);
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<number | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<number | null>(null);
  const [open, setOpen] = useState<PreachingEntry | null>(null);
  const key = spans.map(([a, b]) => `${a}-${b}`).join(',');
  const page = useUserData(() => preachingApi.list(spans), ['preaching'], [key]);
  const entries = page.data?.entries ?? [];
  const total = page.data?.total ?? 0;

  // Opened for one entry (a presentation just ended): its outputs dialog.
  const paramEntry = (props.params.entryId as number | null | undefined) ?? null;
  const nav = props.params.nav as number | undefined;
  useEffect(() => {
    if (paramEntry == null) return;
    let alive = true;
    preachingApi
      .get(paramEntry)
      .then((e) => alive && setOpen(e))
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [paramEntry, nav]);

  const act = async (f: () => Promise<string | null>) => {
    try {
      const done = await f();
      setMessage(done ? { text: done, error: false } : null);
    } catch (e) {
      setMessage({ text: errorText(e, t), error: true });
    }
  };

  const search = () => {
    const parsed = parseSpans(query, lang);
    if (query.trim() && parsed.length === 0) {
      setSearchError(t('preaching.badPassage'));
      return;
    }
    setSearchError(null);
    setSpans(parsed);
  };

  const showOutputs = (id: number) =>
    act(async () => {
      setOpen(await preachingApi.get(id));
      return null;
    });
  const remove = (id: number) =>
    act(async () => {
      await preachingApi.delete(id);
      setConfirmDelete(null);
      return null;
    });

  return (
    <div className="panel pl-panel">
      <PanelHeader props={props}>
        <span className="panel-title">{t('panel.preachinglog')}</span>
        <button type="button" className="pl-primary" aria-expanded={adding} onClick={() => setAdding((a) => !a)}>
          {t('preaching.add')}
        </button>
      </PanelHeader>
      <div className="pl-body" {...FIND_ROOT}>
        <form
          className="pl-search"
          role="search"
          onSubmit={(e) => {
            e.preventDefault();
            search();
          }}
        >
          <input value={query} placeholder={t('preaching.search')} aria-label={t('preaching.search')} onChange={(e) => setQuery(e.target.value)} />
          {spans.length > 0 && (
            <button
              type="button"
              onClick={() => {
                setQuery('');
                setSpans([]);
                setSearchError(null);
              }}
            >
              {t('preaching.searchClear')}
            </button>
          )}
        </form>
        {searchError && (
          <p className="pl-error" role="alert">
            {searchError}
          </p>
        )}
        {message && (
          <p className={message.error ? 'pl-status pl-error' : 'pl-status'} role={message.error ? 'alert' : 'status'}>
            {message.text}
          </p>
        )}
        {adding && (
          <EntryForm
            onCancel={() => setAdding(false)}
            onSubmit={(v) =>
              act(async () => {
                await preachingApi.save({ heldAt: v.heldAt, durationS: 0, kind: 'manual', title: v.title, place: v.place, passages: v.passages, marks: [] });
                setAdding(false);
                return t('preaching.saved');
              })
            }
          />
        )}
        {page.error != null && <p className="pl-error">{errorText(page.error, t)}</p>}
        {page.data && entries.length === 0 && (
          <p className="pl-muted">{spans.length > 0 ? t('preaching.noHits', { ref: refsLine(spans, lang) }) : t('preaching.empty')}</p>
        )}
        {entries.length > 0 && (
          <p className="pl-muted" aria-live="polite">
            {total > entries.length ? t('preaching.shown', { shown: entries.length, total }) : t('preaching.count', { n: total })}
          </p>
        )}
        <ul className="pl-list">
          {entries.map((e) => (
            <li key={e.id} className="pl-entry">
              {editing === e.id ? (
                <EntryForm
                  entry={e}
                  onCancel={() => setEditing(null)}
                  onSubmit={(v) =>
                    act(async () => {
                      await preachingApi.update(e.id, { title: v.title, place: v.place, heldAt: v.heldAt, passages: v.passages });
                      setEditing(null);
                      return t('preaching.saved');
                    })
                  }
                />
              ) : (
                <>
                  <div className="pl-entry-head">
                    <span className="pl-entry-title">{e.title}</span>
                    <span className="pl-kind">{t(`preaching.kind.${e.kind}`)}</span>
                    <span className="pl-muted">{[dateLabel(e.heldAt, lang), e.place].filter(Boolean).join(' · ')}</span>
                  </div>
                  {e.passages.length > 0 && (
                    <p className="pl-refs">
                      {e.passages.map((p, i) => (
                        <span key={`${p[0]}-${p[1]}`} {...refAttrs(p[0], p[1])}>
                          {i > 0 ? '; ' : ''}
                          {passageLabel(p, lang)}
                        </span>
                      ))}
                    </p>
                  )}
                  <div className="pl-entry-actions">
                    {e.markCount > 0 && <span className="pl-muted">{t('preaching.marks', { n: e.markCount })}</span>}
                    {(e.markCount > 0 || e.passages.length > 0) && (
                      <button type="button" onClick={() => void showOutputs(e.id)}>
                        {t('preaching.outputs')}
                      </button>
                    )}
                    <button type="button" onClick={() => setEditing(e.id)}>
                      {t('preaching.edit')}
                    </button>
                    {confirmDelete === e.id ? (
                      <button type="button" className="pl-danger" onClick={() => void remove(e.id)} onBlur={() => setConfirmDelete(null)}>
                        {t('preaching.deleteConfirm')}
                      </button>
                    ) : (
                      <button type="button" onClick={() => setConfirmDelete(e.id)}>
                        {t('preaching.delete')}
                      </button>
                    )}
                  </div>
                </>
              )}
            </li>
          ))}
        </ul>
      </div>
      {open && <SessionDialog key={open.id} entry={open} onClose={() => setOpen(null)} />}
    </div>
  );
}

interface FormValue {
  title: string;
  place: string;
  heldAt: number;
  passages: CanonSpan[];
}

/** A new or edited entry: title, date, place, passages (with the duplicate-passage hint). */
function EntryForm({ entry, onSubmit, onCancel }: { entry?: PreachingEntry; onSubmit: (v: FormValue) => void; onCancel: () => void }) {
  const t = useT();
  const lang = useSettings((s) => s.uiLang);
  const [title, setTitle] = useState(entry?.title ?? '');
  const [place, setPlace] = useState(entry?.place ?? '');
  const [day, setDay] = useState(dayInput(entry?.heldAt ?? Date.now()));
  const [refs, setRefs] = useState(entry ? refsLine(entry.passages, lang) : '');
  const [error, setError] = useState<string | null>(null);
  const passages = parseSpans(refs, lang);

  const submit = () => {
    const heldAt = dayMs(day);
    if (heldAt === null) return setError(t('preaching.date'));
    if (refs.trim() && passages.length === 0) return setError(t('preaching.badPassage'));
    if (!entry && passages.length === 0) return setError(t('preaching.badPassage'));
    setError(null);
    onSubmit({ title: title.trim(), place: place.trim(), heldAt, passages: passages.length > 0 || !entry ? passages : entry.passages });
  };

  return (
    <form
      className="pl-form"
      aria-label={entry ? t('preaching.edit') : t('preaching.add')}
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      <div className="pl-row">
        <label className="pl-field">
          <span>{t('preaching.title')}</span>
          <input value={title} maxLength={200} required onChange={(e) => setTitle(e.target.value)} />
        </label>
        <label className="pl-field">
          <span>{t('preaching.date')}</span>
          <input type="date" value={day} required onChange={(e) => setDay(e.target.value)} />
        </label>
        <label className="pl-field">
          <span>{t('preaching.place')}</span>
          <input value={place} maxLength={200} onChange={(e) => setPlace(e.target.value)} />
        </label>
      </div>
      <label className="pl-field">
        <span>{t('preaching.passages')}</span>
        <input value={refs} placeholder={t('preaching.passagesInput')} onChange={(e) => setRefs(e.target.value)} />
      </label>
      <RepeatHint ranges={passages} exclude={entry?.id ?? null} />
      {error && (
        <p className="pl-error" role="alert">
          {error}
        </p>
      )}
      <div className="pl-actions">
        <button type="button" onClick={onCancel}>
          {t('preaching.cancel')}
        </button>
        <button type="submit" className="pl-primary" disabled={!title.trim()}>
          {t('preaching.save')}
        </button>
      </div>
    </form>
  );
}
