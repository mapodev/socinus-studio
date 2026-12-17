/**
 * Memory verses (V030-PLAN F5, Logos "Memorization"): decks of Bible verses learnt by heart with
 * spaced repetition (SM-2 of the objection trainer, `../drill/sm2`). Four practice modes: read &
 * reveal, first letters, progressive cloze and typing with a word diff (`practice.ts`).
 *
 * Verse texts are resolved by canon ID through `userApi.resolveQuotes` (so editions with their own
 * versification find the verse; protected passages count against the read throttle) and only
 * displayed: copying is blocked for protected editions, and nothing of the text is stored or
 * exported.
 */
import { confirmStep } from '../../app/confirm';
import './memory.css';
import './texts';
import '../drill/texts';
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { ArrowLeft, Brain, RotateCcw, Trash2 } from 'lucide-react';
import { api, inTauri, userApi, type VersionInfo } from '../../ipc/api';
import { memoryApi, type MemoryVerse } from '../../ipc/memory';
import { useT } from '../../app/i18n';
import { useSettings } from '../../app/store';
import { errorText, useUserData, useUserDataChanged } from '../../app/userData';
import { refText } from '../../app/contextmenu/common';
import { parseReferenceHits } from '../../core/bibleref/query';
import { PanelHeader } from '../PanelHeader';
import type { PanelProps } from '../registry';
import { dayNumber } from '../plans/plans';
import { ALREADY_MS } from './ctxItems';
import { GRADES, previewIntervals, type Grade } from '../drill/sm2';
import {
  clozeHidden,
  CLOZE_LEVELS,
  deckCounts,
  diffWords,
  firstLetters,
  memoryCardState,
  MODES,
  NEW_PER_SESSION,
  sessionQueue,
  statusOf,
  suggestedGrade,
  tokenize,
  toReview,
  type ClozeLevel,
  type Diff,
  type Mode,
} from './practice';
import { FIND_ROOT } from '../../app/find/registry';

/** Deck filter: `null` = all verses, `''` = verses without a deck. */
type DeckFilter = string | null;

/** Passages per `user_resolve_quotes` call (its limit). */
const RESOLVE_CHUNK = 50;
const texts = new Map<string, Promise<string>>();
/** Bound of `texts` (oldest out first): a long session stays small. */
const TEXT_CACHE_MAX = 2000;
const textKey = (v: MemoryVerse) => `${v.version}:${v.canonFrom}-${v.canonTo}`;

/**
 * Text of `v` (empty if the edition lacks the passage), resolved together with the next uncached
 * verses of the session in one call; cached for the app session, failed calls are not cached.
 */
function verseText(v: MemoryVerse, ahead: MemoryVerse[] = []): Promise<string> {
  const wanted = new Map<string, MemoryVerse>();
  for (const x of [v, ...ahead]) {
    if (wanted.size >= RESOLVE_CHUNK) break;
    if (!texts.has(textKey(x))) wanted.set(textKey(x), x);
  }
  if (wanted.size > 0) {
    const batch = [...wanted.values()];
    const resolved = userApi.resolveQuotes(batch.map((x) => ({ type: 'bible', version: x.version, canonFrom: x.canonFrom, canonTo: x.canonTo })));
    batch.forEach((x, i) => {
      const key = textKey(x);
      const text = resolved.then((r) => {
        const q = r[i];
        return !q || q.error ? '' : q.parts.map((p) => p.text.trim()).join(' ');
      });
      texts.set(key, text);
      text.catch(() => texts.delete(key));
    });
  }
  const text = texts.get(textKey(v))!;
  while (texts.size > TEXT_CACHE_MAX) texts.delete(texts.keys().next().value!);
  return text;
}

/** Today's calendar day, updated when the window gets focus and once a minute (past midnight). */
function useToday(): number {
  const [today, setToday] = useState(() => dayNumber(new Date()));
  useEffect(() => {
    const update = () => setToday(dayNumber(new Date()));
    const timer = window.setInterval(update, 60_000);
    window.addEventListener('focus', update);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('focus', update);
    };
  }, []);
  return today;
}

