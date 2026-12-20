/**
 * Run sheet pane of the sermon editor (FEATURES A5): built from the outline in one click, then
 * edited like a list — kind, title, planned duration, order, own cues (song, prayer, reading,
 * announcement …) — with the running clock (from the start time of the service when one is set)
 * and the total against the target. It makes the slides of the run sheet (the run follows them
 * while presenting) and opens the teleprompter.
 */
import { useState } from 'react';
import { ArrowDown, ArrowUp, ListChecks, MonitorPlay, Plus, Presentation, Radio, RefreshCw, Star, X } from 'lucide-react';
import { api, inTauri, type VersionInfo } from '../../ipc/api';
import { useSettings, type LinkGroup } from '../../app/store';
import { useT } from '../../app/i18n';
import { errorText } from '../../app/userData';
import { openPanel } from '../../app/workspaceApi';
import { useSlides } from '../slides/store';
import { newDeck, type PassageInput } from '../slides/deck';
import { loadPassages } from '../slides/build';
import { useRun } from '../prompter/run';
import '../prompter/texts';
import '../../live/content/sendTexts';
import type { SermonDoc } from './model';
import { clock, minutes, targetStatus } from './timing';
import {
  CUE_KINDS,
  addCue,
  buildRunSheet,
  mergeRunSheet,
  moveCue,
  parseDuration,
  removeCue,
  runningClock,
  setStart,
  timeOfDay,
  updateCue,
  type CueKind,
  type RunSheet,
} from './runsheet';
import { runSheetRanges, slidesFromRunSheet } from './runSlides';

export interface RunSheetPaneProps {
  doc: SermonDoc;
  title: string;
  /** The sermon document shown (`docId` of the editor). */
  docId: number;
  wpm: number;
  words: ReadonlyMap<string, number | null>;
  versions: VersionInfo[];
  group: LinkGroup | null;
  setDoc: (update: (doc: SermonDoc) => SermonDoc) => void;
  /** A tool action: one undo entry of its own (`useTypedDocument().step`). */
  step: (update: (doc: SermonDoc) => SermonDoc) => void;
  flush: () => Promise<void>;
  onClose: () => void;
}

