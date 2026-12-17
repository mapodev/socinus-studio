/**
 * Parsing drill of the trainer (FEATURES N13): an inflected form from a real verse (TAGNT/TAHOT),
 * the user picks its features (radio groups, arrow keys), Enter checks: every feature marked right
 * or wrong with the correct value, and the verse in the original with the form marked and in a free
 * edition of the UI language. Filters: testament, parts of speech, frequent words or a deck.
 */
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Check, X } from 'lucide-react';
import { trainerApi, type ParseCategory, type ParseItem, type ParseSet, type Testament, type TrainerState } from '../../ipc/api';
import { useT } from '../../app/i18n';
import { useSettings } from '../../app/store';
import { errorText } from '../../app/userData';
import { morphDimensionTitle, morphValueLabel, type MorphDimension } from '../lexicon/morphLabels';
import { formatReference } from '../../core/bibleref';
import { dayNumber } from '../plans/plans';
import { CATEGORIES, checkAnswer, choicesFor, newSeed, type Checked } from './parse';
import type { DeckWords } from '../../ipc/api';

const ROUND = 10;
type Scope = 'all' | 'frequent' | `deck:${number}`;

function refOf(canon: number, lang: string): string {
  try {
    return formatReference(canon, undefined, lang === 'en' || lang === 'pl' ? lang : 'de', 'short');
  } catch {
    return String(canon);
  }
}

function Item({ item, set, index, total, onAnswered, onNext }: { item: ParseItem; set: ParseSet; index: number; total: number; onAnswered: (c: Checked) => void; onNext: () => void }) {
  const t = useT();
  const lang = useSettings((s) => s.uiLang);
  const [picks, setPicks] = useState<Record<string, string>>({});
  const [result, setResult] = useState<Checked | null>(null);
  const [missing, setMissing] = useState(false);
  const form = useRef<HTMLFormElement>(null);
  const next = useRef<HTMLButtonElement>(null);
  const choices = choicesFor(set, item);
  const hebrew = item.testament === 'OT';
  const label = (dim: string, v: string) => morphValueLabel(dim as MorphDimension, v, lang);

  useEffect(() => {
    form.current?.querySelector<HTMLInputElement>('input[type="radio"]')?.focus({ preventScroll: true });
  }, []);
  useEffect(() => {
    if (result) next.current?.focus({ preventScroll: true });
  }, [result]);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (result) return onNext();
    const c = checkAnswer(item, picks);
    if (c.missing.length > 0) return setMissing(true);
    setMissing(false);
    setResult(c);
    onAnswered(c);
  };

  return (
    <form ref={form} className="tr-parse" onSubmit={submit} aria-label={t('trainer.parse.item', { i: index + 1, n: total })}>
      <div className="tr-progress">
        <span>{t('trainer.parse.item', { i: index + 1, n: total })}</span>
        <span className="tr-bar" role="progressbar" aria-valuemin={1} aria-valuemax={total} aria-valuenow={index + 1}>
          <span style={{ width: `${((index + 1) / Math.max(1, total)) * 100}%` }} />
        </span>
      </div>
      <p className={`tr-lemma ${hebrew ? 'hebrew' : 'greek'}`} lang={hebrew ? 'hbo' : 'grc'} dir={hebrew ? 'rtl' : undefined}>
        {item.surface}
      </p>
      <p className="tr-meta">
        {item.lemma && <span className={hebrew ? 'hebrew' : 'greek'}>{t('trainer.parse.lemma', { lemma: item.lemma })}</span>}
        {item.gloss && <span lang={item.gloss.lang}> · {item.gloss.text}</span>} · {morphValueLabel('pos', item.pos, lang)}
      </p>
      <div className="tr-dims">
        {item.dims.map((dim) => {
          const right = item.answer[dim];
          const wrong = result?.wrong.includes(dim);
          return (
            <fieldset key={dim} className={`tr-dim${result ? (wrong ? ' wrong' : ' right') : ''}`} disabled={!!result}>
              <legend>
                {morphDimensionTitle(dim as MorphDimension, lang)}
                {result && (wrong ? <X size={13} aria-hidden /> : <Check size={13} aria-hidden />)}
              </legend>
              {(choices[dim] ?? []).map((v) => (
                <label key={v} className={result && v === right ? 'answer' : undefined}>
                  <input type="radio" name={`${index}-${dim}`} value={v} checked={picks[dim] === v} onChange={() => setPicks((p) => ({ ...p, [dim]: v }))} />
                  {label(dim, v)}
                </label>
              ))}
              {result && wrong && right && <p className="tr-correct">{t('trainer.parse.correctIs', { v: label(dim, right) })}</p>}
            </fieldset>
          );
        })}
      </div>
      {missing && (
        <p className="error" role="alert">
          {t('trainer.parse.missing')}
        </p>
      )}
      {result && (
        <div className="tr-feedback" role="status">
          <p className={result.correct ? 'tr-right' : 'tr-wrong'}>{t(result.correct ? 'trainer.parse.right' : 'trainer.parse.wrong')}</p>
          <p className="tr-context-head">
            {t('trainer.parse.context')} · {refOf(item.canonId, lang)}
          </p>
          <p className={`tr-verse ${hebrew ? 'hebrew' : 'greek'}`} lang={hebrew ? 'hbo' : 'grc'} dir={hebrew ? 'rtl' : undefined}>
            {item.segs.map((s, i) => (s.h ? <mark key={i}>{s.t}</mark> : <span key={i}>{s.t}</span>))}
          </p>
          {item.translation && (
            <p className="tr-translation">
              {item.translation.text} <span className="muted small">({item.translation.version})</span>
            </p>
          )}
        </div>
      )}
      <div className="tr-actions">
        {result ? (
          <button ref={next} type="submit" className="tr-btn primary">
            {t('trainer.parse.next')}
          </button>
        ) : (
          <button type="submit" className="tr-btn primary">
            {t('trainer.parse.check')}
          </button>
        )}
        <span className="muted small">{t('trainer.parse.keys')}</span>
      </div>
    </form>
  );
}