function useVersions(): VersionInfo[] {
  const [versions, setVersions] = useState<VersionInfo[]>([]);
  useEffect(() => {
    if (!inTauri()) return;
    api
      .listVersions()
      .then(setVersions)
      .catch(() => setVersions([]));
  }, []);
  return versions;
}

const label = (versions: VersionInfo[], code: string) => {
  const v = versions.find((x) => x.code === code);
  return v?.short || code;
};

// -------------------------------------------------------------------------------------------------
// Practice session
// -------------------------------------------------------------------------------------------------

interface Summary {
  n: number;
  grades: [number, number, number, number];
}

/** The verse text as the mode shows it before it is revealed. */
function Prompt({ v, text, mode, level }: { v: MemoryVerse; text: string; mode: Mode; level: ClozeLevel }) {
  const t = useT();
  if (mode === 'letters') return <p className="mm-text">{firstLetters(text)}</p>;
  if (mode === 'cloze') {
    const tokens = tokenize(text);
    const hidden = clozeHidden(`${v.version}:${v.canonFrom}-${v.canonTo}`, tokens.filter((x) => x.word).length, level);
    let w = -1;
    return (
      <p className="mm-text">
        {tokens.map((tok, i) => {
          if (!tok.word) return <span key={i}>{tok.text}</span>;
          w++;
          return hidden.has(w) ? (
            <span key={i} className="mm-gap" style={{ width: `${Math.max(2, [...tok.text].length) * 0.62}em` }} role="img" aria-label={t('memory.gap')} />
          ) : (
            <span key={i}>{tok.text}</span>
          );
        })}
      </p>
    );
  }
  return null;
}

function DiffView({ diff }: { diff: Diff }) {
  return (
    <p className="mm-text mm-diff">
      {diff.parts.map((p, i) => {
        const sep = i > 0 ? ' ' : '';
        if (p.kind === 'ok') return <span key={i}>{sep}<span className="mm-ok">{p.expected}</span></span>;
        if (p.kind === 'missing') return <span key={i}>{sep}<span className="mm-missing">{p.expected}</span></span>;
        if (p.kind === 'extra') return <span key={i}>{sep}<del className="mm-extra">{p.typed}</del></span>;
        return (
          <span key={i}>
            {sep}
            <del className="mm-extra">{p.typed}</del> <span className="mm-missing">{p.expected}</span>
          </span>
        );
      })}
    </p>
  );
}