export function RunSheetPane({ doc, title, docId, wpm, words, versions, group, setDoc, step, flush, onClose }: RunSheetPaneProps) {
  const t = useT();
  const uiLang = useSettings((s) => s.uiLang);
  const [newKind, setNewKind] = useState<CueKind>('song');
  const [message, setMessage] = useState<{ text: string; error: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const sheet = doc.runSheet;

  const build = () => step((d) => ({ ...d, runSheet: mergeRunSheet(d.runSheet, buildRunSheet(d, wpm, words, uiLang)) }));
  // `edit` for typing into a cue, `act` for a tool action (move, remove, add, a kind).
  const edit = (fn: (s: RunSheet) => RunSheet) => setDoc((d) => (d.runSheet ? { ...d, runSheet: fn(d.runSheet) } : d));
  const act = (fn: (s: RunSheet) => RunSheet) => step((d) => (d.runSheet ? { ...d, runSheet: fn(d.runSheet) } : d));

  const toSlides = async () => {
    if (!sheet) return;
    setBusy(true);
    setMessage(null);
    try {
      await flush();
      const list = versions.length > 0 ? versions : inTauri() ? await api.listVersions() : [];
      const edition = list.find((v) => v.code === doc.version) ?? list.find((v) => v.code === useSettings.getState().defaultVersion);
      if (!edition) throw new Error(t('content.missing'));
      const loaded = new Map<string, PassageInput[]>();
      await Promise.all([...runSheetRanges(sheet)].map(async ([key, range]) => loaded.set(key, await loadPassages([range], edition))));
      const made = slidesFromRunSheet(sheet, title, loaded, (k) => t(`runsheet.kind.${k}`));
      if (made.slides.length === 0) {
        setMessage({ text: t('runsheet.slidesEmpty'), error: true });
        return;
      }
      const deck = newDeck(title, made.slides, Date.now());
      useSlides.getState().setDeck(deck, true);
      useRun.getState().linkDeck(deck.id, made.cueOf, docId);
      openPanel('slides', { group }, { reuse: true });
      setMessage({ text: t('runsheet.slidesDone', { n: made.slides.length }), error: false });
    } catch (e) {
      setMessage({ text: errorText(e, t), error: true });
    } finally {
      setBusy(false);
    }
  };

  const openPrompter = async () => {
    await flush();
    openPanel('prompter', { documentId: docId, nav: Date.now() }, { reuse: true });
  };

  const times = sheet ? runningClock(sheet) : null;
  const status = times ? targetStatus(times.total, doc.targetMin) : null;

  return (
    <section className="sermon-runsheet" aria-label={t('runsheet.title')}>
      <header className="sermon-pane-head">
        <h3>
          <ListChecks size={14} /> {t('runsheet.title')}
        </h3>
        <button type="button" className="icon-btn" title={t('runsheet.close')} aria-label={t('runsheet.close')} onClick={onClose}>
          <X size={14} />
        </button>
      </header>
      {!sheet ? (
        <div className="runsheet-empty">
          <p className="muted small">{t('runsheet.empty')}</p>
          <button type="button" className="sermon-action runsheet-build" onClick={build}>
            <ListChecks size={14} /> {t('runsheet.build')}
          </button>
        </div>
      ) : (
        <>
          <div className="runsheet-toolbar" role="toolbar">
            <button type="button" className="study-add runsheet-rebuild" title={t('runsheet.rebuildHint')} onClick={build}>
              <RefreshCw size={13} /> {t('runsheet.rebuild')}
            </button>
            <label className="sermon-num-field">
              {t('runsheet.start')}
              <StartField value={sheet.start ?? ''} label={t('runsheet.start')} placeholder={t('runsheet.startHint')} onChange={(v) => edit((s) => setStart(s, v))} />
            </label>
            <button type="button" className="sermon-action runsheet-slides" disabled={busy} onClick={() => void toSlides()}>
              <Presentation size={14} /> {t('runsheet.toSlides')}
            </button>
            <button type="button" className="sermon-action runsheet-prompter" onClick={() => void openPrompter()}>
              <MonitorPlay size={14} /> {t('runsheet.openPrompter')}
            </button>
            {inTauri() && (
              <button type="button" className="sermon-action runsheet-live" onClick={() => void flush().then(() => import('../../live/content/sendDocs')).then((m) => m.sermonToLive(doc, sheet, docId, title)).catch((e) => setMessage({ text: errorText(e, t), error: true }))}>
                <Radio size={14} /> {t('live.send.toLive')}
              </button>
            )}
          </div>
          {message && <p className={message.error ? 'error small' : 'muted small'}>{message.text}</p>}
          <ol className="runsheet-cues">
            {sheet.cues.map((c, i) => (
              <li key={c.id} className={`runsheet-cue kind-${c.kind}${c.main ? ' main' : ''}`} data-cue={c.id}>
                <span className="runsheet-at muted small" title={t('runsheet.clock')}>
                  {sheet.start ? timeOfDay(sheet.start, times!.starts[i]!) : clock(times!.starts[i]!)}
                </span>
                <select className="runsheet-kind" value={c.kind} aria-label={t('runsheet.kindLabel')} onChange={(e) => act((s) => updateCue(s, c.id, { kind: e.target.value as CueKind }))}>
                  {CUE_KINDS.map((k) => (
                    <option key={k} value={k}>
                      {t(`runsheet.kind.${k}`)}
                    </option>
                  ))}
                </select>
                <div className="runsheet-main">
                  <input
                    className="runsheet-title"
                    value={c.title}
                    placeholder={t(`runsheet.kind.${c.kind}`)}
                    aria-label={t('runsheet.cueTitle')}
                    onChange={(e) => edit((s) => updateCue(s, c.id, { title: e.target.value }))}
                  />
                  {!c.src && (
                    <textarea
                      className="runsheet-notes"
                      rows={1}
                      value={c.notes ?? ''}
                      placeholder={t('runsheet.notes')}
                      aria-label={t('runsheet.notes')}
                      onChange={(e) => edit((s) => updateCue(s, c.id, { notes: e.target.value }))}
                    />
                  )}
                </div>
                {c.main && <Star size={12} className="runsheet-star" aria-label={t('sermon.mainBadge')} />}
                {c.src && <span className="runsheet-src muted small" title={t('runsheet.fromSermon')}>§</span>}
                <DurationField seconds={c.plannedS} fixed={!!c.fixed} label={t('runsheet.duration')} fixedLabel={t('runsheet.fixed')} bad={t('runsheet.badDuration')} onChange={(v) => edit((s) => updateCue(s, c.id, { plannedS: v }))} />
                <span className="runsheet-tools">
                  <button type="button" className="icon-btn" disabled={i === 0} title={t('runsheet.up')} aria-label={t('runsheet.up')} onClick={() => act((s) => moveCue(s, c.id, -1))}>
                    <ArrowUp size={13} />
                  </button>
                  <button type="button" className="icon-btn" disabled={i === sheet.cues.length - 1} title={t('runsheet.down')} aria-label={t('runsheet.down')} onClick={() => act((s) => moveCue(s, c.id, 1))}>
                    <ArrowDown size={13} />
                  </button>
                  <button type="button" className="icon-btn" title={t('runsheet.remove')} aria-label={t('runsheet.remove')} onClick={() => act((s) => removeCue(s, c.id))}>
                    <X size={13} />
                  </button>
                </span>
              </li>
            ))}
          </ol>
          <div className="runsheet-foot">
            <select value={newKind} aria-label={t('runsheet.addKind')} onChange={(e) => setNewKind(e.target.value as CueKind)}>
              {CUE_KINDS.map((k) => (
                <option key={k} value={k}>
                  {t(`runsheet.kind.${k}`)}
                </option>
              ))}
            </select>
            <button type="button" className="study-add runsheet-add" onClick={() => act((s) => addCue(s, s.cues.length - 1, newKind, t(`runsheet.kind.${newKind}`)).sheet)}>
              <Plus size={13} /> {t('runsheet.add')}
            </button>
            <span className="runsheet-total">
              <strong>{t('runsheet.total', { t: clock(times!.total) })}</strong>
              {sheet.start && <span className="muted small"> · {t('runsheet.end', { time: timeOfDay(sheet.start, times!.total) })}</span>}
              {doc.targetMin && <span className={`sermon-target sermon-target-${status}`}>{t('runsheet.target', { m: doc.targetMin })}</span>}
              {times!.total > 0 && <span className="muted small"> ≈ {minutes(times!.total)} min</span>}
            </span>
          </div>
        </>
      )}
    </section>
  );
}

/** A duration typed as "4" or "4:30", taken on Enter or when leaving the field. */
function DurationField({ seconds, fixed, label, fixedLabel, bad, onChange }: { seconds: number; fixed: boolean; label: string; fixedLabel: string; bad: string; onChange: (s: number) => void }) {
  const [text, setText] = useState<string | null>(null);
  const [error, setError] = useState(false);
  const commit = () => {
    if (text == null) return;
    const s = parseDuration(text);
    if (s == null) {
      setError(true);
      return;
    }
    setError(false);
    setText(null);
    if (s !== seconds || !fixed) onChange(s);
  };
  return (
    <input
      className={`runsheet-duration${fixed ? ' fixed' : ''}${error ? ' invalid' : ''}`}
      value={text ?? clock(seconds)}
      aria-label={label}
      aria-invalid={error}
      title={error ? bad : fixed ? fixedLabel : label}
      onChange={(e) => setText(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === 'Enter') commit();
        if (e.key === 'Escape') {
          setText(null);
          setError(false);
        }
      }}
    />
  );
}

/** Start time of the service ("HH:MM"; empty clears it). */
function StartField({ value, label, placeholder, onChange }: { value: string; label: string; placeholder: string; onChange: (v: string | null) => void }) {
  const [text, setText] = useState<string | null>(null);
  const commit = () => {
    if (text == null) return;
    onChange(text.trim() || null);
    setText(null);
  };
  return (
    <input
      className="runsheet-start"
      aria-label={label}
      value={text ?? value}
      placeholder={placeholder}
      onChange={(e) => setText(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === 'Enter') commit();
      }}
    />
  );
}