export function ParseTab({ state, deckWords, reload }: { state: TrainerState; deckWords: (deckId: number) => Promise<DeckWords | null>; reload: () => void }) {
  const t = useT();
  const lang = useSettings((s) => s.uiLang);
  const [testament, setTestament] = useState<Testament>('NT');
  const [cats, setCats] = useState<ParseCategory[]>(['verb']);
  const [scope, setScope] = useState<Scope>('frequent');
  const [set, setSet] = useState<ParseSet | null>(null);
  const [pos, setPos] = useState(0);
  const [right, setRight] = useState(0);
  const [answered, setAnswered] = useState(0);
  const [finished, setFinished] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const available = CATEGORIES[testament];
  const chosen = cats.filter((c) => available.includes(c));

  const start = async () => {
    setBusy(true);
    setError(null);
    try {
      let strongs: number[] | undefined;
      if (scope.startsWith('deck:')) {
        const words = await deckWords(Number(scope.slice(5)));
        strongs = (words?.words ?? []).filter((w) => w.testament === testament).map((w) => w.strong);
      }
      const s = await trainerApi.parseItems({
        testament,
        categories: chosen.length > 0 ? chosen : [...available],
        strongs,
        minTotal: scope === 'frequent' ? 50 : null,
        count: ROUND,
        seed: newSeed(),
        lang,
      });
      setSet(s);
      setPos(0);
      setRight(0);
      setAnswered(0);
      setFinished(false);
    } catch (e) {
      setError(errorText(e, t));
    } finally {
      setBusy(false);
    }
  };

  const answer = (item: ParseItem, c: Checked) => {
    setAnswered((n) => n + 1);
    if (c.correct) setRight((n) => n + 1);
    trainerApi.parseRecord(item.testament, item.category, c.correct, dayNumber(new Date())).catch((e: unknown) => setError(errorText(e, t)));
  };

  const next = () => {
    if (!set) return;
    if (pos + 1 >= set.items.length) {
      setFinished(true);
      setSet(null);
      reload();
    } else setPos(pos + 1);
  };

  const toggle = (c: ParseCategory) => setCats((xs) => (xs.includes(c) ? xs.filter((x) => x !== c) : [...xs, c]));
  const item = set?.items[pos];

  return (
    <div className="tr-section">
      {!set && (
        <>
          <p className="muted">{t('trainer.parse.intro')}</p>
          {finished && (
            <p className="tr-notice" role="status">
              {t('trainer.parse.finished', { right, n: answered })}
            </p>
          )}
          <div className="tr-row">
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
              <span>{t('trainer.parse.scope')}</span>
              <select value={scope} onChange={(e) => setScope(e.target.value as Scope)}>
                <option value="all">{t('trainer.parse.scope.all')}</option>
                <option value="frequent">{t('trainer.parse.scope.frequent')}</option>
                {state.decks.map((d) => (
                  <option key={d.id} value={`deck:${d.id}`}>
                    {t('trainer.parse.scope.deck', { name: d.name })}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <fieldset className="tr-cats">
            <legend>{t('trainer.parse.categories')}</legend>
            {available.map((c) => (
              <label key={c}>
                <input type="checkbox" checked={chosen.includes(c)} onChange={() => toggle(c)} />
                {t(testament === 'OT' && c === 'verb' ? 'trainer.cat.verbOT' : `trainer.cat.${c}`)}
              </label>
            ))}
          </fieldset>
          <div className="tr-actions">
            <button type="button" className="tr-btn primary" disabled={busy} onClick={() => void start()}>
              {finished ? t('trainer.parse.again') : t('trainer.parse.start')}
            </button>
            {busy && <span className="muted">{t('trainer.loading')}</span>}
          </div>
        </>
      )}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {set && set.items.length === 0 && (
        <>
          <p className="muted">{t('trainer.parse.none')}</p>
          <button type="button" className="tr-link" onClick={() => setSet(null)}>
            {t('trainer.back')}
          </button>
        </>
      )}
      {set && item && (
        <>
          <div className="tr-stats">
            <span className="tr-accent">{t('trainer.parse.score', { right, n: answered })}</span>
            <span className="muted">{t('trainer.parse.candidates', { n: set.candidates })}</span>
          </div>
          <Item key={`${pos}:${item.canonId}:${item.surface}`} item={item} set={set} index={pos} total={set.items.length} onAnswered={(c) => answer(item, c)} onNext={next} />
        </>
      )}
    </div>
  );
}
