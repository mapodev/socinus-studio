/**
 * Vocabulary part of the trainer (FEATURES N13): decks from a frequency band, the current chapter
 * or book, a verse list or the looked-up words; a session of due and new cards with self-grading
 * (SM-2, `scheduler.ts`). Keyboard: Space shows the meaning, 1–4 grade.
 */
import { useEffect, useMemo, useRef, useState, type FormEvent, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { ArrowLeft, BookOpen, Trash2 } from 'lucide-react';
import { inTauri, trainerApi, userApi, type Collection, type DeckSpec, type DeckWords, type Testament, type TrainerDeck, type TrainerState, type VocabCard } from '../../ipc/api';
import type { WordListEntry } from '../../ipc/wordlist';
import { useT } from '../../app/i18n';
import { useLinks, useSettings, type LinkGroup } from '../../app/store';
import { errorText } from '../../app/userData';
import { confirmStep } from '../../app/confirm';
import { openWord } from '../../app/workspaceApi';
import { bookName } from '../../core/bibleref';
import { parseSpans } from '../preachinglog/passages';
import { dayNumber } from '../plans/plans';
import { buildQueue, cardKey, deckStats, GRADES, newCardsFor, previewIntervals, reviewCard, reviewsOn, type Grade } from './scheduler';

type SourceKind = 'frequency' | 'chapter' | 'book' | 'verses' | 'lookups';
const SOURCES: readonly SourceKind[] = ['frequency', 'chapter', 'book', 'verses', 'lookups'];

/** Whole number ≥ 1, or null for an empty field; `invalid` for anything else. */
export function wholeNumber(s: string): { value: number | null; invalid: boolean } {
  const v = s.trim();
  if (!v) return { value: null, invalid: false };
  const n = Number(v);
  return Number.isInteger(n) && n >= 1 ? { value: n, invalid: false } : { value: null, invalid: true };
}

const lemmaLang = (t: Testament) => (t === 'NT' ? 'grc' : 'hbo');

/** Words of a deck, loaded once per deck version, UI language and number of looked-up words. */
function useDeckWords(deck: TrainerDeck | null, lookups: number): { words: DeckWords | null; error: string | null } {
  const t = useT();
  const lang = useSettings((s) => s.uiLang);
  const [words, setWords] = useState<DeckWords | null>(null);
  const [error, setError] = useState<string | null>(null);
  const cache = useRef(new Map<string, DeckWords>());
  const key = deck ? `${deck.id}:${deck.updatedAt}:${lang}:${deck.spec.kind === 'lookups' ? lookups : 0}` : '';
  useEffect(() => {
    setError(null);
    if (!deck || !inTauri()) return setWords(null);
    const hit = cache.current.get(key);
    if (hit) return setWords(hit);
    setWords(null);
    let live = true;
    trainerApi
      .deckWords(deck.spec, lang)
      .then((w) => {
        cache.current.set(key, w);
        if (live) setWords(w);
      })
      .catch((e: unknown) => live && setError(errorText(e, t)));
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `key` covers the deck by value
  }, [key, t]);
  return { words, error };
}

function NewDeck({ lookups, onCreated }: { lookups: number; onCreated: (d: TrainerDeck) => void }) {
  const t = useT();
  const lang = useSettings((s) => s.uiLang);
  const passage = useLinks((s) => s.passage.A) ?? { book: 43, chapter: 1 };
  const [kind, setKind] = useState<SourceKind>('frequency');
  const [testament, setTestament] = useState<Testament>('NT');
  const [min, setMin] = useState('50');
  const [max, setMax] = useState('');
  const [refs, setRefs] = useState('');
  const [collections, setCollections] = useState<Collection[]>([]);
  const [collection, setCollection] = useState<number | null>(null);
  const [name, setName] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (kind !== 'verses' || !inTauri()) return;
    userApi
      .listCollections()
      .then(setCollections)
      .catch(() => setCollections([]));
  }, [kind]);

  const book = bookName(passage.book, lang) ?? String(passage.book);
  const chapterRef = `${book} ${passage.chapter}`;
  const minField = wholeNumber(min);
  const maxField = wholeNumber(max);
  const spans = useMemo(() => (kind === 'verses' && collection == null ? parseSpans(refs, lang) : []), [kind, collection, refs, lang]);

  const defaultName = (): string => {
    switch (kind) {
      case 'frequency':
        return t('trainer.deckName.frequency', { t: testament, n: minField.value ?? 1 });
      case 'chapter':
        return chapterRef;
      case 'book':
        return book;
      case 'verses':
        return collections.find((c) => c.id === collection)?.name ?? refs.trim().slice(0, 80);
      case 'lookups':
        return t('trainer.deckName.lookups');
    }
  };

  const specOf = async (): Promise<DeckSpec | null> => {
    const base = passage.book * 1_000_000;
    switch (kind) {
      case 'frequency':
        return minField.value == null ? null : { kind: 'frequency', testament, minTotal: minField.value, maxTotal: maxField.value };
      case 'chapter':
        return { kind: 'range', canonFrom: base + passage.chapter * 1000 + 1, canonTo: base + passage.chapter * 1000 + 999 };
      case 'book':
        return { kind: 'range', canonFrom: base + 1000, canonTo: base + 999_999 };
      case 'verses': {
        if (collection != null) {
          const items = await userApi.collectionItems(collection);
          const ranges = items.flatMap((i) => (i.anchor.type === 'bible' ? [[i.anchor.canonFrom, i.anchor.canonTo] as [number, number]] : [])).slice(0, 200);
          return ranges.length > 0 ? { kind: 'verses', ranges } : null;
        }
        return spans.length > 0 ? { kind: 'verses', ranges: spans.map(([a, b]) => [a, b] as [number, number]) } : null;
      }
      case 'lookups':
        return { kind: 'lookups' };
    }
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (kind === 'frequency' && (minField.value == null || maxField.invalid)) return setError(t('trainer.badNumber'));
    setBusy(true);
    try {
      const spec = await specOf();
      if (!spec) return setError(t('trainer.noRefs'));
      const deck = await trainerApi.deckSave(name.trim() || defaultName(), spec);
      setError(null);
      setName('');
      onCreated(deck);
    } catch (err) {
      setError(errorText(err, t));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form className="tr-new" onSubmit={(e) => void submit(e)} aria-label={t('trainer.newDeck')} noValidate>
      <h3>{t('trainer.newDeck')}</h3>
      <div className="tr-row">
        <label>
          <span>{t('trainer.source')}</span>
          <select value={kind} onChange={(e) => setKind(e.target.value as SourceKind)}>
            {SOURCES.map((s) => (
              <option key={s} value={s}>
                {t(`trainer.source.${s}`, { ref: s === 'book' ? book : chapterRef, n: lookups })}
              </option>
            ))}
          </select>
        </label>
        {kind === 'frequency' && (
          <>
            <label>
              <span>{t('trainer.testament')}</span>
              <select value={testament} onChange={(e) => setTestament(e.target.value as Testament)}>
                {(['NT', 'OT'] as Testament[]).map((x) => (
                  <option key={x} value={x}>
                    {t(`trainer.testament.${x}`)}
                  </option>
                ))}
              </select>
            </label>
            <label>
              <span>{t('trainer.minTotal')}</span>
              <input type="number" min={1} value={min} onChange={(e) => setMin(e.target.value)} aria-invalid={minField.invalid || minField.value == null || undefined} />
            </label>
            <label>
              <span>{t('trainer.maxTotal')}</span>
              <input type="number" min={1} value={max} onChange={(e) => setMax(e.target.value)} aria-invalid={maxField.invalid || undefined} />
            </label>
          </>
        )}
        {kind === 'verses' && (
          <>
            <label>
              <span>{t('trainer.collection')}</span>
              <select value={collection ?? ''} onChange={(e) => setCollection(e.target.value ? Number(e.target.value) : null)}>
                <option value="">{t('trainer.collection.none')}</option>
                {collections.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            </label>
            {collection == null && (
              <label className="tr-grow">
                <span>{t('trainer.refs')}</span>
                <input type="text" value={refs} onChange={(e) => setRefs(e.target.value)} aria-invalid={refs.trim() !== '' && spans.length === 0} />
              </label>
            )}
          </>
        )}
      </div>
      <div className="tr-row">
        <label className="tr-grow">
          <span>{t('trainer.name')}</span>
          <input type="text" value={name} maxLength={120} placeholder={defaultName()} onChange={(e) => setName(e.target.value)} />
        </label>
        <button type="submit" className="tr-btn primary" disabled={busy}>
          {t('trainer.create')}
        </button>
      </div>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
    </form>
  );
}

function Session({
  queue,
  words,
  cards,
  group,
  onSaved,
  onEnd,
}: {
  queue: string[];
  words: ReadonlyMap<string, WordListEntry>;
  cards: ReadonlyMap<string, VocabCard>;
  group: LinkGroup | null;
  onSaved: (c: VocabCard) => void;
  onEnd: (n: number) => void;
}) {
  const t = useT();
  const [list, setList] = useState(queue);
  const [pos, setPos] = useState(0);
  const [shown, setShown] = useState(false);
  const [reviewed, setReviewed] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const repeated = useRef(new Set<string>());
  const box = useRef<HTMLDivElement>(null);
  const key = list[pos];
  const word = key ? words.get(key) : undefined;

  useEffect(() => {
    box.current?.focus({ preventScroll: true });
  }, [pos]);

  if (!key || !word) return null;
  const state = cards.get(key) ?? null;
  const preview = previewIntervals(state);

  const grade = (g: Grade) => {
    if (!shown) return;
    const next = reviewCard(state, word, g, dayNumber(new Date()));
    trainerApi
      .cardSave(next)
      .then((c) => (setError(null), onSaved(c)))
      .catch((e: unknown) => setError(errorText(e, t)));
    // A forgotten word comes once more at the end of the round.
    const again = g === 0 && !repeated.current.has(key);
    if (again) repeated.current.add(key);
    const nextList = again ? [...list, key] : list;
    setList(nextList);
    setReviewed((n) => n + 1);
    if (pos + 1 >= nextList.length) return onEnd(reviewed + 1);
    setShown(false);
    setPos(pos + 1);
  };

  const onKey = (e: ReactKeyboardEvent) => {
    if (e.target instanceof Element && e.target.closest('input, textarea, select, [contenteditable="true"]')) return;
    if (e.key === ' ' && !shown) {
      e.preventDefault();
      setShown(true);
    } else if (shown && ['1', '2', '3', '4'].includes(e.key)) {
      e.preventDefault();
      grade((Number(e.key) - 1) as Grade);
    }
  };

  return (
    <div className="tr-card" ref={box} tabIndex={-1} onKeyDown={onKey} aria-label={t('trainer.card', { i: pos + 1, n: list.length })}>
      <div className="tr-progress">
        <span>{t('trainer.card', { i: pos + 1, n: list.length })}</span>
        <span className="tr-bar" role="progressbar" aria-valuemin={1} aria-valuemax={list.length} aria-valuenow={pos + 1}>
          <span style={{ width: `${((pos + 1) / Math.max(1, list.length)) * 100}%` }} />
        </span>
      </div>
      <p className="tr-ask">{t('trainer.ask')}</p>
      <p className={`tr-lemma ${word.testament === 'OT' ? 'hebrew' : 'greek'}`} lang={lemmaLang(word.testament)} dir={word.testament === 'OT' ? 'rtl' : undefined}>
        {word.lemma ?? `${word.testament === 'NT' ? 'G' : 'H'}${word.strong}`}
      </p>
      {word.translit && <p className="tr-translit">{word.translit}</p>}
      <p className="tr-meta">{t('trainer.freq', { n: word.total, t: word.testament })} · {`${word.testament === 'NT' ? 'G' : 'H'}${word.strong}`}</p>
      {!shown ? (
        <div className="tr-reveal">
          <button type="button" className="tr-btn primary" onClick={() => setShown(true)}>
            {t('trainer.show')}
          </button>
          <span className="muted small">{t('trainer.keys')}</span>
        </div>
      ) : (
        <>
          <p className="tr-gloss" lang={word.gloss?.lang} aria-live="polite">
            {word.gloss?.text ?? t('trainer.noGloss')}
            {word.gloss?.fallback && <span className="muted small"> ({t('trainer.glossFallback', { lang: word.gloss.lang.toUpperCase() })})</span>}
          </p>
          <div className="tr-grades" role="group" aria-label={t('trainer.keys')}>
            {GRADES.map((g) => (
              <button key={g} type="button" className={`tr-grade g${g}`} onClick={() => grade(g)} aria-keyshortcuts={String(g + 1)}>
                <span>{t(`trainer.grade.${g}`)}</span>
                <span className="tr-ivl">{t('trainer.days', { n: preview[g] })}</span>
              </button>
            ))}
          </div>
          <button type="button" className="tr-link" onClick={() => openWord('wordstudy', { testament: word.testament, strong: word.strong }, group ?? 'A')}>
            <BookOpen size={13} aria-hidden /> {t('trainer.wordStudy')}
          </button>
        </>
      )}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

export function VocabTab({ state, cards, group, onSaved, reload }: { state: TrainerState; cards: ReadonlyMap<string, VocabCard>; group: LinkGroup | null; onSaved: (c: VocabCard) => void; reload: () => void }) {
  const t = useT();
  const [deckId, setDeckId] = useState<number | null>(state.decks[0]?.id ?? null);
  const [session, setSession] = useState<string[] | null>(null);
  const [done, setDone] = useState<number | null>(null);
  const [extraNew, setExtraNew] = useState(0);
  const deck = state.decks.find((d) => d.id === deckId) ?? state.decks[0] ?? null;
  const { words, error } = useDeckWords(deck, state.lookups);

  useEffect(() => {
    setExtraNew(0);
    setDone(null);
  }, [deck?.id]);

  const today = dayNumber(new Date());
  const byKey = useMemo(() => new Map((words?.words ?? []).map((w) => [cardKey(w), w])), [words]);
  const list = words?.words ?? [];
  const stats = deckStats(cards, list, today);
  const doneToday = reviewsOn(state.days, today);
  const queue = buildQueue(cards, list, today, newCardsFor(state.goal, doneToday, stats.due) + extraNew);

  const remove = async () => {
    if (!deck || !(await confirmStep(t('trainer.delete.confirm', { name: deck.name }), t('trainer.delete')))) return;
    await trainerApi.deckDelete(deck.id).catch(() => undefined);
    setDeckId(null);
    reload();
  };

  if (session && words) {
    return (
      <div className="tr-section">
        <button type="button" className="tr-link" onClick={() => setSession(null)}>
          <ArrowLeft size={14} aria-hidden /> {t('trainer.back')}
        </button>
        <Session
          key={session.join(',')}
          queue={session}
          words={byKey}
          cards={cards}
          group={group}
          onSaved={onSaved}
          onEnd={(n) => {
            setSession(null);
            setDone(n);
            reload();
          }}
        />
      </div>
    );
  }

  return (
    <div className="tr-section">
      {done != null && (
        <p className="tr-notice" role="status">
          {t('trainer.done', { n: done })}
        </p>
      )}
      {state.decks.length === 0 ? (
        <p className="muted">{t('trainer.noDecks')}</p>
      ) : (
        <>
          <div className="tr-row">
            <label className="tr-grow">
              <span>{t('trainer.decks')}</span>
              <select value={deck?.id ?? ''} onChange={(e) => setDeckId(Number(e.target.value))}>
                {state.decks.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.name}
                  </option>
                ))}
              </select>
            </label>
            <button type="button" className="tr-btn" onClick={() => void remove()} aria-label={t('trainer.delete')} title={t('trainer.delete')}>
              <Trash2 size={14} aria-hidden />
            </button>
          </div>
          {error && (
            <p className="error" role="alert">
              {error}
            </p>
          )}
          {!words && !error && <p className="muted">{t('trainer.loading')}</p>}
          {words && (
            <>
              <div className="tr-stats" role="status">
                <span>{t('trainer.words', { n: stats.words })}</span>
                <span className="tr-accent">{t('trainer.due', { n: queue.due })}</span>
                <span>{t('trainer.new', { n: queue.fresh })}</span>
                <span>{t('trainer.learned', { n: stats.learned })}</span>
                <span>{t('trainer.mature', { n: stats.mature })}</span>
              </div>
              {words.truncated && <p className="muted small">{t('trainer.truncated', { n: words.words.length })}</p>}
              {queue.waiting > 0 && <p className="muted small">{t('trainer.waiting', { n: queue.waiting })}</p>}
              <div className="tr-actions">
                <button type="button" className="tr-btn primary" disabled={queue.cards.length === 0} onClick={() => (setDone(null), setSession(queue.cards))}>
                  {t('trainer.start')}
                </button>
                {queue.waiting > 0 && (
                  <button type="button" className="tr-btn" onClick={() => setExtraNew((n) => n + 10)}>
                    {t('trainer.moreNew')}
                  </button>
                )}
              </div>
              {queue.cards.length === 0 && <p className="muted">{t('trainer.nothing')}</p>}
            </>
          )}
        </>
      )}
      <NewDeck
        lookups={state.lookups}
        onCreated={(d) => {
          setDeckId(d.id);
          reload();
        }}
      />
    </div>
  );
}
