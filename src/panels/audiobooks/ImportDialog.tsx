/**
 * The import of the audiobooks panel (plan 1.0.0 AB3, ADR 0011 point 2): the chosen or dropped
 * files are read in (`audiobooks_stage`, with progress), the preview shows every book that was
 * found (cover, recognition, delivery, problems, what happens to it) and what was left out and
 * why; "Import" commits the choices, "Cancel" discards the preview. Nothing is written before.
 *
 * Files the OS opened with the app or the Downloads watch found (AB5, `openWhenDone`) go on to their
 * book: after an import of exactly one book it opens, and a file already in the library opens its
 * book without an import. After the first successful import the Downloads watch is offered once.
 */
import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { createPortal } from 'react-dom';
import { Check, CircleAlert, FileAudio, Info, Sparkles, X } from 'lucide-react';
import { useDialogFocus } from '../../app/focusTrap';
import { plural, useT } from '../../app/i18n';
import { useSandboxed } from '../../app/sandbox';
import { useSettings } from '../../app/store';
import { useUi } from '../../app/ui';
import { formatBytes, formatDuration, languageName } from '../../app/audio/format';
import { invalidateLibrary } from '../../app/audio/library';
import { audioErrorText, useAudioPrefs } from '../../app/audio/store';
import { offerWatchOnce } from '../../app/audio/watch';
import {
  audiobooksApi,
  catalogCoverUrl,
  inTauri,
  listenAudiobookProgress,
  type AudiobookChoice,
  type AudiobookCommit,
  type AudiobookProgress,
  type AudiobookStage,
  type AudiobookStagedBook,
} from '../../ipc/api';
import { defaultChoices, importBytes, importedBook, knownBook } from './model';
import { Cover } from './ui';
import './panelTexts';

type Phase = { kind: 'reading' } | { kind: 'preview'; stage: AudiobookStage } | { kind: 'committing'; stage: AudiobookStage } | { kind: 'done'; stage: AudiobookStage; result: AudiobookCommit } | { kind: 'failed'; error: string };

interface ImportDialogProps {
  paths: string[];
  /** Open the book afterwards ("Open with", the Downloads watch). */
  openWhenDone?: boolean;
  onClose: () => void;
  /** Shows a book of the library (after the import). */
  onOpenBook: (id: string) => void;
}