function Session({
  queue,
  practice,
  verses,
  versions,
  mode,
  level,
  onEnd,
}: {
  queue: number[];
  /** Coalescing key of the session's grades (`practice:memory:<session start>`): one undo step. */
  practice: string;
  verses: Map<number, MemoryVerse>;
  versions: VersionInfo[];
  mode: Mode;
  level: ClozeLevel;
  onEnd: (s: Summary) => void;
}) {
  const t = useT();
  const [list, setList] = useState(queue);
  const [pos, setPos] = useState(0);
  const [shown, setShown] = useState(false);
  const [text, setText] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [cloze, setCloze] = useState<ClozeLevel>(level);
  const [typed, setTyped] = useState('');
  const [diff, setDiff] = useState<Diff | null>(null);
  const grades = useRef<Summary['grades']>([0, 0, 0, 0]);
  const states = useRef(new Map(verses));
  const repeated = useRef(new Set<number>());
  const card = useRef<HTMLDivElement>(null);
  const id = list[pos];
  const v = id != null ? states.current.get(id) : undefined;
  const edition = v ? versions.find((x) => x.code === v.version) : undefined;
  const isProtected = edition?.protected ?? true;
  // While typing, the text field keeps the focus; otherwise the card takes it (Space, 1–4).
  const typing = mode === 'type' && !shown && !!text;

  useEffect(() => {
    setShown(false);
    setText(null);
    setError(null);
    setTyped('');
    setDiff(null);
    setCloze(level);
    if (!v) return;
    let alive = true;
    const ahead = list.slice(pos + 1).flatMap((x) => states.current.get(x) ?? []);
    verseText(v, ahead)
      .then((s) => alive && setText(s))
      .catch((e: unknown) => alive && setError(errorText(e, t)));
    return () => {
      alive = false;
    };
    // The same verse may come twice in a row ("again"): `pos` re-runs the effect.
    // eslint-disable-next-line react-hooks/exhaustive-deps -- per card only; a list, level or UI language change must not reset the card being answered
  }, [id, pos]);
  useEffect(() => {
    if ((text != null || error != null) && !typing) card.current?.focus({ preventScroll: true });
  }, [text, error, typing]);

  if (!v) return null;
  const today = dayNumber(new Date());
  const preview = previewIntervals(memoryCardState(v));
  const suggested = diff ? suggestedGrade(diff) : null;

  const advance = (next: number[]) => {
    setList(next);
    if (pos + 1 >= next.length) {
      onEnd({ n: grades.current.reduce((a, b) => a + b, 0), grades: grades.current });
      return;
    }
    setPos(pos + 1);
  };

  const grade = (g: Grade) => {
    if (!shown) return;
    const r = toReview(v, g, today);
    states.current.set(v.id, { ...v, ...r });
    grades.current[g]++;
    memoryApi.grade(v.id, r, practice).catch((e: unknown) => {
      // Not stored: not counted in the summary.
      grades.current[g]--;
      setError(errorText(e, t));
    });
    // A forgotten verse comes once more at the end of the round.
    const again = g === 0 && !repeated.current.has(v.id);
    if (again) repeated.current.add(v.id);
    advance(again ? [...list, v.id] : list);
  };

  const check = () => {
    if (text == null) return;
    setDiff(diffWords(text, typed));
    setShown(true);
  };

  const onKey = (e: ReactKeyboardEvent) => {
    if (e.target instanceof Element && e.target.closest('input, textarea, select, [contenteditable="true"]')) return;
    if (e.key === ' ' && !shown && mode !== 'type') {
      e.preventDefault();
      setShown(true);
    } else if (shown && ['1', '2', '3', '4'].includes(e.key)) {
      e.preventDefault();
      grade((Number(e.key) - 1) as Grade);
    }
  };
  const block = (e: { preventDefault: () => void }) => {
    if (isProtected) e.preventDefault();
  };

  return (
    <div className="mm-card" ref={card} tabIndex={-1} onKeyDown={onKey} onCopy={block} onCut={block}>
      <div className="mm-progress">
        <span>{t('memory.progress', { i: pos + 1, n: list.length })}</span>
        <span
          className="mm-bar"
          role="progressbar"
          aria-label={t('memory.progressLabel')}
          aria-valuemin={1}
          aria-valuemax={list.length}
          aria-valuenow={pos + 1}
        >
          <span style={{ width: `${((pos + 1) / Math.max(1, list.length)) * 100}%` }} />
        </span>
        <button type="button" className="mm-link" onClick={() => advance(list)}>
          {t('memory.skip')}
        </button>
      </div>
      <h2 className="mm-ref">
        {refText(v.canonFrom, v.canonTo)} <span className="mm-ver">{label(versions, v.version)}</span>
      </h2>
      {error && <p className="error">{error}</p>}
      {text == null && !error && <p className="muted">{t('memory.loading')}</p>}
      {text === '' && <p className="muted">{t('memory.textMissing')}</p>}
      {text && (
        <div className={`mm-verse${isProtected ? ' protected' : ''}`} lang={edition?.lang} dir="auto">
          {!shown && <Prompt v={v} text={text} mode={mode} level={cloze} />}
          {shown && (diff ? <DiffView diff={diff} /> : <p className="mm-text">{text}</p>)}
          {shown && diff && <p className="muted small">{t('memory.result', { correct: diff.correct, total: diff.total })}</p>}
        </div>
      )}
      {text && mode === 'type' && !shown && (
        <>
          <textarea
            className="mm-type"
            aria-label={t('memory.typeHere')}
            rows={4}
            lang={edition?.lang}
            dir="auto"
            maxLength={text.length * 4 + 20}
            value={typed}
            placeholder={t('memory.typeHere')}
            spellCheck={false}
            autoFocus
            onChange={(e) => setTyped(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
                e.preventDefault();
                check();
              }
            }}
          />
          <div className="mm-row">
            <button type="button" className="mm-btn primary" onClick={check}>
              {t('memory.check')}
            </button>
          </div>
        </>
      )}
      {text && mode !== 'type' && !shown && (
        <div className="mm-row">
          <button type="button" className="mm-btn primary" onClick={() => setShown(true)}>
            {t('memory.show')}
          </button>
          {mode === 'cloze' && cloze < 100 && (
            <button type="button" className="mm-btn" onClick={() => setCloze(CLOZE_LEVELS[CLOZE_LEVELS.indexOf(cloze) + 1] ?? 100)}>
              {t('memory.showMore')}
            </button>
          )}
          <span className="muted small">{t('memory.keys')}</span>
        </div>
      )}
      {shown && (
        <div className="mm-grades" role="group" aria-label={t('memory.gradeGroup')}>
          {GRADES.map((g) => (
            <button key={g} type="button" className={`mm-grade g${g}${suggested === g ? ' suggested' : ''}`} onClick={() => grade(g)}>
              <span>{t(`drill.grade.${g}`)}</span>
              <span className="mm-ivl">{t('drill.days', { n: preview[g] })}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

// -------------------------------------------------------------------------------------------------
// Overview
// -------------------------------------------------------------------------------------------------

function AddForm({ versions, decks, deck, onAdded }: { versions: VersionInfo[]; decks: string[]; deck: DeckFilter; onAdded: (msg: string) => void }) {
  const t = useT();
  const lang = useSettings((s) => s.uiLang);
  const defaultVersion = useSettings((s) => s.defaultVersion);
  const [ref, setRef] = useState('');
  const [version, setVersion] = useState(defaultVersion);
  const [deckName, setDeckName] = useState(deck ?? '');
  const [error, setError] = useState<string | null>(null);
  useEffect(() => setDeckName(deck ?? ''), [deck]);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    const hit = parseReferenceHits(ref, lang)[0]?.ref;
    if (!hit || hit.verseFrom == null) return setError(t('memory.add.bad'));
    const { canonFrom, canonTo } = hit;
    if (Math.floor(canonFrom / 1000) !== Math.floor(canonTo / 1000) || canonTo - canonFrom >= 30) return setError(t('memory.add.tooLong'));
    memoryApi
      .add({ type: 'bible', canonFrom, canonTo }, version, deckName.trim(), dayNumber(new Date()))
      .then((v) => {
        setRef('');
        // A passage already in the deck comes back unchanged, with its old creation time.
        const already = v.createdAt < Date.now() - ALREADY_MS;
        onAdded(t(already ? 'memory.already' : 'memory.added', { ref: refText(canonFrom, canonTo) }));
      })
      .catch((err: unknown) => setError(errorText(err, t)));
  };

  return (
    <form className="mm-add" onSubmit={submit}>
      <h3>{t('memory.add.title')}</h3>
      <div className="mm-fields">
        <label>
          <span>{t('memory.add.ref')}</span>
          <input value={ref} placeholder={t('memory.add.refHint')} onChange={(e) => setRef(e.target.value)} />
        </label>
        <label>
          <span>{t('memory.add.version')}</span>
          <select value={version} onChange={(e) => setVersion(e.target.value)}>
            {!versions.some((v) => v.code === version) && <option value={version}>{version}</option>}
            {versions.map((v) => (
              <option key={v.code} value={v.code}>
                {v.short || v.code} · {v.title}
              </option>
            ))}
          </select>
        </label>
        <label>
          <span>{t('memory.add.deck')}</span>
          <input value={deckName} list="mm-decks" maxLength={80} onChange={(e) => setDeckName(e.target.value)} />
          <datalist id="mm-decks">
            {decks.filter(Boolean).map((d) => (
              <option key={d} value={d} />
            ))}
          </datalist>
        </label>
        <button type="submit" className="mm-btn primary" disabled={!ref.trim()}>
          {t('memory.add.button')}
        </button>
      </div>
      {error && <p className="error small">{error}</p>}
    </form>
  );
}

export function MemoryPanel(props: PanelProps) {
  const t = useT();
  const versions = useVersions();
  const { data, error } = useUserData(() => (inTauri() ? memoryApi.list() : Promise.resolve([])), ['memory'], []);
  const all = useMemo(() => data ?? [], [data]);
  const [deck, setDeck] = useState<DeckFilter>(null);
  const [mode, setMode] = useState<Mode>('reveal');
  const [level, setLevel] = useState<ClozeLevel>(50);
  const [newLimit, setNewLimit] = useState(NEW_PER_SESSION);
  const [session, setSession] = useState<{ queue: number[]; practice: string } | null>(null);
  const [summary, setSummary] = useState<Summary | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const today = useToday();
  // Undo/redo or a restore changes everything: a running session would show stale states.
  useUserDataChanged(['memory'], (area) => {
    if (area === 'all') setSession(null);
  });

  const counts = useMemo(() => deckCounts(all, today), [all, today]);
  const decks = useMemo(() => [...counts.keys()].sort((a, b) => (a === '' ? 1 : b === '' ? -1 : a.localeCompare(b))), [counts]);
  const shown = deck == null ? all : all.filter((v) => v.deck === deck);
  const queue = sessionQueue(shown, today, newLimit);
  const waitingNew = shown.filter((v) => v.lastDay == null).length - Math.min(newLimit, shown.filter((v) => v.lastDay == null).length);
  const total = deckCounts(all.map((v) => ({ ...v, deck: '' })), today).get('') ?? { total: 0, due: 0, fresh: 0, learned: 0 };
  const byId = useMemo(() => new Map(all.map((v) => [v.id, v])), [all]);
  useEffect(() => {
    if (deck != null && !counts.has(deck)) setDeck(null);
  }, [counts, deck]);

  const remove = useCallback((id: number) => void memoryApi.remove([id]).catch((e: unknown) => setMessage(errorText(e, t))), [t]);
  const reset = async () => {
    if (!(await confirmStep(t(deck == null ? 'memory.reset.confirmAll' : 'memory.reset.confirm')))) return;
    void memoryApi.reset(deck, today).catch((e: unknown) => setMessage(errorText(e, t)));
  };

  const deckButton = (d: DeckFilter, c: { due: number; fresh: number; learned: number }) => (
    <button key={d ?? '\u0000all'} type="button" className="mm-deck" aria-pressed={deck === d} onClick={() => setDeck(d)}>
      <span className="mm-deck-name">{d == null ? t('memory.deck.all') : d || t('memory.deck.none')}</span>
      <span className="mm-deck-counts">{t('memory.counts', { due: c.due, fresh: c.fresh, learned: c.learned })}</span>
    </button>
  );

  return (
    <div className="panel memory">
      <PanelHeader props={props}>
        <Brain size={15} aria-hidden />
        <span className="panel-title">{t('panel.memory')}</span>
      </PanelHeader>
      <div className="mm-scroll" {...FIND_ROOT}>
        <div className="mm-wrap">
          {session ? (
            <>
              <button type="button" className="mm-link" onClick={() => setSession(null)}>
                <ArrowLeft size={14} /> {t('memory.back')}
              </button>
              <Session
                key={session.practice}
                queue={session.queue}
                practice={session.practice}
                verses={byId}
                versions={versions}
                mode={mode}
                level={level}
                onEnd={(s) => {
                  setSession(null);
                  setSummary(s);
                }}
              />
            </>
          ) : (
            <>
              <p className="mm-intro">{t('memory.intro')}</p>
              {error != null && <p className="error">{errorText(error, t)}</p>}
              {summary && (
                <div className="mm-notice" role="status">
                  <strong>{t('memory.summary.title')}</strong> · {t(summary.n === 1 ? 'memory.summary.one' : 'memory.summary', { n: summary.n })}
                  <br />
                  {t('memory.summary.grades', { g0: summary.grades[0], g1: summary.grades[1], g2: summary.grades[2], g3: summary.grades[3] })}
                  <br />
                  <span className="muted small">{t('memory.summary.undo')}</span>
                </div>
              )}
              {message && <p className="mm-notice" role="status">{message}</p>}
              {all.length > 0 && (
                <section>
                  <h3>{t('memory.decks')}</h3>
                  <div className="mm-decks">
                    {deckButton(null, total)}
                    {decks.map((d) => deckButton(d, counts.get(d)!))}
                  </div>
                  <div className="mm-options">
                    <div className="mm-modes" role="group" aria-label={t('memory.mode')}>
                      {MODES.map((m) => (
                        <button key={m} type="button" className="mm-btn" aria-pressed={mode === m} onClick={() => setMode(m)}>
                          {t(`memory.mode.${m}`)}
                        </button>
                      ))}
                    </div>
                    {mode === 'cloze' && (
                      <label className="mm-level">
                        <span>{t('memory.cloze')}</span>
                        <select value={level} onChange={(e) => setLevel(Number(e.target.value) as ClozeLevel)}>
                          {CLOZE_LEVELS.map((l) => (
                            <option key={l} value={l}>
                              {l} %
                            </option>
                          ))}
                        </select>
                      </label>
                    )}
                  </div>
                  <div className="mm-row">
                    <button
                      type="button"
                      className="mm-btn primary"
                      disabled={queue.length === 0}
                      onClick={() => {
                        setSummary(null);
                        setMessage(null);
                        setSession({ queue, practice: `practice:memory:${Date.now()}` });
                      }}
                    >
                      {t('memory.start', { n: queue.length })}
                    </button>
                    {waitingNew > 0 && (
                      <button type="button" className="mm-btn" onClick={() => setNewLimit((n) => n + NEW_PER_SESSION)}>
                        {t('memory.moreNew')}
                      </button>
                    )}
                    <button type="button" className="mm-btn" onClick={reset}>
                      <RotateCcw size={13} aria-hidden /> {t('memory.reset')}
                    </button>
                  </div>
                  {queue.length === 0 && <p className="muted">{t('memory.nothing')}</p>}
                </section>
              )}
              <AddForm versions={versions} decks={decks} deck={deck} onAdded={setMessage} />
              {all.length === 0 && data != null && <p className="muted">{t('memory.empty')}</p>}
              {shown.length > 0 && (
                <ul className="mm-list">
                  {shown.map((v) => {
                    const s = statusOf(v, today);
                    const days = v.dueDay - today;
                    return (
                      <li key={v.id}>
                        <span className="mm-list-ref">{refText(v.canonFrom, v.canonTo)}</span>
                        <span className="mm-ver">{label(versions, v.version)}</span>
                        {deck == null && v.deck && <span className="mm-tag">{v.deck}</span>}
                        <span className={`mm-status ${s}`}>{t(`memory.status.${s}${days === 1 && s !== 'new' && s !== 'due' ? '.one' : ''}`, { n: days })}</span>
                        <button type="button" className="mm-icon" title={t('memory.remove')} aria-label={t('memory.remove')} onClick={() => remove(v.id)}>
                          <Trash2 size={13} aria-hidden />
                        </button>
                      </li>
                    );
                  })}
                </ul>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
