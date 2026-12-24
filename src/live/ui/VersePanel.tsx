/**
 * Bible layers drawer of the Live Studio (1.0.0 package E): the verse box (free edition, passage,
 * parts and verses, auto paging, show/hide, recent verses), the quiz card (question, options, the
 * right one, reveal) and the run sheet (prepared verses and quiz cards, reorderable, click to show,
 * saved with the show). Also takes verses from "Show on stream" in a workspace window (`live:cue`,
 * and a cue waiting when the window opened) and the card of a running Bible quiz (`live:quiz`).
 *
 * What is on air lives in the window's `BibleLayers` (`sources/bible.ts`); the painters of the verse
 * and quiz layers (`sources/verse.ts`) run here, one runner per studio window. The verse and quiz
 * source kinds and their property views join the sources dock through package D's extension points.
 */
import { BookOpen, ChevronLeft, ChevronRight, CircleCheck, CircleHelp, CornerDownLeft, Eye, EyeOff, GripVertical, History, ListOrdered, ListPlus, Maximize, PanelBottom, Pause, Play, Plus, SkipBack, SkipForward, StepBack, StepForward, Trash2, X } from 'lucide-react';
import { useEffect, useId, useRef, useState, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from 'react';
import { useStore } from 'zustand';
import { addTexts, useT } from '../../app/i18n';
import { useSettings } from '../../app/store';
import { listenHere, liveApi, LIVE_CUE, LIVE_QUIZ, type LiveCue } from '../../ipc/api';
import { RepeatHint } from '../../panels/preachinglog/RepeatHint';
import { spansOf } from '../../panels/preachinglog/recorder';
import { cardColors } from '../../share/cardTheme';
import { MAX_QUIZ_OPTION, MAX_QUIZ_OPTIONS, MAX_QUIZ_QUESTION, VERSE_STYLES, type LiveShow, type QuizSource, type RunItem, type VerseSource, type VerseStyle } from '../scene/model';
import { nextName } from '../sources/add';
import { BibleLayers, runSheetOf, type QuizDraft } from '../sources/bible';
import { newQuizSource, newVerseSource, startBibleLayers, styleOf, switchVerseLayout, type BibleSource } from '../sources/verse';
import { contentLabel } from '../content/labels';
import { ContentIcon } from '../content/icons';
import { listenerSet, useFail, useLive, useLiveStore, useSpeech } from '../store';
import { optionLetter, pageReference, passageLabel, quizCardOf, rangesOfPairs, type RecentVerse } from '../verses';
import '../texts';
import { editScenes, useRowDrag } from './CanvasEditor';
import { provideSourceKind, provideSourceProperties, type PropertiesProps } from './SourcesPanel';
import './VersePanel.css';

addTexts({
  de: {
    'live.bible.go': 'Einblenden (Eingabetaste)',
    'live.bible.prevPage': 'Vorheriger Teil',
    'live.bible.nextPage': 'Nächster Teil',
    'live.bible.prevVerse': 'Vorheriger Vers',
    'live.bible.nextVerse': 'Nächster Vers',
    'live.bible.auto': 'Automatisch weiterblättern',
    'live.bible.autoStop': 'Automatisches Weiterblättern anhalten',
    'live.bible.toRun': 'Zum Ablauf hinzufügen',
    'live.bible.onAir': 'Im Bild',
    'live.bible.ready': 'Bereit, ausgeblendet',
    'live.bible.loading': 'Wird geladen …',
    'live.bible.recent': 'Zuletzt gezeigt',
    'live.bible.freeOnly': 'Nur freie Bibelausgaben; importierte Module können urheberrechtlich geschützt sein.',
    'live.bible.notFree': 'Die Ausgabe {code} ist ein importiertes Modul und kann nicht gesendet werden.',
    'live.bible.bookEnd': 'Kein weiterer Vers in diesem Buch.',
    'live.bible.quizTitle': 'Quizkarte',
    'live.bible.question': 'Frage',
    'live.bible.option': 'Antwort {letter}',
    'live.bible.right': 'Antwort {letter} ist richtig',
    'live.bible.addOption': 'Antwort hinzufügen',
    'live.bible.removeOption': 'Antwort {letter} entfernen',
    'live.bible.quizShow': 'Quizkarte einblenden',
    'live.bible.quizHide': 'Quizkarte ausblenden',
    'live.bible.reveal': 'Richtige Antwort zeigen',
    'live.bible.unreveal': 'Richtige Antwort verbergen',
    'live.bible.quizOptions': 'Eine Quizkarte braucht mindestens zwei Antworten.',
    'live.bible.answer': 'Antwort',
    'live.bible.quizKicker': 'Bibelquiz',
    'live.bible.runTitle': 'Ablauf',
    'live.bible.runEmpty': 'Noch leer. Verse und Quizkarten mit „Zum Ablauf hinzufügen“ sammeln.',
    'live.bible.runPrev': 'Vorheriger Eintrag',
    'live.bible.runNext': 'Nächster Eintrag',
    'live.bible.runShow': '{label} zeigen',
    'live.bible.runRemove': '{label} entfernen',
    'live.bible.runFull': 'Der Ablauf ist voll ({max} Einträge).',
    'live.bible.runSaved': 'Wird mit der Szenensammlung gespeichert. Alt+↑/↓ verschiebt, Entf entfernt.',
    'live.bible.layout': 'Darstellung',
    'live.bible.lowerThird': 'Bauchbinde',
    'live.bible.fullScreen': 'Vollbild',
    'live.bible.style': 'Farbstil',
    'live.bible.style.paper': 'Papier',
    'live.bible.style.ink': 'Tinte',
    'live.bible.style.ultramarine': 'Ultramarin',
    'live.bible.style.carmine': 'Karmin',
    'live.bible.verseHint': 'Zeigt den Vers aus dem Versfeld (rechts) mit Stelle und Ausgabe; nur freie Bibelausgaben.',
    'live.bible.quizHint': 'Zeigt die Quizkarte aus dem Feld rechts oder ein laufendes Bibelquiz.',
  },
  en: {
    'live.bible.go': 'Show (Enter)',
    'live.bible.prevPage': 'Previous part',
    'live.bible.nextPage': 'Next part',
    'live.bible.prevVerse': 'Previous verse',
    'live.bible.nextVerse': 'Next verse',
    'live.bible.auto': 'Turn the pages automatically',
    'live.bible.autoStop': 'Stop turning the pages',
    'live.bible.toRun': 'Add to the run sheet',
    'live.bible.onAir': 'On screen',
    'live.bible.ready': 'Ready, hidden',
    'live.bible.loading': 'Loading …',
    'live.bible.recent': 'Recently shown',
    'live.bible.freeOnly': 'Free Bible editions only; imported modules may be under copyright.',
    'live.bible.notFree': 'The edition {code} is an imported module and cannot go on stream.',
    'live.bible.bookEnd': 'No further verse in this book.',
    'live.bible.quizTitle': 'Quiz card',
    'live.bible.question': 'Question',
    'live.bible.option': 'Answer {letter}',
    'live.bible.right': 'Answer {letter} is right',
    'live.bible.addOption': 'Add an answer',
    'live.bible.removeOption': 'Remove answer {letter}',
    'live.bible.quizShow': 'Show the quiz card',
    'live.bible.quizHide': 'Hide the quiz card',
    'live.bible.reveal': 'Reveal the right answer',
    'live.bible.unreveal': 'Hide the right answer',
    'live.bible.quizOptions': 'A quiz card needs at least two answers.',
    'live.bible.answer': 'Answer',
    'live.bible.quizKicker': 'Bible quiz',
    'live.bible.runTitle': 'Run sheet',
    'live.bible.runEmpty': 'Empty. Collect verses and quiz cards with “Add to the run sheet”.',
    'live.bible.runPrev': 'Previous entry',
    'live.bible.runNext': 'Next entry',
    'live.bible.runShow': 'Show {label}',
    'live.bible.runRemove': 'Remove {label}',
    'live.bible.runFull': 'The run sheet is full ({max} entries).',
    'live.bible.runSaved': 'Saved with the scene collection. Alt+↑/↓ moves, Delete removes.',
    'live.bible.layout': 'Layout',
    'live.bible.lowerThird': 'Lower third',
    'live.bible.fullScreen': 'Full screen',
    'live.bible.style': 'Colour style',
    'live.bible.style.paper': 'Paper',
    'live.bible.style.ink': 'Ink',
    'live.bible.style.ultramarine': 'Ultramarine',
    'live.bible.style.carmine': 'Carmine',
    'live.bible.verseHint': 'Shows the verse of the verse box (right) with reference and edition; free Bible editions only.',
    'live.bible.quizHint': 'Shows the quiz card of the box on the right, or a running Bible quiz.',
  },
  pl: {
    'live.bible.go': 'Pokaż (Enter)',
    'live.bible.prevPage': 'Poprzednia część',
    'live.bible.nextPage': 'Następna część',
    'live.bible.prevVerse': 'Poprzedni werset',
    'live.bible.nextVerse': 'Następny werset',
    'live.bible.auto': 'Przewijaj automatycznie',
    'live.bible.autoStop': 'Zatrzymaj przewijanie',
    'live.bible.toRun': 'Dodaj do planu',
    'live.bible.onAir': 'Na ekranie',
    'live.bible.ready': 'Gotowy, ukryty',
    'live.bible.loading': 'Wczytywanie …',
    'live.bible.recent': 'Ostatnio pokazane',
    'live.bible.freeOnly': 'Tylko wolne przekłady Biblii; zaimportowane moduły mogą być chronione prawem autorskim.',
    'live.bible.notFree': 'Przekład {code} to zaimportowany moduł i nie może trafić do transmisji.',
    'live.bible.bookEnd': 'Brak dalszego wersetu w tej księdze.',
    'live.bible.quizTitle': 'Karta quizu',
    'live.bible.question': 'Pytanie',
    'live.bible.option': 'Odpowiedź {letter}',
    'live.bible.right': 'Odpowiedź {letter} jest poprawna',
    'live.bible.addOption': 'Dodaj odpowiedź',
    'live.bible.removeOption': 'Usuń odpowiedź {letter}',
    'live.bible.quizShow': 'Pokaż kartę quizu',
    'live.bible.quizHide': 'Ukryj kartę quizu',
    'live.bible.reveal': 'Pokaż poprawną odpowiedź',
    'live.bible.unreveal': 'Ukryj poprawną odpowiedź',
    'live.bible.quizOptions': 'Karta quizu potrzebuje co najmniej dwóch odpowiedzi.',
    'live.bible.answer': 'Odpowiedź',
    'live.bible.quizKicker': 'Quiz biblijny',
    'live.bible.runTitle': 'Plan',
    'live.bible.runEmpty': 'Pusto. Zbieraj wersety i karty quizu przyciskiem „Dodaj do planu”.',
    'live.bible.runPrev': 'Poprzednia pozycja',
    'live.bible.runNext': 'Następna pozycja',
    'live.bible.runShow': 'Pokaż {label}',
    'live.bible.runRemove': 'Usuń {label}',
    'live.bible.runFull': 'Plan jest pełny ({max} pozycji).',
    'live.bible.runSaved': 'Zapisywany z kolekcją scen. Alt+↑/↓ przesuwa, Delete usuwa.',
    'live.bible.layout': 'Układ',
    'live.bible.lowerThird': 'Belka dolna',
    'live.bible.fullScreen': 'Pełny ekran',
    'live.bible.style': 'Styl kolorów',
    'live.bible.style.paper': 'Papier',
    'live.bible.style.ink': 'Atrament',
    'live.bible.style.ultramarine': 'Ultramaryna',
    'live.bible.style.carmine': 'Karmin',
    'live.bible.verseHint': 'Pokazuje werset z pola wersetu (po prawej) z odnośnikiem i przekładem; tylko wolne przekłady.',
    'live.bible.quizHint': 'Pokazuje kartę quizu z pola po prawej albo trwający quiz biblijny.',
  },
});

type T = ReturnType<typeof useT>;

// ---------------------------------------------------------------------------------------------
// Source kinds and property views (package D's extension points).

// New layers take the show's look when it has one (package S3).
const looked = <S extends BibleSource>(show: LiveShow, source: S): S => (show.look ? { ...source, style: show.look.style } : source);
provideSourceKind('verse', (show, t) => looked(show, newVerseSource(crypto.randomUUID(), nextName(show, 'verse', t('live.kind.verse')))));
provideSourceKind('quiz', (show, t) => looked(show, newQuizSource(crypto.randomUUID(), nextName(show, 'quiz', t('live.kind.quiz')))));

/** Changes a Bible source (not an undo step, like D's source edits). */
function patchBibleSource(store: ReturnType<typeof useLiveStore>, id: string, patch: Partial<Pick<VerseSource, 'style'>>): void {
  editScenes(store, (show) => ({ ...show, sources: show.sources.map((s) => (s.id === id && (s.kind === 'verse' || s.kind === 'quiz') ? { ...s, ...patch } : s)) }));
}

function StylePicker({ value, onChange }: { value: VerseStyle; onChange: (s: VerseStyle) => void }) {
  const t = useT();
  return (
    <div className="live-prop">
      <span>{t('live.bible.style')}</span>
      <span className="live-bible-swatches" role="radiogroup" aria-label={t('live.bible.style')}>
        {VERSE_STYLES.map((s) => (
          <button
            key={s}
            type="button"
            role="radio"
            aria-checked={value === s}
            title={t(`live.bible.style.${s}`)}
            aria-label={t(`live.bible.style.${s}`)}
            className="live-bible-swatch"
            // The colours of the painted card itself (content, not UI chrome).
            style={{ '--swatch-ground': cardColors[s].ground, '--swatch-mark': cardColors[s].rubric, '--swatch-band': cardColors[s].band } as CSSProperties}
            onClick={() => onChange(s)}
          />
        ))}
      </span>
    </div>
  );
}

function VerseProperties({ source }: PropertiesProps<VerseSource>) {
  const t = useT();
  const store = useLiveStore();
  const setLayout = (layout: VerseSource['layout']) => {
    if (layout !== source.layout) editScenes(store, (show) => switchVerseLayout(show, source.id, layout));
  };
  return (
    <>
      <div className="live-prop">
        <span>{t('live.bible.layout')}</span>
        <span className="live-segments" role="group" aria-label={t('live.bible.layout')}>
          <button type="button" aria-pressed={source.layout === 'lowerThird'} onClick={() => setLayout('lowerThird')}>
            <PanelBottom size={13} aria-hidden="true" /> {t('live.bible.lowerThird')}
          </button>
          <button type="button" aria-pressed={source.layout === 'fullScreen'} onClick={() => setLayout('fullScreen')}>
            <Maximize size={13} aria-hidden="true" /> {t('live.bible.fullScreen')}
          </button>
        </span>
      </div>
      <StylePicker value={styleOf(source)} onChange={(style) => patchBibleSource(store, source.id, { style })} />
      <p className="live-sources-caption">{t('live.bible.verseHint')}</p>
    </>
  );
}

function QuizProperties({ source }: PropertiesProps<QuizSource>) {
  const t = useT();
  const store = useLiveStore();
  return (
    <>
      <StylePicker value={styleOf(source)} onChange={(style) => patchBibleSource(store, source.id, { style })} />
      <p className="live-sources-caption">{t('live.bible.quizHint')}</p>
    </>
  );
}

provideSourceProperties<VerseSource>('verse', VerseProperties);
provideSourceProperties<QuizSource>('quiz', QuizProperties);

// ---------------------------------------------------------------------------------------------
// The drawer.

export function VersePanel() {
  const t = useT();
  const store = useLiveStore();
  const speech = useSpeech();
  const { fail } = useFail();
  const [bible, setBible] = useState<BibleLayers | null>(null);

  // One controller and one painter runner per studio window.
  useEffect(() => {
    const b = new BibleLayers(store, { say: (key, vars) => store.setState({ message: key ? speech.current.t(key, vars) : null }), fail });
    b.register();
    const runner = startBibleLayers(
      store,
      b.state,
      () => ({ answer: speech.current.t('live.bible.answer'), quiz: speech.current.t('live.bible.quizKicker') }),
      (e) => fail(e),
    );
    setBible(b);
    b.loadEditions().catch(fail);
    let disposed = false;
    const listeners = listenerSet();
    void listenHere<LiveCue>(LIVE_CUE, (e) => void b.showCue(e.payload).catch(fail)).then(listeners.keep, fail);
    // The quiz sends its card again every few seconds; an unchanged card keeps its object.
    void listenHere<unknown>(LIVE_QUIZ, (e) => b.setExternal(quizCardOf(e.payload))).then(listeners.keep, fail);
    void liveApi
      .takeCue()
      .then((cue) => (cue && !disposed ? b.showCue(cue) : undefined))
      .catch(fail);
    return () => {
      disposed = true;
      listeners.dispose();
      runner.dispose();
      b.dispose();
      setBible(null);
    };
  }, [store, speech, fail]);

  // Painted words (answer, quiz title) follow the language.
  useEffect(() => {
    bible?.state.setState({});
  }, [bible, t]);

  if (!bible) return null;
  return (
    <>
      <VerseBox bible={bible} />
      <QuizBox bible={bible} />
      <RunSheet bible={bible} />
    </>
  );
}

function IconButton({ label, onClick, disabled, pressed, children, className }: { label: string; onClick: () => void; disabled?: boolean; pressed?: boolean; children: ReactNode; className?: string }) {
  return (
    <button type="button" className={`live-bible-icon ${className ?? ''}`.trim()} aria-label={label} title={label} aria-pressed={pressed} disabled={disabled} onClick={onClick}>
      {children}
    </button>
  );
}

function VerseBox({ bible }: { bible: BibleLayers }) {
  const t = useT();
  const uiLang = useSettings((s) => s.uiLang);
  const { fail } = useFail();
  const editions = useStore(bible.state, (s) => s.editions);
  const edition = useStore(bible.state, (s) => s.edition);
  const verse = useStore(bible.state, (s) => s.verse);
  const shown = useStore(bible.state, (s) => s.shown);
  const auto = useStore(bible.state, (s) => s.auto);
  const loading = useStore(bible.state, (s) => s.loading);
  const recent = useStore(bible.state, (s) => s.recent);
  const [passage, setPassage] = useState('');
  const current = verse ? (verse.pages[verse.page] ?? null) : null;
  const run = (p: Promise<unknown>) => void p.catch(fail);
  // The passages loaded in the verse box, for the duplicate-passage hint.
  const loadedSpans = spansOf(verse?.pages.flatMap((p) => p.canonIds) ?? []);

  return (
    <section className="live-section live-bible" aria-labelledby="live-bible-verse">
      <h2 id="live-bible-verse">
        <BookOpen size={15} aria-hidden="true" /> {t('live.verse')}
      </h2>
      <select className="live-bible-edition" aria-label={t('live.edition')} value={edition} onChange={(e) => run(bible.setEdition(e.target.value))}>
        {editions.map((v) => (
          <option key={v.code} value={v.code}>
            {v.title}
          </option>
        ))}
      </select>
      <form
        className="live-bible-go"
        onSubmit={(e) => {
          e.preventDefault();
          if (passage.trim()) run(bible.showText(passage, uiLang));
        }}
      >
        <input value={passage} onChange={(e) => setPassage(e.target.value)} placeholder={t('live.passagePlaceholder')} aria-label={t('live.verse')} />
        <button type="submit" className="live-bible-icon live-bible-primary" aria-label={t('live.bible.go')} title={t('live.bible.go')} disabled={!passage.trim() || loading}>
          <CornerDownLeft size={16} />
        </button>
      </form>
      {current ? (
        <div className={`live-bible-preview ${shown ? 'is-on-air' : ''}`} aria-live="polite">
          <div className="live-bible-preview-head">
            <strong>{pageReference(current)}</strong>
            <span>{current.edition}</span>
          </div>
          <p>{current.text}</p>
          <span className="live-bible-state">{loading ? t('live.bible.loading') : shown ? t('live.bible.onAir') : t('live.bible.ready')}</span>
        </div>
      ) : null}
      <RepeatHint ranges={loadedSpans} />
      <div className="live-bible-bar" role="toolbar" aria-label={t('live.verse')}>
        <IconButton label={t('live.bible.prevVerse')} disabled={!current || loading} onClick={() => run(bible.verseStep(-1))}>
          <StepBack size={16} />
        </IconButton>
        <IconButton label={t('live.bible.prevPage')} disabled={!verse || verse.page <= 0} onClick={() => bible.page(-1)}>
          <ChevronLeft size={16} />
        </IconButton>
        <span className="live-bible-count">{verse ? t('live.page', { n: verse.page + 1, count: verse.pages.length }) : '–'}</span>
        <IconButton label={t('live.bible.nextPage')} disabled={!verse || verse.page >= verse.pages.length - 1} onClick={() => bible.page(1)}>
          <ChevronRight size={16} />
        </IconButton>
        <IconButton label={t('live.bible.nextVerse')} disabled={!current || loading} onClick={() => run(bible.verseStep(1))}>
          <StepForward size={16} />
        </IconButton>
        <span className="live-bible-gap" />
        <IconButton label={t(auto ? 'live.bible.autoStop' : 'live.bible.auto')} pressed={auto} disabled={!verse || !shown || verse.pages.length < 2} onClick={() => bible.setAuto(!auto)}>
          {auto ? <Pause size={16} /> : <Play size={16} />}
        </IconButton>
        <IconButton label={t('live.bible.toRun')} disabled={!verse} onClick={() => bible.addVerse()}>
          <ListPlus size={16} />
        </IconButton>
        <IconButton label={shown ? t('live.hide') : t('live.show')} pressed={shown} className="live-bible-air" disabled={!verse} onClick={() => bible.setShown(!shown)}>
          {shown ? <Eye size={16} /> : <EyeOff size={16} />}
        </IconButton>
      </div>
      {recent.length > 0 ? <Recent bible={bible} recent={recent} /> : null}
      <p className="live-note">{t('live.bible.freeOnly')}</p>
    </section>
  );
}

function Recent({ bible, recent }: { bible: BibleLayers; recent: RecentVerse[] }) {
  const t = useT();
  const { fail } = useFail();
  return (
    <div className="live-bible-recent">
      <span className="live-bible-sub">
        <History size={13} aria-hidden="true" /> {t('live.bible.recent')}
      </span>
      <ul>
        {recent.map((r) => (
          <li key={`${r.edition}|${JSON.stringify(r.ranges)}`}>
            <button type="button" onClick={() => void bible.showRecent(r).catch(fail)}>
              {r.label} <small>{r.edition}</small>
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

const EMPTY_DRAFT: QuizDraft = { question: '', options: ['', ''], answer: 0 };

function QuizBox({ bible }: { bible: BibleLayers }) {
  const t = useT();
  const quiz = useStore(bible.state, (s) => s.quiz);
  const external = useStore(bible.state, (s) => s.external);
  const [draft, setDraft] = useState<QuizDraft>(EMPTY_DRAFT);
  const radio = useId();
  const setOption = (i: number, text: string) => setDraft((d) => ({ ...d, options: d.options.map((o, j) => (j === i ? text : o)) }));
  const removeOption = (i: number) =>
    setDraft((d) => (d.options.length <= 2 ? d : { ...d, options: d.options.filter((_, j) => j !== i), answer: d.answer === i ? 0 : d.answer > i ? d.answer - 1 : d.answer }));
  const ready = draft.options.filter((o) => o.trim()).length >= 2;

  return (
    <section className="live-section live-bible" aria-labelledby="live-bible-quiz">
      <h2 id="live-bible-quiz">
        <CircleHelp size={15} aria-hidden="true" /> {t('live.bible.quizTitle')}
      </h2>
      {external ? (
        <div className="live-bible-preview is-on-air" role="status">
          <strong>{t('live.quizOnAir')}</strong> <span className="live-note">{external.reference}</span>
        </div>
      ) : null}
      {quiz ? (
        <div className="live-bible-preview is-on-air" role="status">
          <div className="live-bible-preview-head">
            <strong>{quiz.question || t('live.bible.quizTitle')}</strong>
            <span>{t('live.bible.onAir')}</span>
          </div>
          <p>{quiz.options.map((o, i) => `${optionLetter(i)}) ${o}${quiz.revealed && i === quiz.answer ? ' ✓' : ''}`).join('   ')}</p>
        </div>
      ) : null}
      <textarea
        className="live-bible-question"
        rows={2}
        maxLength={MAX_QUIZ_QUESTION}
        value={draft.question}
        placeholder={t('live.bible.question')}
        aria-label={t('live.bible.question')}
        onChange={(e) => setDraft((d) => ({ ...d, question: e.target.value }))}
      />
      <ol className="live-bible-options">
        {draft.options.map((o, i) => {
          const letter = optionLetter(i);
          return (
            <li key={i}>
              <input type="radio" name={radio} checked={draft.answer === i} aria-label={t('live.bible.right', { letter })} title={t('live.bible.right', { letter })} onChange={() => setDraft((d) => ({ ...d, answer: i }))} />
              <span className="live-bible-letter" aria-hidden="true">
                {letter}
              </span>
              <input value={o} maxLength={MAX_QUIZ_OPTION} aria-label={t('live.bible.option', { letter })} placeholder={t('live.bible.option', { letter })} onChange={(e) => setOption(i, e.target.value)} />
              <IconButton label={t('live.bible.removeOption', { letter })} disabled={draft.options.length <= 2} onClick={() => removeOption(i)}>
                <X size={14} />
              </IconButton>
            </li>
          );
        })}
      </ol>
      <div className="live-bible-bar" role="toolbar" aria-label={t('live.bible.quizTitle')}>
        <IconButton label={t('live.bible.addOption')} disabled={draft.options.length >= MAX_QUIZ_OPTIONS} onClick={() => setDraft((d) => ({ ...d, options: [...d.options, ''] }))}>
          <Plus size={16} />
        </IconButton>
        <span className="live-bible-gap" />
        <IconButton label={t('live.bible.toRun')} disabled={!ready} onClick={() => bible.addQuiz(draft) && setDraft(EMPTY_DRAFT)}>
          <ListPlus size={16} />
        </IconButton>
        <IconButton label={quiz?.revealed ? t('live.bible.unreveal') : t('live.bible.reveal')} pressed={!!quiz?.revealed} disabled={!quiz} onClick={() => bible.reveal(!quiz?.revealed)}>
          <CircleCheck size={16} />
        </IconButton>
        <IconButton
          label={quiz ? t('live.bible.quizHide') : t('live.bible.quizShow')}
          pressed={!!quiz}
          className="live-bible-air"
          disabled={!quiz && !ready}
          onClick={() => (quiz ? bible.hideQuiz() : bible.showQuiz(draft))}
        >
          {quiz ? <Eye size={16} /> : <EyeOff size={16} />}
        </IconButton>
      </div>
    </section>
  );
}

/** Label of a run-sheet entry: the passage in its edition's reference language, or the question. */
function runLabel(item: RunItem, bible: BibleLayers, t: T): { text: string; detail: string } {
  switch (item.kind) {
    case 'quiz':
      return { text: item.question || item.options.map((o, i) => `${optionLetter(i)}) ${o}`).join(' '), detail: t('live.bible.quizTitle') };
    case 'verse': {
      const edition = bible.state.getState().editions.find((e) => e.code === item.edition);
      return { text: passageLabel(rangesOfPairs(item.ranges), edition), detail: item.edition };
    }
    default:
      // Studio content (package S3).
      return contentLabel(item, t);
  }
}

function RunSheet({ bible }: { bible: BibleLayers }) {
  const t = useT();
  const { fail } = useFail();
  const list = useLive((s) => runSheetOf(s.show));
  const runItem = useStore(bible.state, (s) => s.runItem);
  // Labels use the editions' reference languages.
  useStore(bible.state, (s) => s.editions);
  const listRef = useRef<HTMLOListElement>(null);
  const { grip, rowClass } = useRowDrag(listRef, (from, to) => {
    const id = list[from]?.id;
    if (id) bible.moveRun(id, to);
  });
  const go = (id: string) => void bible.goRun(id).catch(fail);
  const focusRow = (index: number) => listRef.current?.querySelectorAll<HTMLButtonElement>('.live-run-name')[index]?.focus();

  const onKey = (e: ReactKeyboardEvent<HTMLButtonElement>, item: RunItem, index: number) => {
    if (e.metaKey || e.ctrlKey) return;
    if ((e.key === 'ArrowUp' || e.key === 'ArrowDown') && e.altKey) {
      e.preventDefault();
      const to = index + (e.key === 'ArrowUp' ? -1 : 1);
      if (to < 0 || to >= list.length) return;
      bible.moveRun(item.id, to);
      requestAnimationFrame(() => focusRow(to));
    } else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
      e.preventDefault();
      focusRow(index + (e.key === 'ArrowUp' ? -1 : 1));
    } else if (e.key === 'Delete' || e.key === 'Backspace') {
      e.preventDefault();
      bible.removeRun(item.id);
      requestAnimationFrame(() => focusRow(Math.min(index, list.length - 2)));
    }
  };

  return (
    <section className="live-section live-bible" aria-labelledby="live-bible-run">
      <div className="live-bible-head">
        <h2 id="live-bible-run">
          <ListOrdered size={15} aria-hidden="true" /> {t('live.bible.runTitle')}
        </h2>
        <IconButton label={t('live.bible.runPrev')} disabled={list.length === 0} onClick={() => void bible.stepRun(-1).catch(fail)}>
          <SkipBack size={15} />
        </IconButton>
        <IconButton label={t('live.bible.runNext')} disabled={list.length === 0} onClick={() => void bible.stepRun(1).catch(fail)}>
          <SkipForward size={15} />
        </IconButton>
      </div>
      {list.length === 0 ? (
        <p className="live-note">{t('live.bible.runEmpty')}</p>
      ) : (
        <ol className="live-run-list" ref={listRef} aria-labelledby="live-bible-run">
          {list.map((item, index) => {
            const label = runLabel(item, bible, t);
            const current = item.id === runItem;
            return (
              <li key={item.id} className={`${current ? 'is-current' : ''} ${rowClass(index)}`.trim()}>
                <span className="live-run-grip" aria-hidden="true" {...grip(index)}>
                  <GripVertical size={14} />
                </span>
                <button type="button" className="live-run-name" aria-current={current || undefined} aria-label={t('live.bible.runShow', { label: label.text })} onClick={() => go(item.id)} onKeyDown={(e) => onKey(e, item, index)}>
                  <span className="live-run-num">{index + 1}</span>
                  {item.kind === 'verse' ? <BookOpen size={13} aria-hidden="true" /> : item.kind === 'quiz' ? <CircleHelp size={13} aria-hidden="true" /> : <ContentIcon kind={item.kind} />}
                  <span className="live-run-text">{label.text}</span>
                  <small>{label.detail}</small>
                </button>
                <IconButton label={t('live.bible.runRemove', { label: label.text })} onClick={() => bible.removeRun(item.id)}>
                  <Trash2 size={13} />
                </IconButton>
              </li>
            );
          })}
        </ol>
      )}
      <p className="live-note">{t('live.bible.runSaved')}</p>
    </section>
  );
}