export function ImportDialog({ paths, openWhenDone = false, onClose, onOpenBook }: ImportDialogProps) {
  const t = useT();
  const lang = useSettings((s) => s.uiLang);
  const keepDefault = useAudioPrefs((s) => s.keepInPlace);
  const sandboxed = useSandboxed();
  const [phase, setPhase] = useState<Phase>({ kind: 'reading' });
  const [progress, setProgress] = useState<AudiobookProgress | null>(null);
  const [choices, setChoices] = useState<AudiobookChoice[]>([]);
  /** A failed import: the preview stays (the files may be chosen again or the dialog closed). */
  const [commitError, setCommitError] = useState<string | null>(null);
  const box = useRef<HTMLDivElement>(null);
  /** The preview's token until it was committed or discarded. */
  const token = useRef<string | null>(null);
  /** A commit under way owns the token: closing the dialog must not discard what it moves. */
  const committing = useRef(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  useEffect(() => {
    let alive = true;
    let stopProgress: (() => void) | null = null;
    void listenAudiobookProgress((p) => alive && setProgress(p)).then((off) => {
      if (alive) stopProgress = off;
      else off();
    });
    audiobooksApi
      .stage(paths)
      .then((stage) => {
        if (!alive) {
          void audiobooksApi.discard(stage.token).catch(() => undefined);
          return;
        }
        token.current = stage.token;
        const known = openWhenDone ? knownBook(stage) : null;
        if (known) {
          onOpenBook(known);
          onClose();
          return;
        }
        setChoices(defaultChoices(stage, keepDefault && !sandboxed));
        setPhase({ kind: 'preview', stage });
      })
      .catch((e: unknown) => alive && setPhase({ kind: 'failed', error: audioErrorText(e) }));
    return () => {
      alive = false;
      stopProgress?.();
      // Closed without importing: the preview's copies and its token go. While a commit runs they are
      // its own; if it fails after the dialog went, it discards them itself (`commit`).
      if (committing.current) return;
      if (token.current) void audiobooksApi.discard(token.current).catch(() => undefined);
      token.current = null;
    };
    // One dialog reads one set of paths; the preferences count as they were when it opened.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [paths]);

  const busy = phase.kind === 'reading' || phase.kind === 'committing';
  const close = () => {
    if (phase.kind !== 'committing') onClose();
  };
  useDialogFocus(box, true, { onClose: close, modal: true });

  const commit = async (stage: AudiobookStage) => {
    setProgress(null);
    setCommitError(null);
    setPhase({ kind: 'committing', stage });
    committing.current = true;
    try {
      const result = await audiobooksApi.commit(stage.token, choices);
      token.current = null;
      invalidateLibrary();
      if (result.added.length > 0) void offerWatchOnce();
      // The dialog was closed meanwhile (its panel or window): the shelf shows what came in.
      if (!mounted.current) return;
      const book = openWhenDone ? importedBook(result) : null;
      if (book) {
        onOpenBook(book);
        onClose();
        return;
      }
      setPhase({ kind: 'done', stage, result });
    } catch (e) {
      if (!mounted.current) {
        // No preview left to try again from: its copies go, and the failure is said where it can be seen.
        const left = token.current;
        token.current = null;
        if (left) void audiobooksApi.discard(left).catch(() => undefined);
        useUi.getState().showNotice({ text: audioErrorText(e), error: true });
        return;
      }
      setCommitError(audioErrorText(e));
      setPhase({ kind: 'preview', stage });
    } finally {
      committing.current = false;
    }
  };

  const setChoice = (index: number, patch: Partial<AudiobookChoice>) => setChoices((cs) => cs.map((c) => (c.index === index ? { ...c, ...patch } : c)));
  const stage = phase.kind === 'preview' || phase.kind === 'committing' || phase.kind === 'done' ? phase.stage : null;
  const chosen = choices.filter((c) => c.action !== 'skip').length;
  const bytes = stage ? importBytes(stage, choices) : 0;

  return createPortal(
    // a11y-ignore: a click beside the dialog closes it, as Esc does by keyboard
    <div className="ab-modal-backdrop" onMouseDown={close}>
      <div ref={box} className="ab-modal ab-import" role="dialog" aria-modal="true" aria-label={t('audiobooks.import.title')} aria-busy={busy} onMouseDown={(e) => e.stopPropagation()}>
        <header className="ab-modal-head">
          <h2>{t('audiobooks.import.title')}</h2>
          <button type="button" className="ab-icon" onClick={close} disabled={phase.kind === 'committing'} aria-label={t('audiobooks.import.close')}>
            <X size={16} aria-hidden />
          </button>
        </header>

        {phase.kind === 'reading' || phase.kind === 'committing' ? (
          <Working progress={progress} committing={phase.kind === 'committing'} />
        ) : phase.kind === 'failed' ? (
          <div className="ab-modal-body">
            <p className="ab-error" role="alert">
              <CircleAlert size={16} aria-hidden /> {phase.error}
            </p>
          </div>
        ) : phase.kind === 'done' ? (
          <Summary
            stage={phase.stage}
            result={phase.result}
            onOpenBook={(id) => {
              onOpenBook(id);
              onClose();
            }}
          />
        ) : (
          <div className="ab-modal-body">
            {commitError && (
              <p className="ab-error" role="alert">
                <CircleAlert size={16} aria-hidden /> {commitError}
              </p>
            )}
            {phase.stage.books.length === 0 ? (
              <p className="ab-none">{t('audiobooks.import.nothing')}</p>
            ) : (
              <ul className="ab-staged">
                {phase.stage.books.map((b, i) => {
                  const choice = choices.find((c) => c.index === b.index);
                  return choice ? <StagedRow key={b.index} token={phase.stage.token} book={b} choice={choice} index={i} sandboxed={sandboxed} onChange={(patch) => setChoice(b.index, patch)} /> : null;
                })}
              </ul>
            )}
            <Rejected stage={phase.stage} />
          </div>
        )}

        <footer className="ab-modal-foot">
          {phase.kind === 'preview' && phase.stage.books.length > 0 && (
            <span className="ab-modal-note">
              {t(plural('audiobooks.import.chosen', chosen, lang), { n: chosen })}
              {bytes > 0 && <> · {t('audiobooks.import.copies', { size: formatBytes(bytes, lang) })}</>}
            </span>
          )}
          <span className="ab-spacer" />
          {phase.kind === 'done' || phase.kind === 'failed' || (phase.kind === 'preview' && phase.stage.books.length === 0) ? (
            <button type="button" className="ab-btn ab-btn-primary" onClick={onClose}>
              {t('audiobooks.import.done')}
            </button>
          ) : (
            <>
              <button type="button" className="ab-btn" onClick={close} disabled={phase.kind === 'committing'}>
                {t('audiobooks.import.cancel')}
              </button>
              <button type="button" className="ab-btn ab-btn-primary" disabled={phase.kind !== 'preview' || chosen === 0 || !inTauri()} onClick={() => stage && void commit(stage)}>
                {t('audiobooks.import.go')}
              </button>
            </>
          )}
        </footer>
      </div>
    </div>,
    document.body,
  );
}

function Working({ progress, committing }: { progress: AudiobookProgress | null; committing: boolean }) {
  const t = useT();
  const share = progress && progress.total > 0 ? progress.done / progress.total : null;
  const phase = progress?.phase ?? (committing ? 'copy' : 'scan');
  return (
    <div className="ab-modal-body ab-working" role="status" aria-live="polite">
      <span className="ab-working-art" aria-hidden>
        <FileAudio size={26} />
      </span>
      <p className="ab-working-text">{t(`audiobooks.import.phase.${phase}`)}</p>
      <span className={`ab-working-bar${share == null ? ' is-indeterminate' : ''}`} aria-hidden>
        <span style={share == null ? undefined : { width: `${Math.round(share * 100)}%` }} />
      </span>
      {progress && progress.total > 0 && <p className="ab-working-count">{t('audiobooks.import.count', { done: progress.done, total: progress.total })}</p>}
    </div>
  );
}

function useStagedCover(token: string, book: AudiobookStagedBook): string | null {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    if (book.cover !== 'file' || !inTauri()) return;
    let alive = true;
    let made: string | null = null;
    audiobooksApi
      .stagedCover(token, book.index)
      .then((bytes) => {
        if (!alive || bytes.byteLength === 0) return;
        made = URL.createObjectURL(new Blob([bytes]));
        setUrl(made);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
      if (made) URL.revokeObjectURL(made);
    };
  }, [token, book.index, book.cover]);
  if (book.cover === 'catalog' && book.catalogCover) return catalogCoverUrl(book.catalogCover);
  return url;
}

function StagedRow({ token, book, choice, index, sandboxed, onChange }: { token: string; book: AudiobookStagedBook; choice: AudiobookChoice; index: number; sandboxed: boolean; onChange: (patch: Partial<AudiobookChoice>) => void }) {
  const t = useT();
  const lang = useSettings((s) => s.uiLang);
  const cover = useStagedCover(token, book);
  const delivery = book.deliveries[choice.delivery ?? 0] ?? book.deliveries[0];
  const actions: AudiobookChoice['action'][] = book.plan.kind === 'add' ? ['add', 'skip'] : book.plan.kind === 'replace' ? ['replace', 'add', 'skip'] : ['skip'];
  const planText =
    book.plan.kind === 'add' ? t('audiobooks.plan.add') : book.plan.kind === 'replace' ? t('audiobooks.plan.replace', { title: book.plan.title }) : t('audiobooks.plan.duplicate', { title: book.plan.title });
  const skipped = choice.action === 'skip';
  const deliveryLabel = (i: number) => {
    const d = book.deliveries[i]!;
    const what = d.kind === 'complete' ? t('audiobooks.delivery.complete') : t(plural('audiobooks.n.parts', d.names.length, lang), { n: d.names.length });
    return `${what} · ${formatDuration(d.totalMs, lang)} · ${formatBytes(d.sizeBytes, lang)}`;
  };
  return (
    <li className={`ab-staged-row${skipped ? ' is-skipped' : ''}`} style={{ '--i': Math.min(index, 12) } as CSSProperties}>
      <Cover src={cover} title={book.title} className="ab-staged-cover" />
      <div className="ab-staged-main">
        <div className="ab-staged-title">
          <span>{book.title}</span>
          {book.recognizedBy && (
            <span className="ab-badge" title={t(`audiobooks.recog.${book.recognizedBy}`)}>
              <Sparkles size={11} aria-hidden /> {t('audiobooks.recog')}
            </span>
          )}
        </div>
        <div className="ab-staged-meta">
          {[book.author, book.lang ? languageName(book.lang, lang) : null, delivery ? formatDuration(delivery.totalMs, lang) : null, delivery ? t(plural('audiobooks.n.chapters', delivery.chapters, lang), { n: delivery.chapters }) : null]
            .filter(Boolean)
            .join(' · ')}
        </div>
        <p className={`ab-staged-plan is-${book.plan.kind}`}>{planText}</p>
        {book.problems.map((p, i) => (
          <p key={i} className="ab-staged-note is-warn">
            <CircleAlert size={12} aria-hidden />{' '}
            {p.kind === 'gap'
              ? p.disc != null
                ? t('audiobooks.problem.gapDisc', { disc: p.disc, parts: p.missing.join(', ') })
                : t('audiobooks.problem.gap', { parts: p.missing.join(', ') })
              : p.kind === 'duplicate'
                ? t('audiobooks.problem.duplicate', { track: p.track })
                : t('audiobooks.problem.version-mismatch')}
          </p>
        ))}
        {book.heAac && (
          <p className="ab-staged-note">
            <Info size={12} aria-hidden /> {t('audiobooks.heAac')}
          </p>
        )}
        <div className="ab-staged-controls">
          <label className="ab-field">
            <span>{t('audiobooks.import.action')}</span>
            <select value={choice.action} onChange={(e) => onChange({ action: e.target.value as AudiobookChoice['action'] })} disabled={actions.length === 1}>
              {actions.map((a) => (
                <option key={a} value={a}>
                  {t(`audiobooks.import.do.${a}`)}
                </option>
              ))}
            </select>
          </label>
          {book.deliveries.length > 1 && (
            <label className="ab-field">
              <span>{t('audiobooks.import.delivery')}</span>
              <select value={choice.delivery ?? 0} onChange={(e) => onChange({ delivery: Number(e.target.value) })} disabled={skipped}>
                {book.deliveries.map((_, i) => (
                  <option key={i} value={i}>
                    {deliveryLabel(i)}
                  </option>
                ))}
              </select>
            </label>
          )}
          {book.canKeepInPlace && !sandboxed && (
            <label className="ab-check">
              <input type="checkbox" checked={choice.keepInPlace === true} disabled={skipped} onChange={(e) => onChange({ keepInPlace: e.target.checked })} />
              <span>{t('audiobooks.import.keep')}</span>
            </label>
          )}
        </div>
      </div>
    </li>
  );
}

function Rejected({ stage }: { stage: AudiobookStage }) {
  const t = useT();
  const lang = useSettings((s) => s.uiLang);
  const [open, setOpen] = useState(stage.books.length === 0);
  if (stage.rejected.length === 0 && stage.ignored === 0) return null;
  return (
    <section className="ab-rejected">
      {stage.rejected.length > 0 && (
        <>
          <button type="button" className="ab-disclose" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
            <CircleAlert size={13} aria-hidden /> {t(plural('audiobooks.import.rejected', stage.rejected.length, lang), { n: stage.rejected.length })}
          </button>
          {open && (
            <ul className="ab-rejected-list">
              {stage.rejected.map((r, i) => (
                <li key={i}>
                  <span className="ab-rejected-name">{r.name}</span>
                  <span className="ab-rejected-why">{t(`audiobooks.reject.${r.reason}`)}</span>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
      {stage.ignored > 0 && <p className="ab-modal-note">{t(plural('audiobooks.import.ignored', stage.ignored, lang), { n: stage.ignored })}</p>}
    </section>
  );
}

function Summary({ stage, result, onOpenBook }: { stage: AudiobookStage; result: AudiobookCommit; onOpenBook: (id: string) => void }) {
  const t = useT();
  const lang = useSettings((s) => s.uiLang);
  const first = result.added[0] ?? result.replaced[0] ?? null;
  const lines = useMemo(
    () =>
      [
        result.added.length > 0 ? t(plural('audiobooks.import.added', result.added.length, lang), { n: result.added.length }) : null,
        result.replaced.length > 0 ? t(plural('audiobooks.import.replaced', result.replaced.length, lang), { n: result.replaced.length }) : null,
        result.skipped > 0 ? t(plural('audiobooks.import.skipped', result.skipped, lang), { n: result.skipped }) : null,
      ].filter((x): x is string => x != null),
    [result, t, lang],
  );
  const ok = result.failed.length === 0 && (result.added.length > 0 || result.replaced.length > 0);
  return (
    <div className="ab-modal-body ab-summary">
      <span className={`ab-summary-art${ok ? ' is-ok' : ''}`} aria-hidden>
        {ok ? <Check size={28} /> : <CircleAlert size={28} />}
      </span>
      <div className="ab-summary-text" role="status">
        {lines.map((l) => (
          <p key={l}>{l}</p>
        ))}
        {lines.length === 0 && result.failed.length === 0 && <p>{t('audiobooks.import.none')}</p>}
      </div>
      {result.failed.length > 0 && (
        <ul className="ab-failed" role="alert">
          {result.failed.map((f, i) => (
            <li key={i}>
              <strong>{f.title}</strong> – {audioErrorText(f.error)}
            </li>
          ))}
        </ul>
      )}
      {first && stage.books.length > 0 && (
        <button type="button" className="ab-btn" onClick={() => onOpenBook(first)}>
          {t('audiobooks.import.open')}
        </button>
      )}
    </div>
  );
}
